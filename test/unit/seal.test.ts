import { expect, test } from 'vitest';
import { readMessage } from '../../src/core/messages.ts';
import { isId, linkPart, newCode, newId, newKey, open, openCode, partOf, readCode, readLinkPart, seal, showCode } from '../../src/core/seal.ts';

test('zprávu otevře jen ten, kdo má odkaz, a jen na svém místě', async () => {
  const [id, key] = [newId(), newKey()];
  const box = await seal(key, id, 'terms', { a: 1 });
  expect(await open(key, id, 'terms', box)).toEqual({ a: 1 });
  await expect(open(newKey(), id, 'terms', box)).rejects.toThrow();
  await expect(open(key, newId(), 'terms', box)).rejects.toThrow();
  await expect(open(key, id, 'key', box)).rejects.toThrow();
  await expect(open(key, id, 'terms', (box[0] === 'A' ? 'B' : 'A') + box.slice(1))).rejects.toThrow();
});

test('odkaz tam a zpátky', () => {
  const [id, key] = [newId(), newKey()];
  expect(isId(id)).toBe(true);
  expect(readLinkPart(linkPart(id, key))).toEqual({ id, key });
  for (const bad of ['', id, `${id}.`, `${id}.${'!'.repeat(43)}`, `../../x.${key}`]) expect(readLinkPart(bad)).toBeNull();
});

test('kód výměny: čitelný, odpustí zápis a pokaždé dá stejný klíč', async () => {
  const codes = Array.from({ length: 300 }, newCode);
  expect(new Set(codes).size).toBe(300);
  for (const code of codes) expect(code).toMatch(/^[2-9A-HJKMNP-Z]{12}$/);
  const shown = showCode('K7QDM3XA9FTP');
  expect(shown).toBe('K7QD-M3XA-9FTP');
  for (const text of [shown, 'k7qdm3xa9ftp', ' k7qd m3xa 9ftp ', 'K7QD–M3XA–9FTP']) expect(readCode(text)).toBe('K7QDM3XA9FTP');
  for (const bad of ['', 'K7QD-M3XA-9FT', 'K7QD-M3XA-9FTPP', 'K7QD-M3XA-9FT0', 'K7QD-M3XA-9FTI', linkPart(newId(), newKey())]) expect(readCode(bad)).toBeNull();
  const [one, same, other] = await Promise.all(['K7QDM3XA9FTP', 'K7QDM3XA9FTP', 'K7QDM3XA9FTR'].map(openCode));
  expect(same).toEqual(one);
  expect(isId(one!.id)).toBe(true);
  expect(one!.key).toMatch(/^[0-9a-f]{64}$/);
  expect(other!.id).not.toBe(one!.id);
  expect(other!.key).not.toBe(one!.key);
  // Na tomhle výpočtu stojí všechny rozeslané kódy. Kdyby se změnil, přestaly by platit.
  expect(one).toMatchInlineSnapshot(`
    {
      "id": "5Q98ZbzZvzuSVZxVTStWsA",
      "key": "660c0c4693dc4d23d2c3468cc982bab64f34bde5b06c98ec53b7ade7ac35c798",
    }
  `);
  expect(partOf({ id: one!.id, linkKey: one!.key, code: 'K7QDM3XA9FTP' })).toBe(shown);
  expect(partOf({ id: one!.id, linkKey: one!.key })).toBe(linkPart(one!.id, one!.key));
});

test('zprávy se špatným tvarem neprojdou', () => {
  expect(readMessage('offer', { lockSats: 5, payer: 'both', creator: 'onchain' })).toEqual({ lockSats: 5n, payer: 'both', creator: 'onchain' });
  const bad: [Parameters<typeof readMessage>[0], unknown][] = [
    ['offer', { lockSats: 1.5, payer: 'both', creator: 'onchain' }], ['offer', { lockSats: 5, payer: 'x', creator: 'onchain' }], ['offer', null],
    ['key', { claimKey: 'AB' }], ['terms', { refundKey: 'ab'.repeat(32), invoice: '<b>', returnTo: 'x' }], ['agrees', { address: 'bc1', at: -1 }],
    ['returns', { txid: 'ab'.repeat(32), vout: 0, feeRate: Infinity, signature: 'ab'.repeat(64) }],
  ];
  for (const [kind, raw] of bad) expect(() => readMessage(kind, raw)).toThrow();
});
