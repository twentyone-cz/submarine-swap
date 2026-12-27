// Tři transakce, které umí zámek otevřít. Podepisují se v prohlížeči, klíče ho neopustí.
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { SigHash, Transaction } from '@scure/btc-signer';
import { type Contract, outputOf, type Path } from './contract.ts';
import { LOWEST_RATE } from './chain.ts';
import { CLAIM_MARGIN, LOCK_BLOCKS } from './limits.ts';

export interface Coin {
  txid: string;
  vout: number;
  sats: bigint;
}
export interface Send {
  contract: Contract;
  coin: Coin;
  /** Kam peníze poslat. */
  to: string;
  /** Sazba v sat/vB. */
  feeRate: number;
}
export interface Signed {
  hex: string;
  txid: string;
  vsize: number;
}

const DUST = 330n;
/** Velikost výběru ze zámku, nejčastější a nejdražší z cest, které někdo platí sám. */
export const CLAIM_VSIZE = 160;
/**
 * Nejvyšší sazba, jakou má smysl dát. Poplatek běžně nesní víc než půlku částky, u malých výměn je lepší počkat. Když ale
 * z doby zámku zbývá jen rezerva na výběr, smí devět desetin: kdo ji promešká, nemá nic. `left`: kolik bloků ještě zbývá.
 */
export const affordable = ({ sats }: Pick<Coin, 'sats'>, rate: number, left = Infinity): number =>
  Math.max(LOWEST_RATE, Math.min(rate, Math.floor((Number(sats) * (left > CLAIM_MARGIN ? 50 : 90)) / CLAIM_VSIZE) / 100));
const NO_SIGNATURE = new Uint8Array(64);

function build({ contract, coin, to }: Send, sats: bigint, sequence: number): Transaction {
  const tx = new Transaction({ version: 2, allowUnknownInputs: true });
  tx.addInput({ txid: coin.txid, index: coin.vout, sequence, witnessUtxo: { script: contract.output, amount: coin.sats } });
  tx.addOutput({ script: outputOf(contract.terms.network, to), amount: sats });
  return tx;
}

/** Transakce s poplatkem podle skutečné velikosti. Velikost na částce nezávisí, takže stačí změřit ji s prázdnými podpisy. */
function draft(send: Send, sequence: number, emptyWitness: Uint8Array[]): Transaction {
  if (!(send.feeRate >= LOWEST_RATE && send.feeRate <= 1_000)) throw new Error('sazba poplatku je mimo meze');
  const probe = build(send, send.coin.sats, sequence);
  probe.updateInput(0, { finalScriptWitness: emptyWitness }, true);
  const sats = send.coin.sats - BigInt(Math.ceil(probe.vsize * send.feeRate));
  if (sats < DUST) throw new Error('po odečtení poplatku by nic nezbylo');
  return build(send, sats, sequence);
}

const digest = (tx: Transaction, { contract, coin }: Send, path: Path): Uint8Array =>
  tx.preimageWitnessV1(0, [contract.output], SigHash.DEFAULT, [coin.sats], undefined, path.script);

function finish(tx: Transaction, witness: Uint8Array[]): Signed {
  tx.updateInput(0, { finalScriptWitness: witness }, true);
  return { hex: tx.hex, txid: tx.id, vsize: tx.vsize };
}

const isKey = (secretKey: Uint8Array, publicKey: string): void => {
  if (hex.encode(schnorr.getPublicKey(secretKey)) !== publicKey) throw new Error('tenhle klíč k zámku nepatří');
};

const RBF = 0xfffffffd;

/** Lightning strana si vybere BTC tajemstvím, které dostala zaplacením faktury. */
export function claim(send: Send, secret: Uint8Array, secretKey: Uint8Array): Signed {
  const { claim: path, terms } = send.contract;
  isKey(secretKey, terms.claimKey);
  if (secret.length !== 32 || hex.encode(sha256(secret)) !== terms.hash) throw new Error('tohle tajemství k zámku nepatří');
  const rest = [secret, path.script, path.control];
  const tx = draft(send, RBF, [NO_SIGNATURE, ...rest]);
  return finish(tx, [schnorr.sign(digest(tx, send, path), secretKey), ...rest]);
}

/** On-chain strana si po uplynutí lhůty vezme BTC zpět, bez cizí pomoci. */
export function refund(send: Send, secretKey: Uint8Array): Signed {
  const { refund: path, terms } = send.contract;
  isKey(secretKey, terms.refundKey);
  const rest = [path.script, path.control];
  const tx = draft(send, LOCK_BLOCKS, [NO_SIGNATURE, ...rest]);
  return finish(tx, [schnorr.sign(digest(tx, send, path), secretKey), ...rest]);
}

const together = (send: Send) => {
  const { script, control } = send.contract.together;
  return { rest: [script, control], tx: draft(send, RBF, [NO_SIGNATURE, NO_SIGNATURE, script, control]) };
};

/** Souhlas Lightning strany s okamžitým vrácením. Vydat až po kontrole `mayRelease`. */
export function agreeToReturn(send: Send, claimSecretKey: Uint8Array): Uint8Array {
  isKey(claimSecretKey, send.contract.terms.claimKey);
  return schnorr.sign(digest(together(send).tx, send, send.contract.together), claimSecretKey);
}

/** On-chain strana souhlas ověří, přidá svůj podpis a má BTC hned zpátky. */
export function returnNow(send: Send, agreement: Uint8Array, refundSecretKey: Uint8Array): Signed {
  const { terms, together: path } = send.contract;
  isKey(refundSecretKey, terms.refundKey);
  const { rest, tx } = together(send);
  const message = digest(tx, send, path);
  if (!schnorr.verify(agreement, message, hex.decode(terms.claimKey))) throw new Error('souhlas protistrany neplatí');
  return finish(tx, [schnorr.sign(message, refundSecretKey), agreement, ...rest]);
}
