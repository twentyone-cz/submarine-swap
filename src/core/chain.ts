// Co klient potřebuje vědět o řetězci. Odpovídá na to náš server a klient si odpovědi sám ověří (proven.ts), nebo
// v nouzi veřejné průzkumníky, kterým se věří, jen když se shodnou aspoň dva (explorer.ts).
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import type { SeenLock } from './checks.ts';
import type { Contract } from './contract.ts';
import type { Coin } from './spend.ts';

export type How = 'claim' | 'refund' | 'return';
export interface Seen {
  coin: Coin;
  lock: SeenLock;
  /** Čím byl zámek otevřen; null = pořád drží. Bez potvrzení je to jen oznámení, ne důkaz. */
  spent: { how: How; txid: string; confirmations: number } | null;
}
export interface Chain {
  /** Výška posledního bloku podle zdroje, jen pro zobrazení. Rozhoduje se podle počtu potvrzení. */
  readonly tip: number | null;
  /** Platby do zámku od největší. */
  look(contract: Contract): Promise<Seen[]>;
  /** Sazba v sat/vB na potvrzení zhruba do půl hodiny. */
  feeRate(): Promise<number>;
  send(raw: string): Promise<void>;
}

/** Kterou cestou byl zámek otevřen. Výběr se uzná, jen když v něm opravdu je tajemství z faktury. */
export function howOf(contract: Contract, witness: readonly Uint8Array[]): How | undefined {
  const script = witness.at(-2);
  if (!script) return undefined;
  const is = (path: { script: Uint8Array }) => hex.encode(path.script) === hex.encode(script);
  if (is(contract.claim)) return witness[1] && hex.encode(sha256(witness[1])) === contract.terms.hash ? 'claim' : undefined;
  return is(contract.refund) ? 'refund' : is(contract.together) ? 'return' : undefined;
}
/** Pod 0,1 sat/vB uzly transakce nepředávají. Když zdroj sazbu nezná, bere se 1. */
export const LOWEST_RATE = 0.1;
export const saneRate = (rate: number): number => (rate > 0 ? Math.min(300, Math.max(LOWEST_RATE, Math.ceil(rate * 100) / 100)) : 1);
/** Uzel odmítl transakci jen proto, že ji už má. */
export const isKnown = (said: string): boolean => /already|same-nonwitness|txn-known/i.test(said);
