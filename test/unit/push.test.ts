import { createPublicKey, verify } from 'node:crypto';
import { expect, test } from 'vitest';
import { newPushKey, webPush } from '../../src/server/push.ts';

const NOW = 1_798_314_000;
const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

test('prázdná zpráva s podpisem, který ověří veřejný klíč z prohlížeče', async () => {
  const asked: { url: string; init: RequestInit }[] = [];
  const push = webPush(newPushKey(), 'https://swap.example', { now: () => NOW * 1000, ask: (async (url: string, init: RequestInit) => (asked.push({ url, init }), new Response(null, { status: 201 }))) as typeof fetch });
  const point = Buffer.from(push.key, 'base64url');
  expect([point.length, point[0]]).toEqual([65, 4]);
  expect(await push.send('https://web.push.apple.com/abc')).toBe('sent');
  const { url, init } = asked[0]!;
  expect(url).toBe('https://web.push.apple.com/abc');
  expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
  expect(init.body).toBeUndefined();
  const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec((init.headers as Record<string, string>).authorization!)!;
  expect(key).toBe(push.key);
  const [head, claims, signature] = token!.split('.') as [string, string, string];
  expect(read(head)).toEqual({ typ: 'JWT', alg: 'ES256' });
  expect(read(claims)).toEqual({ aud: 'https://web.push.apple.com', exp: NOW + 12 * 3600, sub: 'https://swap.example' });
  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
});

test('zaniklá adresa se pozná, jiná potíž je chyba, na neznámý server se nesahá', async () => {
  let status = 410;
  let asked = 0;
  const push = webPush(newPushKey(), 'https://swap.example', { ask: (async () => (asked++, new Response(null, { status }))) as typeof fetch });
  const address = 'https://updates.push.services.mozilla.com/wpush/v2/x';
  expect(await push.send(address)).toBe('gone');
  status = 429;
  await expect(push.send(address)).rejects.toThrow('429');
  expect(await push.send('https://10.0.0.1/x')).toBe('gone');
  expect(asked).toBe(2);
});
