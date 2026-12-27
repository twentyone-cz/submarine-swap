import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hex } from '@scure/base';
import { RawTx } from '@scure/btc-signer';
import { afterEach, beforeEach, expect, test } from 'vitest';
import config from '../../src/config/regtest.ts';
import type { Answer } from '../../src/core/proven.ts';
import { newId } from '../../src/core/seal.ts';
import { appOf } from '../../src/server/app.ts';
import { Locks } from '../../src/server/locks.ts';
import { Notifier } from '../../src/server/notify.ts';
import { Store } from '../../src/server/store.ts';
import { base, bytes, invoice, NOW } from './make.ts';

let ready: { chain: boolean; fees: boolean };
let notifier: Notifier, locks: Locks, called: string[], gone: Set<string>, locked: Answer;
let clock: number, server: Server, store: Store, url: string, dir: string, issued: { sats: number; secret: string }[];
beforeEach(async () => {
  clock = NOW;
  issued = [];
  ready = { chain: true, fees: true };
  dir = mkdtempSync(join(tmpdir(), 'swap21-web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  store = new Store(':memory:', () => clock);
  const fees = { ready: async () => ready.fees, invoice: async (sats: number) => {
    if (!ready.fees) throw new Error('LNbits odpovědělo 520');
    const secret = randomBytes(32);
    issued.push({ sats, secret: secret.toString('hex') });
    return invoice([bytes(1, createHash('sha256').update(secret).digest()), ...base.slice(1)], `${sats * 10}n`, 'bcrt');
  } };
  locked = { tip: 1, txs: [] };
  called = [];
  gone = new Set();
  const chain = { lock: async () => {
    if (!ready.chain) throw new Error('electrs neodpovídá');
    return locked;
  }, rate: async () => {
    if (!ready.chain) throw new Error('electrs neodpovídá');
    return 2;
  }, send: async () => {} };
  const push = { key: 'klic', send: async (address: string) => {
    called.push(address.split('/').at(-1)!);
    return gone.has(address) ? 'gone' as const : 'sent' as const;
  } };
  notifier = new Notifier(store, push, { patience: 30, log: () => {} });
  locks = new Locks(store, chain, notifier);
  server = createServer(appOf({ config, store, fees, chain, locks, notifier, dist: dir, now: () => clock, behindProxy: false, log: () => {} })).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
  notifier.stop();
  store.close();
  rmSync(dir, { recursive: true });
});

const BOX = 'A'.repeat(60);
async function call(path: string, body?: object, token = ''): Promise<{ status: number; [key: string]: unknown }> {
  const answer = await fetch(`${url}/api/swaps${path}`, body && { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: answer.status, ...((await answer.json()) as object) };
}
/** Založená a přijatá výměna; zakládá on-chain strana. */
async function pair() {
  const id = newId();
  const { token: onchain } = (await call('', { id, lockSats: 1_000_000, role: 'onchain', offer: BOX })) as unknown as { token: string };
  const { token: lightning } = (await call(`/${id}/join`, {})) as unknown as { token: string };
  return { id, onchain, lightning };
}
async function paid() {
  const swap = await pair();
  await call(`/${swap.id}/fee`, {}, swap.lightning);
  expect((await call(`/${swap.id}/proof`, { proof: issued.at(-1)!.secret }, swap.lightning)).status).toBe(200);
  return swap;
}
/** Zaplacený poplatek, faktura a souhlas: on-chain strana teď smí posílat BTC. */
async function agreed() {
  const swap = await paid();
  for (const [kind, token] of [['key', swap.lightning], ['terms', swap.onchain], ['agrees', swap.lightning]] as const)
    expect((await call(`/${swap.id}/messages/${kind}`, { box: BOX, script: LOCK.script }, token)).status).toBe(200);
  return swap;
}

test('přijmout jde jen jednou', async () => {
  const { id } = await pair();
  expect((await call(`/${id}/join`, {})).status).toBe(409);
  expect((await call('', { id, lockSats: 1_000_000, role: 'lightning', offer: BOX })).status).toBe(409);
});

test('poplatek: jen Lightning strana, správná výše, jedna faktura, pravý doklad', async () => {
  const { id, onchain, lightning } = await pair();
  expect((await call(`/${id}/fee`, {}, onchain)).status).toBe(403);
  const [a, b] = await Promise.all([call(`/${id}/fee`, {}, lightning), call(`/${id}/fee`, {}, lightning)]);
  expect(a.invoice).toBe(b.invoice);
  expect(issued.map((i) => i.sats)).toEqual([2_100]);
  expect((await call(`/${id}/proof`, { proof: '00'.repeat(32) }, lightning)).status).toBe(400);
  expect((await call(`/${id}`)).feePaid).toBe(false);
  expect((await call(`/${id}/messages/key`, { box: BOX }, lightning)).status).toBe(409);
  expect((await call(`/${id}/proof`, { proof: issued[0]!.secret }, lightning)).status).toBe(200);
  expect((await call(`/${id}`)).feePaid).toBe(true);
});

test('doklad z cizí výměny neplatí', async () => {
  await paid();
  const { id, lightning } = await pair();
  expect((await call(`/${id}/proof`, { proof: issued[0]!.secret }, lightning)).status).toBe(400);
});

test('zprávy: jen autor, jen jednou, faktura jde vyměnit do souhlasu', async () => {
  const { id, onchain, lightning } = await paid();
  const send = async (kind: string, token: string) => (await call(`/${id}/messages/${kind}`, { box: BOX, script: LOCK.script }, token)).status;
  expect(await send('key', onchain)).toBe(403);
  expect(await send('offer', lightning)).toBe(403);
  expect(await send('key', lightning)).toBe(200);
  expect(await send('key', lightning)).toBe(409);
  expect(await send('agrees', lightning)).toBe(409);
  expect(await send('terms', onchain)).toBe(200);
  expect(await send('terms', onchain)).toBe(200);
  expect(await send('agrees', lightning)).toBe(200);
  expect(await send('terms', onchain)).toBe(409);
  expect(await send('returns', 'x'.repeat(32))).toBe(403);
});

test('kredit: jen když se nezamklo, jen jednou, platí jen jednou', async () => {
  const { id, lightning } = await agreed();
  expect((await call(`/${id}/cancel`, {}, lightning)).status).toBe(409); // protistrana právě může posílat BTC
  clock += 3_600;
  const { credit } = await call(`/${id}/cancel`, {}, lightning);
  expect(credit).toMatch(/^.{32}$/);
  expect((await call(`/${id}/cancel`, {}, lightning)).credit).toBeUndefined();
  const [one, two] = [await pair(), await pair()];
  expect((await call(`/${one.id}/fee`, { credit }, one.lightning)).paid).toBe(true);
  expect((await call(`/${two.id}/fee`, { credit }, two.lightning)).status).toBe(400);
});

test('zámek: adresu musí říct obě strany stejně, jinak se nepokračuje', async () => {
  const { id, onchain, lightning } = await paid();
  const foreign = `5120${'cd'.repeat(32)}`;
  const send = (kind: string, token: string, script?: string) => call(`/${id}/messages/${kind}`, { box: BOX, script }, token);
  await send('key', lightning);
  expect(await send('terms', onchain)).toMatchObject({ status: 400, error: expect.stringContaining('zastaralá') });
  expect((await send('terms', onchain, 'nesmysl')).status).toBe(400);
  expect((await send('terms', onchain, foreign)).status).toBe(200); // cizí adresa, kde peníze leží
  expect((await send('agrees', lightning)).status).toBe(400);
  expect((await send('agrees', lightning, LOCK.script)).status).toBe(409);
  expect((await call(`/${id}`)).messages).not.toHaveProperty('agrees');
  expect((await send('terms', onchain, LOCK.script)).status).toBe(200);
  expect((await send('agrees', lightning, foreign)).status).toBe(409);
  expect((await send('agrees', lightning, LOCK.script)).status).toBe(200);
});

test('zámek, který na řetězci není, kredit nesebere, ať ho ohlásí kdokoli', async () => {
  const { id, onchain, lightning } = await agreed();
  const { block } = LOCK;
  expect((await call(`/${id}/locked`, {}, 'A'.repeat(32))).status).toBe(403);
  for (const txs of [[], [{ raw: LOCK.tx(1_000_000n) }], [{ raw: LOCK.tx(999_999n), block }], [{ raw: 'nesmysl', block }]]) {
    locked = { tip: block.height, txs };
    expect((await call(`/${id}/locked`, {}, onchain)).done).toBe(false);
  }
  clock += 3_600;
  locked = { tip: block.height, txs: [{ raw: LOCK.tx(999_999n), block }] };
  expect((await call(`/${id}/cancel`, {}, lightning)).credit).toBeDefined();
  expect(store.lock(id)).toBeUndefined();
});

test('zámek, který na řetězci je, zrušit nejde, i když ho nikdo neohlásil', async () => {
  const { id, onchain, lightning } = await agreed();
  clock += 3_600;
  locked = { tip: LOCK.block.height, txs: [{ raw: LOCK.tx(1_000_000n), block: LOCK.block }] };
  for (const token of [onchain, lightning]) expect((await call(`/${id}/cancel`, {}, token)).status).toBe(409);
  // Ani když si on-chain strana BTC potom vezme zpátky a zámek je prázdný: poplatek je spotřebovaný.
  locked = { tip: LOCK.block.height, txs: [] };
  expect((await call(`/${id}/cancel`, {}, lightning)).status).toBe(409);
});

test('ohlášený a ověřený zámek: poplatek propadne a server adresu zapomene', async () => {
  const { id, onchain, lightning } = await agreed();
  locked = { tip: LOCK.block.height, txs: [{ raw: LOCK.tx(1_000_000n), block: LOCK.block }] };
  expect(store.lock(id)?.script).toBe(LOCK.script);
  expect((await call(`/${id}/locked`, {}, onchain)).done).toBe(true);
  expect(store.lock(id)).toBeUndefined();
  clock += 3_600;
  expect((await call(`/${id}/cancel`, {}, lightning)).status).toBe(409);
});

test('platba na cestě brání zrušení nejdéle den, bez řetězce se neruší nic', async () => {
  const { id, onchain, lightning } = await agreed();
  clock += 3_600;
  ready.chain = false;
  expect((await call(`/${id}/cancel`, {}, lightning)).status).toBe(503);
  ready.chain = true;
  locked = { tip: 1, txs: [{ raw: LOCK.tx(1_000_000n) }] };
  for (const token of [onchain, lightning]) expect(await call(`/${id}/cancel`, {}, token)).toMatchObject({ status: 409, error: expect.stringContaining('čeká na potvrzení') });
  expect((await call(`/${id}`)).closed).toBe(false);
  clock += 23 * 3_600;
  expect((await call(`/${id}/cancel`, {}, lightning)).credit).toBeDefined();
});

test('když výměnu zruší on-chain strana, Lightning strana dostane kredit hned', async () => {
  const { id, onchain, lightning } = await paid();
  expect((await call(`/${id}/cancel`, {}, onchain)).credit).toBeUndefined();
  expect((await call(`/${id}/cancel`, {}, lightning)).credit).toBeDefined();
});

test('po měsíci server všechno zapomene', async () => {
  const { id } = await pair();
  clock += 31 * 86_400;
  store.clean();
  expect((await call(`/${id}`)).status).toBe(404);
});

test('nesmysly a zahlcení odmítne', async () => {
  expect((await call('', { id: newId(), lockSats: 5, role: 'onchain', offer: BOX })).status).toBe(400);
  expect((await call('', { id: '../../etc/passwd000000', lockSats: 1_000_000, role: 'onchain', offer: BOX })).status).toBe(400);
  expect((await call('', { id: newId(), lockSats: 1_000_000, role: 'onchain', offer: 'x'.repeat(20_000) })).status).toBe(413);
  const many = await Promise.all(Array.from({ length: 12 }, () => call('', { id: newId(), lockSats: 1_000_000, role: 'onchain', offer: BOX })));
  expect(many.some((m) => m.status === 429)).toBe(true);
});

test('bez řetězce nejde výměnu založit, rozdělaná běží dál', async () => {
  const { id, lightning } = await pair();
  const open = async () => ((await (await fetch(`${url}/api/status`)).json()) as { open: boolean }).open;
  expect(await open()).toBe(true);
  ready.chain = false;
  expect(await open()).toBe(false);
  expect((await call('', { id: newId(), lockSats: 1_000_000, role: 'onchain', offer: BOX })).status).toBe(503);
  expect((await call(`/${id}`)).status).toBe(200);
  expect((await call(`/${id}/fee`, {}, lightning)).status).toBe(200);
});

test('bez peněženky na poplatky nejde výměnu založit a rozdělaná se dozví proč', async () => {
  const { id, lightning } = await pair();
  ready.fees = false;
  expect(await (await fetch(`${url}/api/status`)).json()).toEqual({ open: false, broken: 'fees' });
  expect((await call('', { id: newId(), lockSats: 1_000_000, role: 'onchain', offer: BOX })).status).toBe(503);
  expect(await call(`/${id}/fee`, {}, lightning)).toMatchObject({ status: 503, error: expect.stringContaining('Výměnu neruš') });
  ready.fees = true;
  expect((await call(`/${id}/fee`, {}, lightning)).status).toBe(200);
  expect(await (await fetch(`${url}/api/status`)).json()).toEqual({ open: true });
});

test('na řetězec se jde ptát jen na zámek, sazbu a odeslání', async () => {
  const ask = async (path: string) => (await fetch(`${url}/api/chain/${path}`)).status;
  expect(await ask(`lock/5120${'ab'.repeat(32)}`)).toBe(200);
  expect(await ask('rate')).toBe(200);
  for (const path of ['lock/', `lock/0014${'ab'.repeat(20)}`, 'lock/x', 'send', 'blockchain.scripthash.listunspent']) expect(await ask(path)).toBeGreaterThanOrEqual(400);
});

test('stránka má přísnou CSP a jiné soubory server nevydá', async () => {
  const page = await fetch(`${url}/`);
  expect(page.headers.get('content-security-policy')).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
  for (const path of ['/index.html', '/../package.json', '/%2e%2e/package.json', '/.env']) expect((await fetch(url + path)).status).toBe(404);
});

/** Platba 1 000 000 sats do zámku v bloku 900 000. */
const LOCK = {
  script: `5120${'ab'.repeat(32)}`, block: { height: 900_000, branch: [], position: 0, headers: '' },
  tx: (sats: bigint) => hex.encode(RawTx.encode({ version: 2, segwitFlag: false, inputs: [{ txid: new Uint8Array(32).fill(7), index: 0, finalScriptSig: new Uint8Array(), sequence: 0 }], outputs: [{ amount: sats, script: hex.decode(`5120${'ab'.repeat(32)}`) }], witnesses: undefined, lockTime: 0 })),
};
const at = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
const settle = () => new Promise((done) => setTimeout(done, 80));

test('upozornění: volá se jen strana, která je na řadě', async () => {
  const id = newId();
  const { token: lightning } = (await call('', { id, lockSats: 1_000_000, role: 'lightning', offer: BOX })) as unknown as { token: string };
  expect((await call(`/${id}/notify`, { address: at('bob') }, lightning)).status).toBe(200);
  const { token: onchain } = (await call(`/${id}/join`, {})) as unknown as { token: string };
  expect((await call(`/${id}/notify`, { address: at('anna') }, onchain)).status).toBe(200);
  expect(called.splice(0)).toEqual(['bob']); // protistrana přišla, na řadě je poplatek
  await call(`/${id}/fee`, {}, lightning);
  await call(`/${id}/proof`, { proof: issued.at(-1)!.secret }, lightning);
  const send = (kind: string, token: string) => call(`/${id}/messages/${kind}`, { box: BOX, script: LOCK.script }, token);
  await send('key', lightning);
  expect(called).toEqual([]); // připravenou fakturu pošle otevřená stránka sama
  await settle();
  expect(called.splice(0)).toEqual(['anna']);
  await send('terms', onchain);
  expect(called).toEqual([]); // a otevřená stránka ji i zkontroluje
  await settle();
  expect(called.splice(0)).toEqual(['bob']);
  await send('terms', onchain);
  await send('agrees', lightning);
  await settle();
  expect(called.splice(0)).toEqual(['anna']);
});

test('upozornění: on-chain strana se dozví o protistraně hned, a když má fakturu připravenou, tak pak už nic', async () => {
  const id = newId();
  const { token: onchain } = (await call('', { id, lockSats: 1_000_000, role: 'onchain', offer: BOX })) as unknown as { token: string };
  await call(`/${id}/notify`, { address: at('anna') }, onchain);
  const { token: lightning } = (await call(`/${id}/join`, {})) as unknown as { token: string };
  expect(called.splice(0)).toEqual(['anna']);
  await call(`/${id}/fee`, {}, lightning);
  await call(`/${id}/proof`, { proof: issued.at(-1)!.secret }, lightning);
  await call(`/${id}/messages/key`, { box: BOX }, lightning);
  await call(`/${id}/messages/terms`, { box: BOX, script: LOCK.script }, onchain);
  await settle();
  expect(called).toEqual([]);
});

test('upozornění na potvrzený zámek přijde jednou, a jen když v něm je dost', async () => {
  const { id, onchain, lightning } = await agreed();
  const { block } = LOCK;
  const raw = LOCK.tx(1_000_000n);
  expect(store.awaited()).toEqual([]); // nikdo o upozornění nestojí, server se sám neptá
  await call(`/${id}/notify`, { address: at('bob') }, lightning);
  expect(store.awaited()).toEqual([id]);
  for (const txs of [[{ raw }], [{ raw: 'nesmysl', block }, { raw: LOCK.tx(999_999n), block }]]) {
    locked = { tip: block.height, txs };
    await locks.checkAll();
  }
  ready.chain = false;
  await locks.checkAll();
  ready.chain = true;
  expect(called).toEqual([]);
  locked = { tip: block.height, txs: [{ raw, block }] };
  await Promise.all([locks.checkAll(), call(`/${id}/locked`, {}, onchain)]);
  await locks.checkAll();
  expect(called).toEqual(['bob']);
  expect(store.awaited()).toEqual([]);
});

test('připomínka vybrat BTC: po dni, týdnu a třinácti dnech, dokud Lightning strana neskončí', async () => {
  const start = async () => {
    const swap = await agreed();
    await call(`/${swap.id}/notify`, { address: at('bob') }, swap.lightning);
    locked = { tip: LOCK.block.height, txs: [{ raw: LOCK.tx(1_000_000n), block: LOCK.block }] };
    await locks.checkAll();
    expect(called.splice(0)).toEqual(['bob']); // zamčeno
    return swap;
  };
  const after = async (seconds: number) => {
    clock += seconds;
    await locks.checkAll();
    await locks.checkAll();
    return called.splice(0);
  };
  const DAY = 86_400;
  const { id, lightning } = await start();
  expect(await after(DAY - 1)).toEqual([]);
  expect(await after(1)).toEqual(['bob']);
  expect(await after(12 * DAY)).toEqual(['bob']); // týdenní server zmeškal, dvě najednou neposílá
  expect(await after(5 * DAY)).toEqual([]);
  await call(`/${id}/messages/returns`, { box: BOX }, lightning);

  const second = await start();
  expect((await call(`/${second.id}/notify`, { address: null }, 'A'.repeat(32))).status).toBe(403);
  await call(`/${second.id}/notify`, { address: null }, second.onchain); // konec jedné strany té druhé nic nebere
  expect(store.watchers(second.id, 'lightning')).toEqual([at('bob')]);
  expect((await call(`/${second.id}/notify`, { address: null }, second.lightning)).status).toBe(200);
  expect(store.watchers(second.id, 'lightning')).toEqual([]);
  expect(await after(2 * DAY)).toEqual([]);

  const third = await start();
  await call(`/${third.id}/messages/returns`, { box: BOX }, third.lightning); // vráceno po dohodě
  expect(await after(2 * DAY)).toEqual([]);
});

test('upozornění: zrušení druhé straně, mrtvé adresy se zapomenou, cizí se nevezmou', async () => {
  const { id, onchain, lightning } = await paid();
  for (const address of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.utok.cz/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'https://web.push.apple.com.cz/x', 7])
    expect((await call(`/${id}/notify`, { address }, lightning)).status).toBe(400);
  expect((await call(`/${id}/notify`, { address: at('cizi') }, 'A'.repeat(32))).status).toBe(403);
  for (const name of ['1', '2', '3', '4']) {
    clock++;
    await call(`/${id}/notify`, { address: at(name) }, lightning);
  }
  gone.add(at('3'));
  await call(`/${id}/cancel`, {}, onchain);
  expect(called.splice(0).sort()).toEqual(['2', '3', '4']);
  await settle();
  expect(store.watchers(id, 'lightning').sort()).toEqual([at('2'), at('4')]);
  await call(`/${id}/cancel`, {}, onchain);
  expect(called).toEqual([]);
});
