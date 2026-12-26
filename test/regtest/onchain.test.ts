// Smlouva proti skutečnému bitcoind: každá cesta ven funguje právě tomu, komu má, a právě tehdy, kdy má.
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { SigHash, Transaction } from '@scure/btc-signer';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { blocksLeft } from '../../src/core/checks.ts';
import { type Contract, outputOf, type Path } from '../../src/core/contract.ts';
import { LOCK_BLOCKS } from '../../src/core/limits.ts';
import { agreeToReturn, claim, CLAIM_VSIZE, type Coin, refund, returnNow } from '../../src/core/spend.ts';
import { Chain, contractFor, person } from './world.ts';

let chain: Chain;
beforeAll(async () => { chain = await Chain.start(); });
afterAll(() => chain?.stop());

const SATS = 1_000_000n;
async function locked() {
  const [anna, bob] = [person(), person()];
  const secret = schnorr.utils.randomSecretKey();
  const contract = contractFor(hex.encode(sha256(secret)), bob.publicKey, anna.publicKey);
  const coin = await chain.lock(contract, SATS);
  await chain.mine(1);
  return { anna, bob, secret, contract, coin, to: await chain.address(), feeRate: 0.2 };
}

/** Podvodník obejde naše funkce a složí si transakci sám. */
async function forge(contract: Contract, coin: Coin, path: Path, keys: Uint8Array[], extra: Uint8Array[], sequence = 0xfffffffd) {
  const tx = new Transaction({ version: 2, allowUnknownInputs: true });
  tx.addInput({ txid: coin.txid, index: coin.vout, sequence, witnessUtxo: { script: contract.output, amount: coin.sats } });
  tx.addOutput({ script: outputOf('regtest', await chain.address()), amount: coin.sats - 1_000n });
  const digest = tx.preimageWitnessV1(0, [contract.output], SigHash.DEFAULT, [coin.sats], undefined, path.script);
  tx.updateInput(0, { finalScriptWitness: [...keys.map((k) => schnorr.sign(digest, k)), ...extra, path.script, path.control] }, true);
  const [answer] = await chain.rpc<[{ allowed: boolean; 'reject-reason'?: string }]>('testmempoolaccept', [tx.hex]);
  return answer;
}

test('výběr tajemstvím projde a dorazí celá částka bez poplatku', async () => {
  const swap = await locked();
  const tx = claim(swap, swap.secret, swap.bob.secretKey);
  await chain.send(tx.hex);
  await chain.mine(1);
  expect(await chain.received(swap.to)).toBe(SATS - BigInt(Math.ceil(tx.vsize * 0.2)));
  expect(tx.vsize).toBeLessThanOrEqual(CLAIM_VSIZE);
});

test('vrácení po dohodě projde hned', async () => {
  const swap = await locked();
  const tx = returnNow(swap, agreeToReturn(swap, swap.bob.secretKey), swap.anna.secretKey);
  await chain.send(tx.hex);
  await chain.mine(1);
  expect(await chain.received(swap.to)).toBe(SATS - BigInt(Math.ceil(tx.vsize * 0.2)));
});

test('souhlas s vrácením platí jen pro přesně tu transakci', async () => {
  const swap = await locked();
  const agreement = agreeToReturn(swap, swap.bob.secretKey);
  expect(() => returnNow({ ...swap, feeRate: 3 }, agreement, swap.anna.secretKey)).toThrow(/neplatí/);
});

test('samostatné vrácení: o blok dřív ne, přesně po lhůtě ano', async () => {
  const swap = await locked();
  const tx = refund(swap, swap.anna.secretKey);
  await expect(chain.send(tx.hex)).rejects.toThrow(/non-BIP68-final/);
  await chain.mine(LOCK_BLOCKS - 2);
  expect(blocksLeft((await chain.see(swap.coin))!.confirmations)).toBe(1);
  await expect(chain.send(tx.hex)).rejects.toThrow(/non-BIP68-final/);
  await chain.mine(1);
  expect(blocksLeft((await chain.see(swap.coin))!.confirmations)).toBe(0);
  await chain.send(tx.hex);
  await chain.mine(1);
  expect(await chain.received(swap.to)).toBe(SATS - BigInt(Math.ceil(tx.vsize * 0.2)));
});

test('podvody síť odmítne', async () => {
  const { anna, bob, secret, contract, coin } = await locked();
  const { claim: byClaim, refund: byRefund, together } = contract;
  await chain.mine(LOCK_BLOCKS); // lhůta už uplynula, takže o odmítnutí rozhoduje opravdu jen skript
  const wrong = new Uint8Array(32).fill(1);
  const tries = await Promise.all([
    forge(contract, coin, byClaim, [bob.secretKey], [wrong]), // Bob nezaplatil a tajemství si vymyslel
    forge(contract, coin, byClaim, [anna.secretKey], [secret]), // Anna tajemství zná, ale nemá Bobův klíč
    forge(contract, coin, byClaim, [person().secretKey], [secret]), // cizí člověk odposlechl tajemství
    forge(contract, coin, byRefund, [bob.secretKey], [], LOCK_BLOCKS), // Bob se vydává za Annu
    forge(contract, coin, byRefund, [anna.secretKey], [], 1), // Anna zkrátí lhůtu
    forge(contract, coin, together, [anna.secretKey, anna.secretKey], []), // Anna podepíše dohodu za oba
    forge(contract, coin, together, [bob.secretKey, bob.secretKey], []), // Bob podepíše dohodu za oba
  ]);
  expect(tries.map((t) => t.allowed)).toEqual(new Array(7).fill(false));
  for (const t of tries) expect(t['reject-reason']).toMatch(/script/);
});

test('naše funkce odmítnou cizí klíč i tajemství dřív, než něco podepíšou', async () => {
  const swap = await locked();
  expect(() => claim(swap, new Uint8Array(32), swap.bob.secretKey)).toThrow(/tajemství/);
  expect(() => claim(swap, swap.secret, swap.anna.secretKey)).toThrow(/klíč/);
  expect(() => refund(swap, swap.bob.secretKey)).toThrow(/klíč/);
});
