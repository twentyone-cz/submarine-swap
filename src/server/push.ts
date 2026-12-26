// Upozornění přes doručovací služby prohlížečů (Web Push). Posílá se prázdná zpráva: služba se dozví jen to, že se
// na téhle adrese něco stalo, ne co. Text si doplní stránka uživatele sama (src/web/public/sw.js).
import { createPrivateKey, generateKeyPairSync, type JsonWebKey, sign } from 'node:crypto';

export interface Push {
  /** Veřejný klíč, kterým se prohlížeči představujeme. */
  readonly key: string;
  send(address: string): Promise<'sent' | 'gone'>;
}

/** Adresu posílá prohlížeč, proto smí mířit jen na známé služby. Jinak by přes nás šlo sahat na cizí i vnitřní servery. */
const HOSTS = /^(fcm\.googleapis\.com|jmt17\.google\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
export function isPushAddress(text: unknown): text is string {
  if (typeof text !== 'string' || text.length > 1_000 || !URL.canParse(text)) return false;
  const { protocol, hostname, port, username, password } = new URL(text);
  return protocol === 'https:' && !port && !username && !password && HOSTS.test(hostname);
}

export const newPushKey = (): JsonWebKey => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });

const HOURS = 3_600;
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** `contact`: adresa webu, na které nás provozovatel služby najde. */
export function webPush(jwk: JsonWebKey, contact: string, { ask = fetch, now = Date.now }: { ask?: typeof fetch; now?: () => number } = {}): Push {
  const secret = createPrivateKey({ key: jwk, format: 'jwk' });
  const key = Buffer.concat([Buffer.of(4), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const pass = (aud: string): string => {
    const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: Math.floor(now() / 1000) + 12 * HOURS, sub: contact })}`;
    return `${body}.${sign('sha256', Buffer.from(body), { key: secret, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  };
  return {
    key,
    async send(address) {
      if (!isPushAddress(address)) return 'gone';
      const answer = await ask(address, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { authorization: `vapid t=${pass(new URL(address).origin)}, k=${key}`, ttl: String(12 * HOURS), urgency: 'high', topic: 'swap21' },
      });
      if (answer.status === 404 || answer.status === 410) return 'gone';
      if (!answer.ok) throw new Error(`služba upozornění odpověděla ${answer.status}`);
      return 'sent';
    },
  };
}
