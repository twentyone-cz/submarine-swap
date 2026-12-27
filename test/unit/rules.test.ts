import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { expect, test } from 'vitest';
import { blocksLeft, feeProblems, isProof, lockProblems, payProblems, releaseProblems } from '../../src/core/checks.ts';
import { contractOf } from '../../src/core/contract.ts';
import { saneRate } from '../../src/core/chain.ts';
import { affordable, CLAIM_VSIZE } from '../../src/core/spend.ts';
import { dealOf, MIN_SATS, type Payer } from '../../src/core/deal.ts';
import type { Invoice } from '../../src/core/invoice.ts';
import { CLAIM_MARGIN, confirmationsFor, LOCK_BLOCKS, MAX_INVOICE_DELAY, START_WINDOW } from '../../src/core/limits.ts';

const NOW = 1_800_000_000;
const secret = new Uint8Array(32).fill(7);
const hash = hex.encode(sha256(secret));
const key = (n: number) => hex.encode(schnorr.getPublicKey(new Uint8Array(32).fill(n)));
const deal = dealOf({ lockSats: 1_000_000n, payer: 'both' });
const contract = contractOf({ network: 'regtest', hash, claimKey: key(1), refundKey: key(2) });
const invoice: Invoice = { hash, msats: deal.invoiceSats * 1000n, expiresAt: NOW + 86_400, delay: 288 };
const lock = { output: contract.output, sats: 1_000_000n, confirmations: 2, since: NOW - 1_200 };

test('poplatek je 0,21 % celkem a dělí se podle volby zakládajícího', () => {
  const of = (payer: Payer) => dealOf({ lockSats: 1_000_000n, payer });
  expect(of('both')).toMatchObject({ feeSats: 2_100n, invoiceSats: 998_950n, onchainShare: 1_050n, lightningShare: 1_050n });
  expect(of('onchain')).toMatchObject({ feeSats: 2_100n, invoiceSats: 997_900n, onchainShare: 2_100n, lightningShare: 0n });
  expect(of('lightning')).toMatchObject({ feeSats: 2_100n, invoiceSats: 1_000_000n, onchainShare: 0n, lightningShare: 2_100n });
  expect(() => of('nikdo' as Payer)).toThrow();
});

test('Lightning strana vyjde na satoshi: poplatek předem plus faktura minus vrácený díl', () => {
  for (let i = 0n; i < 2_000n; i++) {
    const lockSats = MIN_SATS + (i * i * 1_000_003n) / 7n;
    for (const payer of ['both', 'onchain', 'lightning'] as const) {
      const d = dealOf({ lockSats, payer });
      expect(d.feeSats).toBe((lockSats * 21n) / 10_000n);
      expect(d.feeSats + d.invoiceSats).toBe(lockSats + d.lightningShare);
      expect(lockSats - d.invoiceSats).toBe(d.onchainShare);
    }
  }
});

test('částky mimo meze neprojdou', () => {
  for (const lockSats of [MIN_SATS - 1n, 2_100_000_000_000_001n, -1n]) expect(() => dealOf({ lockSats, payer: 'both' })).toThrow();
});

test('strop není, potvrzení jsou nejvýš tři a do 0,15 BTC stojí jejich podvrh aspoň desetkrát víc než výměna', () => {
  expect(dealOf({ lockSats: 500_000_000n, payer: 'both' }).feeSats).toBe(1_050_000n);
  const [M, HALF_BTC] = [1_000_000n, 50_000_000n];
  expect([M / 10n, M, M + 1n, 5n * M, 5n * M + 1n, 15n * M, 15n * M + 1n, 50n * M, 90n * M, 1_000n * M].map(confirmationsFor)).toEqual([1, 1, 2, 2, 3, 3, 3, 3, 3, 3]);
  for (let lockSats = MIN_SATS; lockSats <= 15n * M; lockSats += 99_991n) expect(BigInt(confirmationsFor(lockSats)) * HALF_BTC).toBeGreaterThanOrEqual(10n * lockSats);
});

test('doba zámku pokryje nejhorší zdržení a vejde se do 16 dnů', () => {
  expect(LOCK_BLOCKS).toBe(2196);
  expect(LOCK_BLOCKS - START_WINDOW - CLAIM_MARGIN).toBe(2016); // nejdelší platba, kterou běžné peněženky pustí
  expect(blocksLeft(LOCK_BLOCKS)).toBe(0);
  expect(blocksLeft(1)).toBe(2195);
});

