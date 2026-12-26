// Co si strany posílají. Každý údaj od protistrany se před použitím zkontroluje na tvar.
import { LOWEST_RATE } from './chain.ts';
import { hex } from '@scure/base';
import type { Offer, Payer } from './deal.ts';

export type Role = 'onchain' | 'lightning';
export const other = (role: Role): Role => (role === 'onchain' ? 'lightning' : 'onchain');

/** Kdo smí který druh zprávy poslat. Stejnou tabulkou se řídí server. */
export const AUTHOR = { offer: 'creator', key: 'lightning', terms: 'onchain', agrees: 'lightning', returns: 'lightning' } as const;
export type Kind = keyof typeof AUTHOR;
export const isKind = (text: string): text is Kind => Object.hasOwn(AUTHOR, text);

export interface Messages {
  /** Nabídka zakládajícího. */
  offer: Offer & { creator: Role };
  /** Klíč, kterým si Lightning strana vybere BTC. */
  key: { claimKey: string };
  /** Klíč, faktura a adresa pro vrácení od on-chain strany. */
  terms: { refundKey: string; invoice: string; returnTo: string };
  /** Lightning strana fakturu zkontrolovala a složila si stejnou adresu. */
  agrees: { address: string; at: number };
  /** Souhlas s okamžitým vrácením. */
  returns: { txid: string; vout: number; feeRate: number; signature: string };
}

type Raw = Record<string, unknown>;
const bad = (): never => {
  throw new Error('zpráva od protistrany nemá správný tvar');
};
const text = (value: unknown, shape: RegExp): string => (typeof value === 'string' && shape.test(value) ? value : bad());
const whole = (value: unknown, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : bad());
const KEY = /^[0-9a-f]{64}$/;
const ADDRESS = /^[a-zA-Z0-9]{20,100}$/;

const READ: { [K in Kind]: (raw: Raw) => Messages[K] } = {
  offer: (raw) => ({
    lockSats: BigInt(whole(raw.lockSats, 21e14)),
    payer: text(raw.payer, /^(both|onchain|lightning)$/) as Payer,
    creator: text(raw.creator, /^(onchain|lightning)$/) as Role,
  }),
  key: (raw) => ({ claimKey: text(raw.claimKey, KEY) }),
  terms: (raw) => ({ refundKey: text(raw.refundKey, KEY), invoice: text(raw.invoice, /^ln[a-z0-9]{100,4000}$/), returnTo: text(raw.returnTo, ADDRESS) }),
  agrees: (raw) => ({ address: text(raw.address, ADDRESS), at: whole(raw.at, 1e11) }),
  returns: (raw) => ({
    txid: text(raw.txid, KEY),
    vout: whole(raw.vout, 1e6),
    feeRate: typeof raw.feeRate === 'number' && raw.feeRate >= LOWEST_RATE && raw.feeRate <= 1000 ? raw.feeRate : bad(),
    signature: text(raw.signature, /^[0-9a-f]{128}$/),
  }),
};

export const readMessage = <K extends Kind>(kind: K, raw: unknown): Messages[K] => (raw && typeof raw === 'object' ? READ[kind](raw as Raw) : bad());
/** Do JSON: bigint jako číslo, víc než 21 milionů BTC v něm nebude. */
export const plain = (value: object): object => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? Number(v) : v))) as object;
export const signatureOf = (message: Messages['returns']): Uint8Array => hex.decode(message.signature);
