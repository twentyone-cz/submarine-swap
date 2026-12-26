import { expect, test } from 'vitest';
import { readInvoice } from '../../src/core/invoice.ts';
import { base, bytes, features, field, HASH, invoice, NOW, number, route } from './make.ts';

const without = (tag: number) => base.filter((f) => f[0] !== tag);
const read = (text: string) => readInvoice(text, 'mainnet');

test('přečte běžnou fakturu', () => {
  expect(read(invoice())).toEqual({ hash: HASH, msats: 998_950_000n, expiresAt: NOW + 86_400, delay: 80 });
  expect(read(`lightning:${invoice().toUpperCase()}`).hash).toBe(HASH);
});

test('příklad přímo ze specifikace BOLT11', () => {
  const text = 'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';
  expect(read(text)).toEqual({ hash: '0001020304050607080900010203040506070809000102030405060708090102', msats: 250_000_000n, expiresAt: 1_496_314_658 + 60, delay: 18 });
});

test.each([['1', 100_000_000_000n], ['20m', 2_000_000_000n], ['2500u', 250_000_000n], ['15n', 1_500n], ['10p', 1n]])('částka %s', (amount, msats) => {
  expect(read(invoice(base, amount)).msats).toBe(msats);
});

test('výchozí hodnoty, když je faktura neuvádí', () => {
  expect(read(invoice([...without(6).filter((f) => f[0] !== 24)]))).toMatchObject({ expiresAt: NOW + 3600, delay: 18 });
});

test('zdržení se počítá z nejhorší nápovědy trasy', () => {
  expect(read(invoice([...base, route(40), route(144, 100)])).delay).toBe(80 + 244);
  expect(read(invoice([...base, route(2016)])).delay).toBe(2096);
});

test.each([
  ['AMP povinně', [...without(5), features(8, 14, 30)], /AMP/],
  ['AMP volitelně', [...without(5), features(8, 14, 31)], /AMP/],
  ['neznámá povinná vlastnost', [...without(5), features(8, 14, 200)], /neznáme/],
  ['dva hashe', [...base, bytes(1, new Uint8Array(32).fill(9))], /dvakrát/],
  ['dvě zdržení', [...base, number(24, 10)], /dvakrát/],
  ['platba i on-chain', [...base, field(9, [0, 1, 2, 3])], /on-chain/],
  ['skrytá cesta (zdržení nevidíme)', [...base, field(20, [1, 2, 3])], /nerozumíme/],
  ['bez hashe', without(1), /hash/],
  ['bez payment secret', without(16), /payment secret/],
  ['poškozená trasa', [...base, field(3, [1, 2, 3, 4, 5, 6, 7, 8])], /trasy/],
])('odmítne: %s', (_, fields, reason) => {
  expect(() => read(invoice(fields))).toThrow(reason);
});

test('odmítne cizí síť, chybějící částku, zlomky a překlep', () => {
  expect(() => read(invoice(base, '1m', 'bcrt'))).toThrow(/sítě/);
  expect(() => readInvoice(invoice(), 'regtest')).toThrow(/sítě/);
  expect(() => read(invoice(base, ''))).toThrow(/pevnou částku/);
  expect(() => read(invoice(base, '15p'))).toThrow(/milisatoshi/);
  const good = invoice();
  expect(() => read(good.slice(0, 60) + (good[60] === 'q' ? 'p' : 'q') + good.slice(61))).toThrow();
});
