// Párovací server: předává zašifrované zprávy, vybírá poplatek a posílá statické soubory klienta. Nic víc.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { extname, join, relative } from 'node:path';
import type { Config } from '../config/type.ts';
import { cspOf } from '../config/type.ts';
import { readInvoice } from '../core/invoice.ts';
import { isKind, other, type Role } from '../core/messages.ts';
import { isId } from '../core/seal.ts';
import type { Source } from '../core/proven.ts';
import type { FeeSource } from './fees.ts';
import type { Locks } from './locks.ts';
import type { Notifier } from './notify.ts';
import { isPushAddress } from './push.ts';
import { Refused, type Store } from './store.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
};

/** Soubory klienta načtené při startu. Nic jiného z disku server neposílá. */
function filesOf(dir: string) {
  const files = new Map<string, { body: Buffer; type: string; etag: string }>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const body = readFileSync(path);
    const name = `/${relative(dir, path)}`;
    files.set(name === '/index.html' ? '/' : name, { body, type: TYPES[extname(name)] ?? 'application/octet-stream', etag: `"${createHash('sha256').update(body).digest('hex')}"` });
  }
  return files;
}

/** Hrubá brzda proti zahlcení, jen v paměti a jen na minutu. */
function limiter(now: () => number) {
  const seen = new Map<string, number>();
  let minute = 0;
  return (who: string, what: string, max: number) => {
    const current = Math.floor(now() / 60);
    if (current !== minute) seen.clear();
    minute = current;
    const name = `${what} ${who}`;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count > max) throw new Refused(429, 'moc požadavků najednou, zkus to za minutu');
  };
}

async function bodyOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    if ((size += part.length) > 16_384) throw new Refused(413, 'požadavek je příliš velký');
    parts.push(part);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* spadne do odmítnutí níž */ }
  throw new Refused(400, 'požadavek nejde přečíst');
}
const textOf = (value: unknown, shape: RegExp): string => {
  if (typeof value !== 'string' || !shape.test(value)) throw new Refused(400, 'požadavek nemá správný tvar');
  return value;
};
const SCRIPT = /^5120[0-9a-f]{64}$/; // jen taproot, jiné zámky nemáme
const BOX = /^[A-Za-z0-9_-]{40,8000}$/;

export interface Options {
  config: Config;
  store: Store;
  /** Bez zdroje faktur server běží dál pro rozdělané výměny, nové ale nezakládá. */
  fees: FeeSource | undefined;
  chain: Source;
  locks: Locks;
  notifier?: Notifier;
  dist: string;
  now: () => number;
  /** Server stojí za naší nginx, adresa návštěvníka je v X-Real-IP. */
  behindProxy: boolean;
  log?: (line: string) => void;
}

