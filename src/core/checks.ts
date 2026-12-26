// Rozhodnutí, na kterých stojí peníze. Dělá je prohlížeč uživatele z údajů, které si sám ověřil; tvrzení serveru
// ani protistrany sem nevstupují. Každá funkce vrátí seznam důvodů proč ne; prázdný seznam znamená ano.
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import type { Contract } from './contract.ts';
import type { Deal } from './deal.ts';
import type { Invoice } from './invoice.ts';
import { confirmationsFor, DRAFT_SPARE, INVOICE_VALID_AT_PAY, invoiceValidAtLock, LOCK_BLOCKS, MAX_INVOICE_DELAY, START_SECONDS, START_WINDOW } from './limits.ts';

const list = (...rules: [bad: boolean, reason: string][]): string[] => rules.filter(([bad]) => bad).map(([, reason]) => reason);

/** Doklad o platbě: tajemství, jehož otisk je hash na faktuře. Dokazuje i to, že ho peněženka umí ukázat. */
export function isProof(text: string, hash: string): boolean {
  const clean = text.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(clean) && hex.encode(sha256(hex.decode(clean))) === hash;
}

/** Faktura na poplatek služby: přesně na domluvenou částku. */
export const feeProblems = (invoice: Invoice, deal: Deal, now: number): string[] =>
  list(
    [invoice.msats !== deal.feeSats * 1000n, 'poplatek nesouhlasí s vyhlášenou sazbou'],
    [invoice.expiresAt <= now, 'faktura na poplatek už neplatí'],
  );

/** Smí on-chain strana poslat BTC do zámku? `usedHashes` jsou hashe všech jejích dřívějších swapů. */
export const lockProblems = (invoice: Invoice, deal: Deal, now: number, usedHashes: readonly string[]): string[] =>
  list(
    [invoice.msats !== deal.invoiceSats * 1000n, 'faktura nezní na domluvenou částku'],
    [invoice.expiresAt < now + invoiceValidAtLock(deal.lockSats), 'faktura by mohla vypršet dřív, než se zámek potvrdí'],
    [invoice.delay > MAX_INVOICE_DELAY, 'peněženka si říká o příliš dlouhé zdržení platby'],
    // Tajemství prvního swapu je po výběru veřejné. Druhý zámek se stejným hashem by šel vybrat bez zaplacení.
    [usedHashes.includes(invoice.hash), 'tahle faktura už byla použita'],
  );

/** Smí faktura připravená předem odejít sama? Po souhlasu protistrany už vyměnit nejde, proto musí platit o něco déle. */
export const draftProblems = (invoice: Invoice, deal: Deal, now: number, usedHashes: readonly string[]): string[] => lockProblems(invoice, deal, now + DRAFT_SPARE, usedHashes);

/** Zámek tak, jak ho prohlížeč přečetl z řetězce. */
export interface SeenLock {
  output: Uint8Array;
  sats: bigint;
  /** 0 = zatím jen v mempoolu. */
  confirmations: number;
  /** Čas bloku se zámkem (unix sekundy), null dokud není potvrzený. */
  since: number | null;
}

/** Jediný důvod, který časem sám pomine. Všechny ostatní znamenají, že se platit nebude. */
export const NOT_CONFIRMED = 'zámek ještě není potvrzený';

/** Smí Lightning strana zaplatit fakturu? */
export function payProblems(invoice: Invoice, deal: Deal, contract: Contract, lock: SeenLock, now: number): string[] {
  return list(
    [invoice.hash !== contract.terms.hash, 'faktura a zámek k sobě nepatří'],
    [invoice.msats !== deal.invoiceSats * 1000n, 'faktura nezní na domluvenou částku'],
    [invoice.delay > MAX_INVOICE_DELAY, 'příjemce by mohl platbu zdržet příliš dlouho'],
    [invoice.expiresAt < now + INVOICE_VALID_AT_PAY, 'faktura brzy vyprší'],
    [hex.encode(lock.output) !== hex.encode(contract.output), 'BTC neleží v domluveném zámku'],
    [lock.sats < deal.lockSats, 'v zámku je méně BTC, než se domluvilo'],
    [lock.confirmations < confirmationsFor(deal.lockSats), NOT_CONFIRMED],
    // Čas je druhá pojistka: kdo by novější bloky zatajil, toho prozradí stáří bloku se zámkem.
    [lock.confirmations > START_WINDOW || (lock.since !== null && now - lock.since > START_SECONDS), 'od potvrzení zámku uplynulo moc času'],
  );
}

/** Kolik bloků zbývá, než si on-chain strana může vzít BTC zpět. Vybírat se má hned, tohle je pro naléhavost. */
export const blocksLeft = (confirmations: number): number => Math.max(0, LOCK_BLOCKS - confirmations);

/** Co prohlížeč Lightning strany ví o své platbě. `unknown` = faktura už byla ukázaná a výsledek neznáme. */
export type Payment = 'not-shown' | 'unknown' | 'failed' | 'paid';

/**
 * Smí Lightning strana podepsat okamžité vrácení? Jen když je jisté, že její platba neprošla.
 * Podpisem swap končí: faktura jde zaplatit i po neúspěšném pokusu, ale BTC už by v zámku nemusely být. Aplikace ji
 * proto po podpisu nesmí znovu ukázat a musí uživateli říct, ať ji neplatí ani z historie peněženky.
 */
export const releaseProblems = (payment: Payment): string[] =>
  list(
    [payment === 'unknown', 'není jisté, jak platba dopadla'],
    [payment === 'paid', 'faktura je zaplacená, BTC si vyber'],
  );
