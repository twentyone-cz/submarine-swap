// Kde swap právě je a co má tahle strana udělat. Čistá funkce: z toho, co má prohlížeč uložené, co přišlo od
// protistrany a co je vidět na řetězci. Peníze se řídí řetězcem, zprávy a server jen pomáhají.
import { schnorr } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { blocksLeft, isProof, draftProblems, lockProblems, NOT_CONFIRMED, type Payment, payProblems } from './checks.ts';
import { type Contract, contractOf } from './contract.ts';
import { type Deal, dealOf, type Offer } from './deal.ts';
import type { Seen } from './chain.ts';
import { type Invoice, type Network, readInvoice } from './invoice.ts';
import { confirmationsFor, LOCK_OFFER_WINDOW } from './limits.ts';
import type { Messages, Role } from './messages.ts';
import type { Coin } from './spend.ts';

/** Co o swapu ví server a co přišlo od protistrany (už rozšifrované a zkontrolované na tvar). */
export interface Remote {
  joined: boolean;
  closed: boolean;
  feePaid: boolean;
  key?: Messages['key'];
  terms?: Messages['terms'];
  agrees?: Messages['agrees'];
  returns?: Messages['returns'];
}

/** Vše, co si o swapu pamatuje prohlížeč. Je to zároveň obsah zálohy. */
export interface Session {
  v: 1;
  id: string;
  network: Network;
  role: Role;
  creator: boolean;
  linkKey: string;
  /** Krátký kód, ze kterého se počítá id i linkKey. Starší výměny ho nemají. */
  code?: string;
  token: string;
  offer: Offer;
  secretKey: string;
  createdAt: number;
  backup: boolean;
  payment: Payment;
  /** Podmínky, na kterých se strany shodly. Od té chvíle platí tyhle, ať pošle protistrana nebo server cokoli dalšího. */
  pinned?: { invoice: string; peerKey: string; returnTo: string };
  /** Faktura a adresa pro vrácení, které si on-chain strana připravila, než protistrana zaplatila poplatek. Odejdou samy. */
  draft?: { invoice: string; returnTo: string };
  /** Všechny faktury na poplatek, které uživatel viděl. Doklad smí patřit ke kterékoli z nich. */
  fees?: string[];
  /** Kam si Lightning strana nechá poslat BTC. */
  claimTo?: string;
  proof?: string;
  /** Podpis k vrácení už tenhle prohlížeč vydal. Ukládá se dřív, než podpis odejde, a fakturu pak nikdy neukáže. */
  released?: boolean;
  coin?: Coin;
  sent?: { txid: string; feeRate: number; at: number };
  credit?: string;
  /** Tenhle prohlížeč má k výměně zapnutá upozornění. */
  notify?: boolean;
  remote: Remote;
}

export type Step =
  | 'invite' | 'closed' | 'done' | 'returned' | 'returning'
  // Lightning strana
  | 'fee' | 'await-terms' | 'bad-terms' | 'agree' | 'await-lock' | 'pay' | 'resolve' | 'claim' | 'claiming' | 'release' | 'released' | 'late'
  // on-chain strana
  | 'await-fee' | 'terms' | 'offer' | 'await-agree' | 'stale' | 'backup' | 'lock' | 'await-payment' | 'return' | 'refund'
  // obě
  | 'await-confirmation';

export interface Plan {
  step: Step;
  deal: Deal;
  why: string[];
  invoice?: Invoice;
  contract?: Contract;
}

export const publicKeyOf = (session: Pick<Session, 'secretKey'>): string => hex.encode(schnorr.getPublicKey(hex.decode(session.secretKey)));

/** Podmínky, se kterými prohlížeč právě počítá: dohodnuté, jinak poslední nabídnuté protistranou. */
const termsOf = ({ pinned, remote, role }: Session): Session['pinned'] =>
  pinned ?? (role === 'lightning' && remote.terms ? { invoice: remote.terms.invoice, peerKey: remote.terms.refundKey, returnTo: remote.terms.returnTo } : undefined);

/**
 * Lightning strana už souhlasila, ale protistrana poslala jinou fakturu. Tu jde vyměnit jen do souhlasu, takže ten náš
 * k serveru nedorazil a platí nová faktura. Jakmile byla faktura ukázaná, nemění se nic.
 */
export const isReplaced = ({ role, pinned, payment, remote }: Session): boolean =>
  role === 'lightning' && payment === 'not-shown' && !!pinned && !!remote.terms && !remote.agrees && remote.terms.invoice !== pinned.invoice;