export function appOf({ config, store, fees, chain, locks, notifier, dist, now, behindProxy, log = console.error }: Options): RequestListener {
  const files = filesOf(dist);
  const limit = limiter(now);
  const security = {
    'content-security-policy': `${cspOf(config)}; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
  };

  /** Vystavuje se vždy jen jedna faktura naráz, i když prohlížeč požádá dvakrát. */
  const issuing = new Map<string, Promise<string>>();
  const issue = (id: string, sats: number) => {
    const running = issuing.get(id) ?? (async () => {
      if (!fees) throw new Refused(503, 'poplatek teď nejde zaplatit, zkus to později');
      const text = await fees.invoice(sats).catch((error: Error) => {
        log(`chyba: ${error.message}`);
        throw new Refused(503, 'fakturu na poplatek teď nejde vystavit, naše Lightning peněženka nefunguje. Výměnu neruš a zkus to za pár minut');
      });
      const { hash, expiresAt } = readInvoice(text, config.network);
      store.feeIssued(id, hash, text, expiresAt);
      return text;
    })().finally(() => issuing.delete(id));
    issuing.set(id, running);
    return running;
  };

  /** Jde teď výměnu dotáhnout do konce? Jinak ji nemá cenu začínat. */
  const missing = async (): Promise<'chain' | 'fees' | undefined> => {
    const [reads, pays] = await Promise.all([chain.rate().then(() => true, () => false), fees?.ready().catch(() => false)]);
    return !reads ? 'chain' : !pays ? 'fees' : undefined;
  };

  async function api(request: IncomingMessage, path: string[], who: string): Promise<object> {
    const { method } = request;
    limit(who, 'any', 300);
    if (path[0] === 'status' && method === 'GET') {
      const broken = await missing();
      return { open: !broken, ...(broken && { broken }) };
    }
    if (path[0] === 'chain') {
      limit(who, 'chain', 90);
      if (path[1] === 'lock' && method === 'GET') return chain.lock(textOf(path[2], SCRIPT));
      if (path[1] === 'rate' && method === 'GET') return { rate: await chain.rate() };
      if (path[1] === 'send' && method === 'POST') return await chain.send(textOf((await bodyOf(request)).raw, /^([0-9a-f]{2}){60,2000}$/)), {};
    }
    if (path[0] === 'push' && method === 'GET') return { key: notifier?.key ?? null };
    if (path[0] !== 'swaps') throw new Refused(404, 'tady nic není');
    if (path.length === 1 && method === 'POST') {
      limit(who, 'create', 10);
      const body = await bodyOf(request);
      const id = textOf(body.id, /^.{22}$/);
      if (!isId(id) || !Number.isSafeInteger(body.lockSats)) throw new Refused(400, 'požadavek nemá správný tvar');
      if (await missing()) throw new Refused(503, 'nové výměny teď nejde zakládat, zkus to později');
      return { token: store.create(id, body.lockSats as number, textOf(body.role, /^(onchain|lightning)$/) as Role, textOf(body.offer, BOX)) };
    }
    const [, id = '', what, detail] = path;
    if (!isId(id)) throw new Refused(404, 'tady nic není');
    if (!what && method === 'GET') return store.view(id);
    if (method !== 'POST') throw new Refused(405, 'takhle se ptát nejde');
    if (what === 'join') {
      const token = store.join(id);
      void notifier?.call(id, store.row(id).creator_role); // na řadě je poplatek, nebo příprava faktury
      return { token };
    }

    const token = textOf(request.headers.authorization?.replace(/^Bearer /, ''), /^[A-Za-z0-9_-]{32}$/);
    const body = await bodyOf(request);
    if (what === 'messages' && detail && isKind(detail)) {
      store.message(id, token, detail, textOf(body.box, BOX), body.script === undefined ? undefined : textOf(body.script, SCRIPT));
      notifier?.sent(id, detail);
      return {};
    }
    if (what === 'locked') {
      // Jen podnět, ať se server podívá. Na slovo to nevěří nikomu.
      store.role(store.row(id), token);
      limit(who, 'chain', 90);
      return { done: await locks.settle(id) };
    }
    if (what === 'notify') {
      limit(who, 'notify', 20);
      if (body.address === null) return store.quiet(id, token), {};
      if (!notifier || !isPushAddress(body.address)) throw new Refused(400, 'upozornění pro tenhle prohlížeč neumíme');
      store.watch(id, token, body.address);
      return {};
    }
    if (what === 'cancel') {
      store.role(store.row(id), token);
      limit(who, 'chain', 90);
      await locks.beforeCancel(id);
      const before = store.row(id);
      const answer = store.cancel(id, token);
      if (!before.closed) void notifier?.call(id, other(store.role(before, token)));
      return answer;
    }
    if (what === 'proof') return store.feeProved(id, token, textOf(body.proof, /^[0-9a-f]{64}$/)), {};
    if (what === 'fee') {
      limit(who, 'fee', 10);
      if (body.credit !== undefined) return store.payByCredit(id, token, textOf(body.credit, /^[A-Za-z0-9_-]{32}$/)), { paid: true };
      const due = store.feeDue(id, token);
      return due.paid ? { paid: true } : { invoice: due.invoice ?? (await issue(id, due.sats)) };
    }
    throw new Refused(404, 'tady nic není');
  }

  return (request, response: ServerResponse) => {
    const path = (request.url ?? '/').split('?')[0]!;
    if (path.startsWith('/api/')) {
      // Rozhraní smí volat i klient puštěný odjinud (stažený soubor, Umbrel). Cookies nejsou, přístup je jen klíčem.
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '600', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
      if (request.method === 'OPTIONS') return void response.writeHead(204, headers).end();
      const who = (behindProxy && String(request.headers['x-real-ip'] ?? '')) || (request.socket.remoteAddress ?? '');
      const answer = (status: number, body: object) => response.writeHead(status, { ...headers, 'content-type': 'application/json' }).end(JSON.stringify(body));
      return void api(request, path.slice(5).split('/'), who).then(
        (body) => answer(200, body),
        (error: unknown) => {
          if (error instanceof Refused) return answer(error.status, { error: error.message });
          log(`chyba: ${(error as Error).message}`);
          return answer(502, { error: 'server teď nemůže odpovědět, zkus to za chvíli' });
        },
      );
    }
    const file = files.get(path);
    if (!file || !['GET', 'HEAD'].includes(request.method ?? '')) return void response.writeHead(404, { ...security, 'content-type': 'text/plain; charset=utf-8' }).end('Tady nic není.');
    const caching = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    const headers = { ...security, 'content-type': file.type, etag: file.etag, 'cache-control': caching };
    if (request.headers['if-none-match'] === file.etag) return void response.writeHead(304, headers).end();
    response.writeHead(200, headers).end(request.method === 'HEAD' ? undefined : file.body);
  };
}