test('server si neřekne o jiný poplatek', () => {
  const fee = { ...invoice, msats: 2_100_000n };
  expect(feeProblems(fee, deal, NOW)).toEqual([]);
  expect(feeProblems({ ...fee, msats: 2_100_001n }, deal, NOW)).toHaveLength(1);
  expect(feeProblems({ ...fee, expiresAt: NOW }, deal, NOW)).toHaveLength(1);
});

test('doklad o platbě', () => {
  expect(isProof(` ${hex.encode(secret).toUpperCase()}\n`, hash)).toBe(true);
  for (const bad of ['', hash, hex.encode(secret).slice(2), `${hex.encode(secret)}00`]) expect(isProof(bad, hash)).toBe(false);
});

test('zamknout jde jen podle bezchybné faktury', () => {
  const check = (change: Partial<Invoice>, used: string[] = []) => lockProblems({ ...invoice, ...change }, deal, NOW, used);
  expect(check({})).toEqual([]);
  expect(check({ msats: invoice.msats - 1n })).toHaveLength(1);
  expect(check({ expiresAt: NOW + 3_600 })).toEqual([]); // běžná hodinová faktura
  expect(check({ expiresAt: NOW + 39 * 60 })).toHaveLength(1);
  const big = dealOf({ lockSats: 6_000_000n, payer: 'both' });
  const bigCheck = (hours: number) => lockProblems({ ...invoice, msats: big.invoiceSats * 1000n, expiresAt: NOW + hours * 3_600 }, big, NOW, []);
  expect([2, 4].map((hours) => bigCheck(hours).length)).toEqual([1, 0]);
  expect(check({ delay: MAX_INVOICE_DELAY + 1 })).toHaveLength(1);
  expect(check({}, [hash])).toHaveLength(1);
});

test('zaplatit jde jen proti ověřenému zámku', () => {
  const check = (i: Partial<Invoice>, l: Partial<typeof lock>) => payProblems({ ...invoice, ...i }, deal, contract, { ...lock, ...l }, NOW);
  expect(check({}, {})).toEqual([]);
  expect(check({}, { sats: 1_000_001n })).toEqual([]);
  expect(check({ hash: '22'.repeat(32) }, {})).toHaveLength(1);
  expect(check({ msats: invoice.msats + 1n }, {})).toHaveLength(1);
  expect(check({ delay: MAX_INVOICE_DELAY + 1 }, {})).toHaveLength(1);
  expect(check({ expiresAt: NOW + 60 }, {})).toHaveLength(1);
  expect(check({}, { output: contractOf({ ...contract.terms, claimKey: key(3) }).output })).toHaveLength(1);
  expect(check({}, { sats: 999_999n })).toHaveLength(1);
  expect(check({}, { confirmations: 0 })).toHaveLength(1);
  expect(check({}, { confirmations: START_WINDOW + 1 })).toHaveLength(1);
  expect(check({}, { since: NOW - 13 * 3_600 })).toHaveLength(1); // server zatajil novější bloky
});

test('sazba jde pod 1 sat/vB, ale výběr nikdy nesní víc než půlku částky', () => {
  expect([0.387, 0.2, 0.001, 12, 999, 0, -1, NaN].map(saneRate)).toEqual([0.39, 0.2, 0.1, 12, 300, 1, 1, 1]);
  expect(affordable({ sats: MIN_SATS }, 0.39)).toBe(0.39);
  expect(affordable({ sats: MIN_SATS }, 300) * CLAIM_VSIZE).toBeLessThanOrEqual(Number(MIN_SATS) / 2);
  expect(affordable({ sats: MIN_SATS }, 300)).toBeGreaterThan(30);
  // Poslední den před koncem zámku je lepší zaplatit skoro všechno než nedostat nic.
  expect(affordable({ sats: MIN_SATS }, 300, CLAIM_MARGIN + 1)).toBe(affordable({ sats: MIN_SATS }, 300));
  for (const left of [CLAIM_MARGIN, 1, 0]) {
    expect(affordable({ sats: MIN_SATS }, 300, left)).toBe(56.25);
    expect(affordable({ sats: MIN_SATS }, 0.39, left)).toBe(0.39);
  }
});

test('vrácení se podepíše, jen když platba jistě neprošla', () => {
  expect((['not-shown', 'failed', 'unknown', 'paid'] as const).map((p) => releaseProblems(p).length)).toEqual([0, 0, 1, 1]);
});

test('zámek odmítne stejné klíče, neplatný klíč a neplatný hash', () => {
  const { terms } = contract;
  expect(() => contractOf({ ...terms, claimKey: terms.refundKey })).toThrow(/stejný/);
  expect(() => contractOf({ ...terms, claimKey: 'ff'.repeat(32) })).toThrow();
  expect(() => contractOf({ ...terms, hash: 'ab' })).toThrow(/hash/);
});
