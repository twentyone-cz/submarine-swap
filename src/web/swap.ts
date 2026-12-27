// Jedna rozdělaná výměna v prohlížeči: ptá se serveru a řetězce, nechá si spočítat další krok a dělá to, co jde samo.
import { schnorr } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import config from '#config';
import { blocksLeft, draftProblems, feeProblems, isProof, lockProblems, releaseProblems } from '../core/checks.ts';
import { outputOf } from '../core/contract.ts';
import { dealOf, type Offer } from '../core/deal.ts';
import type { Chain, Seen } from '../core/chain.ts';
import { Explorers } from '../core/explorer.ts';
import { isReplaced, type Plan, planOf, publicKeyOf, type Remote, type Session, type Step } from '../core/flow.ts';
import { readInvoice } from '../core/invoice.ts';
import { CLAIM_MARGIN, confirmationsFor, LOCK_BLOCKS } from '../core/limits.ts';
import { AUTHOR, type Kind, type Messages, other, plain, readMessage, type Role, signatureOf } from '../core/messages.ts';
import { ProvenChain } from '../core/proven.ts';
import { newCode, open, openCode, seal } from '../core/seal.ts';
import { affordable, agreeToReturn, claim, type Coin, refund, returnNow, type Signed } from '../core/spend.ts';
import * as memory from './memory.ts';
import { subscribe } from './notice.ts';
import * as service from './service.ts';

export const now = (): number => Math.floor(Date.now() / 1000);
const ours = new ProvenChain(service.chain, config.easiestBlock);
const publicOnes = new Explorers(config.explorers);
/** Tady už se nic nestane, takže není koho volat zpátky. */
const ENDED = new Set<Step>(['done', 'returned', 'released', 'late']);

const fresh = (part: Pick<Session, 'id' | 'role' | 'creator' | 'linkKey' | 'code' | 'token' | 'offer'>, joined: boolean): Session => ({
  v: 1, network: config.network, secretKey: hex.encode(schnorr.utils.randomSecretKey()), createdAt: now(), backup: false, payment: 'not-shown',
  remote: { joined, closed: false, feePaid: false }, ...part,
});

export async function createSwap(role: Role, offer: Offer): Promise<Session> {
  dealOf(offer);
  const code = newCode();
  const { id, key: linkKey } = await openCode(code);
  const box = await seal(linkKey, id, 'offer', plain({ ...offer, creator: role }));
  const { token } = await service.create({ id, lockSats: Number(offer.lockSats), role, offer: box });
  const session = fresh({ id, role, creator: true, linkKey, code, token, offer }, false);
  memory.save(session);
  memory.keep();
  return session;
}

/** Nabídka z odkazu, ještě před přijetím. */
export async function readOffer(id: string, key: string): Promise<{ offer: Messages['offer']; taken: boolean }> {
  const { messages, joined, closed } = await service.view(id);
  if (!messages.offer) throw new Error('výměna je neúplná');
  let offer: Messages['offer'];
  try {
    offer = readMessage('offer', await open(key, id, 'offer', messages.offer));
  } catch {
    throw new Error('odkaz není celý, popros o něj protistranu znovu');
  }
  dealOf(offer);
  return { offer, taken: joined || closed };
}
export async function acceptSwap(id: string, linkKey: string, { creator, lockSats, payer }: Messages['offer'], code?: string): Promise<Session> {
  const { token } = await service.join(id);
  const session = fresh({ id, role: other(creator), creator: false, linkKey, ...(code && { code }), token, offer: { lockSats, payer } }, true);
  memory.save(session);
  memory.keep();
  return session;
}

export class Swap {
  session: Session;
  seen: Seen | null = null;
  plan: Plan;
  /** Čím se čte a posílá. Veřejné průzkumníky zapíná jen uživatel, když naše služba neodpovídá. */
  chain: Chain = ours;
  /** Naše služba neumí přečíst řetězec. */
  blind = false;
  /** Co se teď nedaří na pozadí. Zkouší se to dál. */
  trouble = '';
  /** Fakturu ukázala už tahle otevřená stránka. Kdo se vrátil později nebo ze zálohy, toho se nejdřív ptáme, jestli není zaplacená. */
  invoiceShown = false;
  readonly #changed: () => void;
  #lookedAt = 0;
  #marked = false;
  #running = false;