export function planOf(session: Session, seen: Seen | null, now: number, usedHashes: readonly string[] = []): Plan {
  const { role, network, remote } = session;
  const deal = dealOf(session.offer);
  const plan = (step: Step, why: string[] = []): Plan => ({ step, deal, why, ...(invoice && { invoice }), ...(contract && { contract }) });
  let invoice: Invoice | undefined;
  let contract: Contract | undefined;

  const terms = termsOf(session);
  if (terms) {
    try {
      invoice = readInvoice(terms.invoice, network);
      const own = publicKeyOf(session);
      contract = contractOf({ network, hash: invoice.hash, claimKey: role === 'lightning' ? own : terms.peerKey, refundKey: role === 'onchain' ? own : terms.peerKey });
    } catch (error) {
      return plan(role === 'lightning' ? 'bad-terms' : 'terms', [(error as Error).message]);
    }
  }

  // Zámek je otevřený: rozhodl řetězec.
  // Nepotvrzené vrácení ale nic nedokazuje: kdyby mu Lightning strana uvěřila, přestala by vybírat.
  if (seen?.spent && (role === 'onchain' || seen.spent.how === 'claim' || seen.spent.confirmations)) {
    const { how, confirmations } = seen.spent;
    if (role === 'onchain') return plan(how === 'claim' ? 'done' : confirmations ? 'returned' : 'returning');
    if (how === 'claim') return plan(confirmations ? 'done' : 'claiming');
    return plan(session.payment === 'paid' ? 'late' : 'returned');
  }
  if (!remote.joined) return plan(remote.closed ? 'closed' : 'invite');
  return role === 'lightning' ? lightning() : onchain();

  function lightning(): Plan {
    if (!remote.feePaid || !remote.key || !session.claimTo) return plan(remote.closed ? 'closed' : 'fee');
    if (!invoice || !contract) return plan(remote.closed ? 'closed' : 'await-terms');
    if (session.proof && isProof(session.proof, invoice.hash)) return plan('claim');
    if (session.released || remote.returns) return plan(remote.returns ? 'released' : 'release');
    if (session.payment === 'failed') return plan('release');
    const problems = seen ? payProblems(invoice, deal, contract, seen.lock, now) : [];
    if (session.payment === 'unknown') return plan(problems.length || !seen ? 'resolve' : 'pay', problems);
    if (seen) {
      const final = problems.filter((p) => p !== NOT_CONFIRMED);
      // Platit se už nebude a faktura nebyla ukázaná, takže vrácení nic neohrozí. Podepisuje se až potvrzená platba.
      if (final.length || remote.closed) return plan(seen.lock.confirmations ? 'release' : 'await-confirmation', final);
      return plan(problems.length ? 'await-confirmation' : 'pay', problems);
    }
    if (remote.closed) return plan('closed');
    if (session.pinned && remote.agrees) return plan('await-lock');
    const refused = lockProblems(invoice, deal, now, []);
    return refused.length ? plan('bad-terms', refused) : plan('agree');
  }

  function onchain(): Plan {
    if (!remote.feePaid || !remote.key) return plan(remote.closed ? 'closed' : 'await-fee');
    if (!invoice || !contract) {
      if (remote.closed) return plan('closed');
      if (!session.draft) return plan('terms');
      const late = draftProblems(readInvoice(session.draft.invoice, network), deal, now, usedHashes);
      return late.length ? plan('terms', late) : plan('offer');
    }
    if (seen) {
      // Souhlas patří k jedné konkrétní platbě. Další, omylem poslaná, si počká na konec lhůty.
      if (remote.returns?.txid === seen.coin.txid && remote.returns.vout === seen.coin.vout) return plan('return');
      const { confirmations } = seen.lock;
      if (confirmations && !blocksLeft(confirmations)) return plan('refund');
      return plan(confirmations < confirmationsFor(deal.lockSats) ? 'await-confirmation' : 'await-payment');
    }
    if (remote.closed) return plan('closed');
    const problems = lockProblems(invoice, deal, now, usedHashes);
    if (!remote.agrees) return problems.length ? plan('terms', problems) : plan('await-agree');
    if (remote.agrees.address !== contract.address) return plan('stale', ['protistrana souhlasila s jinou adresou']);
    const age = now - remote.agrees.at;
    if (age > LOCK_OFFER_WINDOW || age < -600) return plan('stale', ['uplynula hodina, po kterou protistrana na BTC čeká']);
    if (problems.length) return plan('stale', problems);
    return plan(session.backup ? 'lock' : 'backup');
  }
}
