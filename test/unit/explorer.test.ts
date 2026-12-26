import { hex } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { expect, test } from 'vitest';
import { contractOf } from '../../src/core/contract.ts';
import { Explorers } from '../../src/core/explorer.ts';

const secret = new Uint8Array(32).fill(7);
const key = (n: number) => hex.encode(schnorr.getPublicKey(new Uint8Array(32).fill(n)));
const contract = contractOf({ network: 'regtest', hash: hex.encode(sha256(secret)), claimKey: key(1), refundKey: key(2) });
const pay = (height?: number, value = 1_000_000) => ({ txid: 'aa'.repeat(32), status: { confirmed: !!height, block_height: height, block_time: 1_800_000_000 }, vin: [], vout: [{ scriptpubkey: hex.encode(contract.output), value }] });
const claimed = (height?: number) => ({ txid: 'bb'.repeat(32), status: { confirmed: !!height, block_height: height }, vin: [{ txid: 'aa'.repeat(32), vout: 0, witness: ['', hex.encode(secret), hex.encode(contract.claim.script), ''] }], vout: [] });

/** Každý zdroj je buď výška a transakce, nebo výpadek. */
const look = (...sources: ({ height: number; txs: object[] } | 'down')[]) =>
  new Explorers(sources.map((_, i) => `http://${i}`), async (url) => {
    const source = sources[Number(new URL(url).host.split('.').at(-1))]!;
    if (source === 'down') throw new Error('down');
    return url.endsWith('height') ? new Response(String(source.height)) : Response.json(source.txs);
  }).look(contract);

test('potvrzení platí, až když ho vidí dva zdroje', async () => {
  const yes = { height: 100, txs: [pay(100)] };
  expect((await look(yes, yes, 'down'))[0]!.lock.confirmations).toBe(1);
  expect((await look(yes, { height: 100, txs: [pay()] }, { height: 99, txs: [] }))[0]!.lock.confirmations).toBe(0);
  expect(await look(yes, { height: 100, txs: [] }, { height: 100, txs: [] })).toEqual([]);
});

test('jeden lživý zdroj nevnutí částku, hloubku ani výběr', async () => {
  const truth = { height: 100, txs: [pay(100)] };
  expect(await look({ height: 100, txs: [pay(100, 2_000_000)] }, { height: 100, txs: [] }, { height: 100, txs: [] })).toEqual([]);
  expect((await look({ height: 9_999, txs: [pay(100)] }, truth, truth))[0]!.lock.confirmations).toBe(1);
  expect((await look({ height: 100, txs: [pay(100), claimed(100)] }, truth, truth))[0]!.spent).toBeNull();
});

test('výběr pozná podle použité cesty', async () => {
  const both = { height: 105, txs: [claimed(105), pay(100)] };
  expect((await look(both, both))[0]).toMatchObject({ lock: { confirmations: 6 }, spent: { how: 'claim', txid: 'bb'.repeat(32), confirmations: 1 } });
});

test('bez dvou zdrojů radši nic', async () => {
  await expect(look({ height: 100, txs: [pay(100)] }, 'down', 'down')).rejects.toThrow(/dvou zdrojů/);
});