  constructor(session: Session, changed: () => void) {
    this.session = session;
    this.#changed = changed;
    this.plan = this.#planned();
  }
  #planned = (): Plan => planOf(this.session, this.seen, now(), memory.usedHashes(this.session.id));

  #save(change: Partial<Session>): void {
    this.session = { ...this.session, ...change };
    memory.save(this.session);
    this.plan = this.#planned();
    this.#changed();
  }

  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    const troubles: string[] = [];
    const attempt = async (work: () => Promise<void>) => work().catch((error: Error) => void troubles.push(error.message));
    // Server a řetězec se čtou nezávisle: výpadek jednoho nesmí zastavit druhé.
    await Promise.all([attempt(() => this.#readServer()), attempt(() => this.#readChain())]);
    this.plan = this.#planned();
    await attempt(() => this.#act());
    this.trouble = troubles[0] ?? '';
    this.plan = this.#planned();
    this.#running = false;
    this.#changed();
  }

  async #readServer(): Promise<void> {
    const { id, linkKey, remote } = this.session;
    const { messages, joined, closed, feePaid } = await service.view(id);
    const next: Remote = { ...remote, joined: joined || remote.joined, closed, feePaid: feePaid || remote.feePaid };
    const read = async <K extends Exclude<Kind, 'offer'>>(kind: K): Promise<Messages[K] | undefined> =>
      messages[kind] === undefined ? undefined : readMessage(kind, await open(linkKey, id, kind, messages[kind]));
    const [key, terms, agrees, returns] = await Promise.all([read('key'), read('terms'), read('agrees'), read('returns')]);
    Object.assign(next, key && { key }, terms && { terms }, agrees && { agrees }, returns && { returns });
    if (JSON.stringify(next) !== JSON.stringify(remote)) this.#save({ remote: next, ...(isReplaced({ ...this.session, remote: next }) && { pinned: undefined }) });
  }

  async #readChain(): Promise<void> {
    const { contract, deal } = this.plan;
    if (!contract || Date.now() - this.#lookedAt < config.chainEvery * 1000) return;
    this.#lookedAt = Date.now();
    const found = await this.chain.look(contract).then((all) => ((this.blind = false), all), (error: Error) => {
      this.blind = true;
      throw error;
    });
    const { coin } = this.session;
    // Lightning strana se drží platby, kterou si jednou vybrala. On-chain stranu zajímá hlavně to, co ještě leží v zámku.
    const same = this.session.role === 'lightning' && coin ? found.find((f) => f.coin.txid === coin.txid && f.coin.vout === coin.vout) : found.find((f) => !f.spent);
    const pick = same ?? found.find((f) => f.lock.sats >= deal.lockSats) ?? found[0] ?? null;
    if (!pick && this.seen) return; // zdroje se zpozdily, na vědomém stavu se nic nemění
    this.seen = pick;
    if (pick?.lock.confirmations && !coin) this.#save({ coin: pick.coin });
    // Server se teď může podívat sám a adresu zámku zapomenout.
    if (pick && !this.#marked && pick.lock.sats >= deal.lockSats && pick.lock.confirmations >= confirmationsFor(deal.lockSats)) {
      this.#marked = true;
      void service.locked(this.session.id, this.session.token).then(({ done }) => (this.#marked = done), () => (this.#marked = false));
    }
  }

  /** Kroky, ke kterým uživatele nepotřebujeme. */
  async #act(): Promise<void> {
    const { plan, session, seen } = this;
    const { contract } = plan;
    if (plan.step === 'agree' && contract) {
      const terms = session.remote.terms!;
      // Co jednou platí, to už se nemění, ani když souhlas napoprvé neodešel.
      if (!session.pinned) this.#save({ pinned: { invoice: terms.invoice, peerKey: terms.refundKey, returnTo: terms.returnTo } });
      await this.#send('agrees', { address: contract.address, at: now() });
    }
    if (plan.step === 'offer') this.#pin(session.draft!);
    // Faktura, která napoprvé neodešla (třeba výpadek spojení), se pošle znovu.
    if (this.plan.step === 'await-agree' && this.session.remote.terms?.invoice !== this.session.pinned!.invoice) await this.#sendTerms();
    if (plan.step === 'claim' && contract && session.coin) await this.#broadcast((feeRate) => claim({ contract, coin: session.coin!, to: session.claimTo!, feeRate }, hex.decode(session.proof!), hex.decode(session.secretKey)));
    if (plan.step === 'release' && contract && seen?.lock.confirmations) {
      const problems = releaseProblems(session.payment);
      if (problems.length) throw new Error(problems[0]);
      this.#save({ released: true }); // nejdřív si to zapamatovat, teprve potom podpis vydat
      const { coin } = seen;
      const feeRate = Math.max(1, await this.chain.feeRate()); // podepisují oba, zrychlit ji už nepůjde
      const signature = agreeToReturn({ contract, coin, to: session.pinned!.returnTo, feeRate }, hex.decode(session.secretKey));
      await this.#send('returns', { txid: coin.txid, vout: coin.vout, feeRate, signature: hex.encode(signature) });
    }
    if (plan.step === 'return' && contract && seen) {
      const agreed = session.remote.returns!;
      if (agreed.txid !== seen.coin.txid || agreed.vout !== seen.coin.vout) throw new Error('souhlas s vrácením patří k jiné platbě');
      if (agreed.feeRate > Math.max(10, 3 * (await this.chain.feeRate()))) throw new Error('protistrana navrhla přehnaný poplatek za vrácení');
      await this.#broadcast(() => returnNow({ contract, coin: seen.coin, to: session.pinned!.returnTo, feeRate: agreed.feeRate }, signatureOf(agreed), hex.decode(session.secretKey)));
    }
    if (session.notify && ENDED.has(plan.step)) await service.quiet(session.id, session.token).then(() => this.#save({ notify: false }), () => {});
  }

  /** Lhůta tlačí jen Lightning stranu. On-chain straně BTC po konci zámku nikdo nevezme. */
  #affordable = (coin: Coin, rate: number): number => affordable(coin, rate, this.session.role === 'lightning' ? (this.left ?? undefined) : undefined);

  /** Pošle transakci a zapamatuje si ji. Dokud ji není vidět na řetězci, zkouší to po minutě znovu. */
  async #broadcast(make: (feeRate: number) => Signed, rate?: number): Promise<void> {
    const { sent } = this.session;
    if (!rate && sent && now() - sent.at < 60) return;
    const coin = this.session.coin ?? this.seen!.coin;
    const send = async (wanted: number) => {
      const feeRate = this.#affordable(coin, wanted);
      const tx = make(feeRate);
      await this.chain.send(tx.hex);
      this.#lookedAt = 0;
      this.#save({ sent: { txid: tx.txid, feeRate, at: now() } });
    };
    if (rate || !sent) return send(rate ?? (await this.chain.feeRate()));
    try {
      await send(sent.feeRate);
    } catch (error) {
      // Síť mezitím podražila a transakci zahodila. Se starou sazbou by ji už nevzala nikdy.
      const fresh = await this.chain.feeRate();
      if (fresh <= sent.feeRate) throw error;
      await send(fresh);
    }
  }

  async #send<K extends Kind>(kind: K, message: Messages[K]): Promise<void> {
    const { id, token, linkKey, role, creator } = this.session;
    if (AUTHOR[kind] !== role && !(AUTHOR[kind] === 'creator' && creator)) throw new Error('tuhle zprávu posílá druhá strana');
    // Server z faktury ani souhlasu nic nepřečte. Zámek mu říkají obě strany, aby si sám ověřil, že v něm BTC jsou.
    const { contract } = this.plan;
    const script = (kind === 'terms' || kind === 'agrees') && contract ? hex.encode(contract.output) : undefined;
    await service.send(id, token, kind, await seal(linkKey, id, kind, plain(message)), script);
    await this.#readServer();
  }
  #address(text: FormDataEntryValue | null): string {
    const address = String(text ?? '').trim().replace(/^bitcoin:/i, '').replace(/\?.*$/, '');
    try {
      outputOf(config.network, address);
    } catch {
      throw new Error('tohle není platná bitcoinová adresa');
    }
    return address;
  }

  // ── co dělá uživatel ──────────────────────────────────────────

  /** Faktura na poplatek, dokud platí. */
  feeInvoice(): string | undefined {
    const text = this.session.fees?.[0];
    return text && readInvoice(text, config.network).expiresAt > now() + 60 ? text : undefined;
  }
  /** Faktura na poplatek; klient ji ukáže, jen když zní přesně na vyhlášenou částku. */
  async askFee(credit?: string): Promise<void> {
    const answer = await service.fee(this.session.id, this.session.token, credit);
    if (credit && answer.paid) memory.dropCredit(credit);
    if (answer.invoice) {
      const invoice = readInvoice(answer.invoice, config.network);
      const problems = feeProblems(invoice, this.plan.deal, now());
      if (problems.length) throw new Error(problems[0]);
      this.#save({ fees: [...new Set([answer.invoice, ...(this.session.fees ?? [])])] });
    }
    await this.#readServer();
    this.#changed();
  }
  async proveFee(text: FormDataEntryValue | null): Promise<void> {
    const proof = String(text ?? '').trim().toLowerCase();
    if (!this.session.fees?.some((text) => isProof(proof, readInvoice(text, config.network).hash))) throw new Error('tohle není doklad k téhle platbě; hledej 64 znaků označených jako preimage');
    await service.prove(this.session.id, this.session.token, proof);
    await this.#readServer();
  }
  async chooseClaim(text: FormDataEntryValue | null): Promise<void> {
    const claimTo = this.#address(text);
    if (!this.session.remote.key) await this.#send('key', { claimKey: publicKeyOf(this.session) });
    this.#save({ claimTo });
  }
  async offerTerms(invoiceText: FormDataEntryValue | null, address: FormDataEntryValue | null): Promise<void> {
    const invoice = String(invoiceText ?? '').trim().toLowerCase().replace(/^lightning:/, '');
    const returnTo = this.#address(address);
    const { feePaid, key } = this.session.remote;
    const early = !feePaid || !key;
    const problems = (early ? draftProblems : lockProblems)(readInvoice(invoice, config.network), this.plan.deal, now(), memory.usedHashes(this.session.id));
    if (problems.length) throw new Error(problems[0]);
    if (early) return this.#save({ draft: { invoice, returnTo } });
    this.#pin({ invoice, returnTo });
    await this.#sendTerms();
  }
  /** Připravenou fakturu vyměnit, dokud neodešla. */
  dropDraft = (): void => this.#save({ draft: undefined });
  #pin = (draft: NonNullable<Session['draft']>): void =>
    this.#save({ pinned: { ...draft, peerKey: this.session.remote.key!.claimKey }, draft: undefined, backup: false });
  async #sendTerms(): Promise<void> {
    const { invoice, returnTo } = this.session.pinned!;
    await this.#send('terms', { invoice, returnTo, refundKey: publicKeyOf(this.session) });
  }
  /** Zavolat zpátky, až bude tahle strana na řadě. */
  async enableNotices(): Promise<void> {
    const address = await subscribe(service.pushKey);
    await service.notify(this.session.id, this.session.token, address);
    this.#save({ notify: true });
  }
  downloadBackup(): void {
    const url = URL.createObjectURL(new Blob([memory.backupText(this.session)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `swap21-${this.session.id.slice(0, 6)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  /** Že prohlížeč soubor opravdu uložil, se jinak než jeho přečtením zjistit nedá. */
  checkBackup(text: string): void {
    memory.checkBackup(text, this.session);
    this.#save({ backup: true });
  }
  /** Od téhle chvíle mohl uživatel zaplatit, takže se vrácení už nikdy nepodepíše samo. */
  showInvoice(): void {
    this.invoiceShown = true;
    this.#save({ payment: 'unknown' });
  }
  provePayment(text: FormDataEntryValue | null): void {
    const proof = String(text ?? '').trim().toLowerCase();
    if (!isProof(proof, this.plan.invoice!.hash)) throw new Error('tohle není doklad k téhle platbě; hledej 64 znaků označených jako preimage');
    this.#save({ payment: 'paid', proof });
    void this.tick();
  }
  /** Blok, ve kterém si on-chain strana může vzít BTC zpět sama. Než se zámek potvrdí, počítá se s příštím blokem. */
  get returnBlock(): number | null {
    const { tip } = this.chain;
    return tip && tip + 1 - (this.seen?.lock.confirmations ?? 0) + LOCK_BLOCKS;
  }
  /** Kolik bloků zbývá, než si on-chain strana může vzít BTC zpět. Dokud se zámek nepotvrdí, lhůta neběží. */
  get left(): number | null {
    const confirmations = this.seen?.lock.confirmations;
    return confirmations ? blocksLeft(confirmations) : null;
  }
  /** Zrušení po dohodě. Faktura ještě nebyla ukázaná, takže vrácení nic neohrozí. */
  giveBack(): void {
    if (this.session.payment !== 'not-shown') throw new Error('fakturu už stránka ukázala, potvrď nejdřív, že platba neprošla');
    this.paymentFailed();
  }
  /** Jak platba podle peněženky dopadla. Vrácení nejde vzít zpět, takže nejistota znamená počkat. */
  confirmFailed(outcome: FormDataEntryValue | null): void {
    if (outcome !== 'none' && outcome !== 'failed') throw new Error('dokud není jisté, že platba neprošla, vrácení nepotvrzuj. Visící platba se nejpozději asi do dvou týdnů vyřeší sama a doklad jde vložit i potom');
    this.paymentFailed();
  }
  paymentFailed(): void {
    this.#save({ payment: 'failed' });
    void this.tick();
  }
  get inEmergency(): boolean {
    return this.chain !== ours;
  }
  /** Číst a posílat přes veřejné průzkumníky. Rozdělaná transakce se přes ně hned pošle znovu. */
  useExplorers(): void {
    this.chain = publicOnes;
    this.#lookedAt = 0;
    if (this.session.sent) this.#save({ sent: { ...this.session.sent, at: 0 } });
    void this.tick();
  }
  async speedUp(): Promise<void> {
    const { session, plan } = this;
    const had = session.sent?.feeRate ?? 0;
    const rate = this.#affordable(session.coin!, Math.max(await this.chain.feeRate(), Math.ceil((had + 1) * 10) / 10)); // starší uzly chtějí aspoň o 1 víc
    if (rate <= had) {
      throw new Error((this.left ?? Infinity) > CLAIM_MARGIN
        ? 'víc teď dát nejde, poplatek by snědl přes půlku částky. Transakce v síti čeká dál a poslední den před koncem zámku se strop zvedne'
        : 'víc už dát nejde, poplatek by snědl skoro celou částku. Transakce v síti čeká dál');
    }
    await this.#broadcast((feeRate) => claim({ contract: plan.contract!, coin: session.coin!, to: session.claimTo!, feeRate }, hex.decode(session.proof!), hex.decode(session.secretKey)), rate);
  }
  async takeBack(): Promise<void> {
    const { session, plan, seen } = this;
    await this.#broadcast((feeRate) => refund({ contract: plan.contract!, coin: seen!.coin, to: session.pinned!.returnTo, feeRate }, hex.decode(session.secretKey)));
  }
  async cancel(): Promise<void> {
    const { credit } = await service.cancel(this.session.id, this.session.token);
    if (credit) {
      memory.addCredit({ code: credit, sats: this.plan.deal.feeSats });
      this.#save({ credit });
    }
    await this.#readServer();
    this.#changed();
  }
}
