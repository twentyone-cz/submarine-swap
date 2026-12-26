// Důkaz o platbě proti skutečným blokům i proti serveru, který lže.
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { RawTx } from '@scure/btc-signer';
import { expect, test } from 'vitest';
import mainnet from '../../src/config/mainnet.ts';
import { contractOf } from '../../src/core/contract.ts';
import { isInBlock, readHeaders, readTx, targetOf } from '../../src/core/proof.ts';
import { type Answer, HEADERS, ProvenChain } from '../../src/core/proven.ts';

// První platba v historii bitcoinu: blok 170 a za ním 171.
const RAW = '0100000001c997a5e56e104102fa209c6a852dd90660a20b2d9c352423edce25857fcd3704000000004847304402204e45e16932b8af514961a1d3a1a25fdf3f4f7732e9d624c6c61548ab5fb8cd410220181522ec8eca07de4860a4acdd12909d831cc56cbbac4622082221a8768d1d0901ffffffff0200ca9a3b00000000434104ae1a62fe09c5f51b13905f07f06b99a2f7159b2225f374cd378d71302fa28414e7aab37397f554a7df5f142c21c1b7303b8a0626f1baded5c72a704f7e6cd84cac00286bee0000000043410411db93e1dcdb8a016b49840f8c53bc1eb68a382e97b1482ecad7b148a6909a5cb2e0eaddfb84ccf9744464f82e160bfa9b8b64f9d4c03f999b8643f656b412a3ac00000000';
const TXID = 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16';
const BRANCH = ['b1fea52486ce0c62bb442b530a3f0132b826c74e473d1f2c220bfa78111c5082'];
const POSITION = 1;
const BLOCKS = '0100000055bd840a78798ad0da853f68974f3d183e2bd1db6a842c1feecf222a00000000ff104ccb05421ab93e63f8c3ce5c2c2e9dbb37de2764b3a3175c8166562cac7d51b96a49ffff001d283e9e7001000000eea2d48d2fced4346842835c659e493d323f06d4034469a8905714d100000000f293c86973e758ccd11975fa464d4c3e8500979c95425c7be6f0a65314d2f2d5c9ba6a49ffff001d07a8f226';
const OLD = targetOf(0x1d00ffff);

test('skutečný blok: hlavičky, transakce i její místo ve stromu', () => {
  const { root, count, time } = readHeaders(BLOCKS, OLD);
  expect({ count, time }).toEqual({ count: 2, time: 1_231_731_025 });
  const tx = readTx(RAW);
  expect(tx.txid).toBe(TXID);
  expect(tx.outputs.map((o) => o.sats)).toEqual([1_000_000_000n, 4_000_000_000n]);
  expect(isInBlock(TXID, BRANCH, POSITION, root)).toBe(true);
  expect(isInBlock(TXID, BRANCH, POSITION ^ 1, root)).toBe(false);
  expect(isInBlock('ab'.repeat(32), BRANCH, POSITION, root)).toBe(false);
  expect(isInBlock(TXID, [], 0, root)).toBe(false);
});

test('hlavičky: změněný bajt, špatné pořadí ani laciný blok neprojdou', () => {
  const change = (at: number) => BLOCKS.slice(0, at) + (BLOCKS[at] === '0' ? '1' : '0') + BLOCKS.slice(at + 1);
  expect(() => readHeaders(change(80), OLD)).toThrow(/vytěžená/);
  expect(() => readHeaders(BLOCKS.slice(160) + BLOCKS.slice(0, 160), OLD)).toThrow(/nenavazují/);
  expect(() => readHeaders(BLOCKS, targetOf(mainnet.easiestBlock))).toThrow(/levná/);
  expect(() => readHeaders(BLOCKS.slice(0, 200), OLD)).toThrow(/celé/);
  for (const bits of [0x01003456, 0x04923456, 0xff123456]) expect(() => targetOf(bits)).toThrow();
});

