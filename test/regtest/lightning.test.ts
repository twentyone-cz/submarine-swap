// Celá výměna přes skutečné uzly LND, s běžnou fakturou na jedné a běžnou platbou na druhé straně.
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { blocksLeft, feeProblems, isProof, lockProblems, payProblems } from '../../src/core/checks.ts';
import { dealOf } from '../../src/core/deal.ts';
import { readInvoice } from '../../src/core/invoice.ts';
import { CLAIM_MARGIN, LONGEST_PAYMENT, MAX_INVOICE_DELAY } from '../../src/core/limits.ts';
import { agreeToReturn, claim, returnNow } from '../../src/core/spend.ts';
import { contractFor, person, town, until } from './world.ts';

let world: Awaited<ReturnType<typeof town>>;
beforeAll(async () => { world = await town(); });
afterAll(() => world?.chain.stop());

const now = () => Math.floor(Date.now() / 1000);
const deal = dealOf({ lockSats: 1_000_000n, payer: 'both' });
const DAY = '--expiry=86400';

/** Anna vystaví fakturu, obě strany si ji přečtou, Anna zamkne a Bob ověří zámek. */
async function lockFor(text: string) {
  const { chain } = world;
  const [anna, bob] = [person(), person()];
  const invoice = readInvoice(text, 'regtest');
  expect(lockProblems(invoice, deal, now(), [])).toEqual([]);
  const contract = contractFor(invoice.hash, bob.publicKey, anna.publicKey);
  const coin = await chain.lock(contract, deal.lockSats);
  expect(payProblems(invoice, deal, contract, (await chain.see(coin))!, now())).toEqual(['zámek ještě není potvrzený']);
  await chain.mine(1);
  expect(payProblems(invoice, deal, contract, (await chain.see(coin))!, now())).toEqual([]);
  await Promise.all([world.anna.synced(), world.bob.synced()]);
  return { anna, bob, invoice, contract, coin, to: await chain.address(), feeRate: 2 };
}
const invoiceOf = async (...args: string[]) => (await world.anna.cli<{ payment_request: string }>('addinvoice', ...args)).payment_request;

test('celý swap: poplatek s dokladem, zámek, platba, výběr', async () => {
  const { chain, bob: bobNode } = world;
  // V testu stojí na místě služby Annin uzel; jde jen o to, že faktura je běžná a doklad souhlasí.
  const feeText = await invoiceOf(`--amt=${deal.feeSats}`);
  const fee = readInvoice(feeText, 'regtest');
  expect(feeProblems(fee, deal, now())).toEqual([]);
  expect(isProof((await bobNode.pay(feeText)).proof, fee.hash)).toBe(true);

  const text = await invoiceOf(`--amt=${deal.invoiceSats}`, DAY);
  const swap = await lockFor(text);
  const paid = await bobNode.pay(text);
  expect(paid.status).toBe('SUCCEEDED');
  expect(isProof(paid.proof, swap.invoice.hash)).toBe(true);
  const tx = claim(swap, hex.decode(paid.proof), swap.bob.secretKey);
  await chain.send(tx.hex);
  await chain.mine(1);
  expect(await chain.received(swap.to)).toBe(deal.lockSats - BigInt(tx.vsize * 2));
  expect(await chain.see(swap.coin)).toBeNull();
});

test('LND nepustí platbu, která by mohla viset déle, než s čím zámek počítá', async () => {
  const text = await invoiceOf('--amt=1000');
  await expect(world.bob.cli('payinvoice', '--force', '--json', `--cltv_limit=${LONGEST_PAYMENT + 1}`, text)).rejects.toThrow(/exceeds max allowed/);
});

test('platba neprojde: oba souhlasí a Anna má BTC hned zpět', async () => {
  const { chain, anna: annaNode, bob: bobNode } = world;
  const text = await invoiceOf(`--amt=${deal.invoiceSats}`, DAY);
  const swap = await lockFor(text);
  await annaNode.cli('cancelinvoice', swap.invoice.hash); // příjemce platbu nepřijme, peněženka ohlásí neúspěch
  const failed = await bobNode.pay(text);
  expect(failed).toMatchObject({ status: 'FAILED', reason: 'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS' });
  expect(isProof(failed.proof, swap.invoice.hash)).toBe(false);
  const tx = returnNow(swap, agreeToReturn(swap, swap.bob.secretKey), swap.anna.secretKey);
  await chain.send(tx.hex);
  await chain.mine(1);
  expect(await chain.received(swap.to)).toBe(deal.lockSats - BigInt(tx.vsize * 2));
});

test('AMP faktura, která by Bobovi tajemství nevydala, neprojde čtením', async () => {
  const text = await invoiceOf(`--amt=${deal.invoiceSats}`, DAY, '--amp');
  expect(() => readInvoice(text, 'regtest')).toThrow(/AMP/);
});

test('Anna drží platbu do poslední chvíle a Bob přesto stihne vybrat', async () => {
  const { chain, anna: annaNode, bob: bobNode } = world;
  const secret = schnorr.utils.randomSecretKey();
  const hash = hex.encode(sha256(secret));
  const { payment_request: text } = await annaNode.cli<{ payment_request: string }>('addholdinvoice', `--amt=${deal.invoiceSats}`, DAY, `--cltv_expiry_delta=${MAX_INVOICE_DELAY}`, hash);
  const swap = await lockFor(text);
  expect(swap.invoice.delay).toBe(MAX_INVOICE_DELAY);
  await chain.mine(30); // Bob začne platit skoro na konci okna
  await Promise.all([annaNode.synced(), bobNode.synced()]);

  const payment = bobNode.pay(text);
  await Promise.race([
    until('platba visí u Anny', async () => (await annaNode.cli<{ state: string }>('lookupinvoice', hash)).state === 'ACCEPTED'),
    payment.then((early) => { throw new Error(`platba skončila předčasně: ${JSON.stringify(early)}`); }),
  ]);
  await chain.mine(MAX_INVOICE_DELAY - 20);
  await Promise.all([annaNode.synced(), bobNode.synced()]);
  await annaNode.cli('settleinvoice', hex.encode(secret));
  const { status, proof } = await payment;
  expect(status).toBe('SUCCEEDED');

  const left = blocksLeft((await chain.see(swap.coin))!.confirmations);
  expect(left).toBeGreaterThan(CLAIM_MARGIN);
  await chain.send(claim(swap, hex.decode(proof), swap.bob.secretKey).hex);
  await chain.mine(1);
  expect(await chain.see(swap.coin)).toBeNull();
});
