// Zdroj řetězce nad skutečným blokem 981680: co přijde z mempoolu, musí projít stejným ověřením jako v prohlížeči.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { beforeEach, expect, test } from 'vitest';
import mainnet from '../../src/config/mainnet.ts';
import { contractOf } from '../../src/core/contract.ts';
import { ProvenChain } from '../../src/core/proven.ts';
import { Mempool } from '../../src/server/mempool.ts';

const real = JSON.parse(readFileSync(join(import.meta.dirname, 'block-981680.json'), 'utf8'));
const SCRIPT: string = real.tx.vout[1].scriptpubkey;
const key = (n: number) => hex.encode(schnorr.getPublicKey(new Uint8Array(32).fill(n)));
const contract = contractOf({ network: 'mainnet', hash: '11'.repeat(32), claimKey: key(1), refundKey: key(2) });

let asked: string[], txs: object[], sent: { status: number; body: string }, blocks: typeof real.blocks, broken: boolean, precise: boolean;
beforeEach(() => {
  asked = [];
  txs = [real.tx];
  sent = { status: 200, body: '' };
  blocks = real.blocks;
  broken = false;
  precise = true;
});
const mempool = () => new Mempool('https://m.test/api/', 'mainnet', (async (url: string, init?: RequestInit) => {
  const { pathname, searchParams } = new URL(url);
  const path = pathname.replace('/api', '');
  asked.push(path);
  if (broken) return new Response('', { status: 503 });
  if (init?.method === 'POST') return new Response(sent.body, { status: sent.status });
  if (path === '/blocks/tip/height') return new Response(String(real.tip));
  if (path === '/v1/fees/precise') return precise ? Response.json({ hourFee: 0.387 }) : new Response('nic', { status: 404 });
  if (path === '/v1/fees/recommended') return Response.json({ hourFee: 2 });
  if (path.endsWith('/hex')) return new Response(real.raw);
  if (path.endsWith('/merkle-proof')) return Response.json(real.proof);
  if (path.startsWith('/blocks/')) return Response.json(blocks.filter((b: { height: number }) => b.height <= Number(path.split('/')[2])).slice(0, 4));
  const all = txs as { txid: string }[];
  const from = all.findIndex((tx) => tx.txid === searchParams.get('after_txid')) + 1;
  return Response.json(all.slice(from, from + 10));
}) as typeof fetch);
const look = (source: Mempool, script = SCRIPT) => new ProvenChain(source, mainnet.easiestBlock).look({ ...contract, output: hex.decode(script) });
const dust = (n: number) => Array.from({ length: n }, (_, i) => ({ txid: String(i).padStart(64, '0'), status: { confirmed: false }, vin: [], vout: [{ scriptpubkey: SCRIPT, value: 330 }] }));

test('skutečná platba projde celým ověřením', async () => {
  expect(await look(mempool())).toMatchObject([{ coin: { txid: real.tx.txid, vout: 1, sats: 224_771_305n }, lock: { confirmations: 8, since: 1_798_284_061 }, spent: null }]);
});

test('adresa se skládá stejně jako u klienta', async () => {
  txs = [];
  expect(await look(mempool(), hex.encode(contract.output))).toEqual([]);
  expect(asked).toContain(`/address/${contract.address}/txs`);
});

test('drobné platby zámek nezakryjí a mempool nezahltí', async () => {
  txs = [...dust(57), real.tx];
  expect((await look(mempool()))[0]).toMatchObject({ coin: { txid: real.tx.txid }, lock: { confirmations: 8 } });
  expect(asked.length).toBeLessThan(20);
});

test('dvě strany naráz se ptají jen jednou, po chybě se ptá znovu', async () => {
  const source = mempool();
  await Promise.all([look(source), look(source)]);
  const once = asked.length;
  await look(source);
  expect(asked).toHaveLength(once);
  expect(asked.filter((path) => path.endsWith('/hex'))).toHaveLength(1);

  const other = mempool();
  broken = true;
  await expect(look(other)).rejects.toThrow(/mempool odpověděl 503/);
  await expect(other.rate()).rejects.toThrow();
  broken = false;
  expect(await look(other)).toHaveLength(1);
  expect(await other.rate()).toBe(0.387);
  precise = false;
  expect(await mempool().rate()).toBe(2);
});

test('vynechaný nebo změněný blok se pozná', async () => {
  blocks = real.blocks.filter((b: { height: number }) => b.height !== 981_683);
  await expect(look(mempool())).rejects.toThrow(/vynechal/);
  blocks = real.blocks.map((b: { height: number; nonce: number }) => (b.height === 981_683 ? { ...b, nonce: b.nonce + 1 } : b));
  await expect(look(mempool())).rejects.toThrow(/vytěžená/);
});

test('odeslání: přijatá i už známá transakce je v pořádku, odmítnutí je srozumitelné', async () => {
  const source = mempool();
  await source.send('00');
  sent = { status: 400, body: '{"error":"sendrawtransaction RPC error: txn-already-known"}' };
  await source.send('00');
  sent = { status: 400, body: '{"error":"sendrawtransaction RPC error: min relay fee not met"}' };
  await expect(source.send('00')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('min relay fee') });
  sent = { status: 429, body: 'Too many requests' };
  await expect(source.send('00')).rejects.not.toHaveProperty('status');
});