// ── malý vlastní řetězec, na kterém server zkouší lhát ─────────
const EASY = 0x207fffff;
const twice = (b: Uint8Array) => sha256(sha256(b));
const key = (n: number) => hex.encode(schnorr.getPublicKey(new Uint8Array(32).fill(n)));
const secret = new Uint8Array(32).fill(7);
const contract = contractOf({ network: 'regtest', hash: hex.encode(sha256(secret)), claimKey: key(1), refundKey: key(2) });
const tx = (from: string, outputs: { amount: bigint; script: Uint8Array }[], witness: Uint8Array[]) =>
  hex.encode(RawTx.encode({ version: 2, segwitFlag: true, inputs: [{ txid: hex.decode(from), index: 0, finalScriptSig: new Uint8Array(), sequence: 0 }], outputs, witnesses: [witness], lockTime: 0 }));
const pay = (sats: bigint) => tx('cc'.repeat(32), [{ amount: sats, script: contract.output }], [new Uint8Array(64)]);
/** Bloky jen s jednou transakcí, takže kořen je přímo její otisk. */
function mine(raw: string, count: number, time = 1_800_000_000): string {
  let previous: Uint8Array = new Uint8Array(32);
  let all = '';
  for (let i = 0; i < count; i++) {
    const header = new Uint8Array(80);
    const view = new DataView(header.buffer);
    header.set(previous, 4);
    if (!i) header.set(hex.decode(readTx(raw).txid).reverse(), 36);
    view.setUint32(68, time + i * 600, true);
    view.setUint32(72, EASY, true);
    for (let nonce = 0; ; nonce++) {
      view.setUint32(76, nonce, true);
      if (twice(header)[31]! < 0x7f) break;
    }
    previous = twice(header);
    all += hex.encode(header);
  }
  return all;
}
const given = (raw: string, count: number) => ({ raw, block: { height: 100, branch: [], position: 0, headers: mine(raw, count) } });
const look = (answer: Answer) => new ProvenChain({ lock: async () => answer, rate: async () => 1, send: async () => {} }, EASY).look(contract);

test('poctivá odpověď', async () => {
  const raw = pay(1_000_000n);
  expect(await look({ tip: 102, txs: [given(raw, 3)] })).toMatchObject([{ coin: { txid: readTx(raw).txid, vout: 0, sats: 1_000_000n }, lock: { confirmations: 3, since: 1_800_000_000 }, spent: null }]);
  expect((await look({ tip: 102, txs: [{ raw }] }))[0]!.lock).toMatchObject({ confirmations: 0, since: null });
});

test('server nepřidá potvrzení, nezmění částku ani nepodstrčí cizí platbu', async () => {
  const raw = pay(1_000_000n);
  expect((await look({ tip: 9_999, txs: [given(raw, 1)] }))[0]!.lock.confirmations).toBe(1);
  await expect(look({ tip: 102, txs: [{ ...given(raw, 3), raw: pay(2_000_000n) }] })).rejects.toThrow(/neplatný důkaz/);
  expect(await look({ tip: 102, txs: [given(tx('cc'.repeat(32), [{ amount: 1_000_000n, script: new Uint8Array(34) }], [new Uint8Array(64)]), 3)] })).toEqual([]);
});

test('podivná transakce poslaná na adresu zámku čtení nerozbije', async () => {
  expect(await look({ tip: 102, txs: [{ raw: 'ff'.repeat(80) }, given(pay(1_000_000n), 3)] })).toHaveLength(1);
});

test('po týdnu stačí doložit prvních čtyřicet bloků', async () => {
  expect((await look({ tip: 1_200, txs: [given(pay(1_000_000n), HEADERS)] }))[0]!.lock.confirmations).toBe(1_101);
});

test('výběr se uzná jen s pravým tajemstvím', async () => {
  const raw = pay(1_000_000n);
  const from = readTx(raw).txid;
  const spend = (preimage: Uint8Array) => tx(from, [{ amount: 1n, script: new Uint8Array(22) }], [new Uint8Array(64), preimage, contract.claim.script, contract.claim.control]);
  expect((await look({ tip: 102, txs: [given(raw, 3), { raw: spend(secret) }] }))[0]!.spent).toMatchObject({ how: 'claim', confirmations: 0 });
  expect((await look({ tip: 102, txs: [given(raw, 3), { raw: spend(new Uint8Array(32)) }] }))[0]!.spent).toBeNull();
});
