// Co v zámku opravdu leží. Server to nikomu nevěří a čte si řetězec sám: podle toho propadne poplatek a odejde upozornění.
// O placení rozhoduje prohlížeč podle důkazů.
import { hex } from '@scure/base';
import { confirmationsFor, LOCK_COMING_WINDOW } from '../core/limits.ts';
import { readTx } from '../core/proof.ts';
import type { Answer, Source } from '../core/proven.ts';
import type { Notifier } from './notify.ts';
import { Refused, type Store } from './store.ts';

/** Kdy po zámku připomenout Lightning straně, že jí možná zbývá vybrat BTC. Zámek trvá asi 15 dní, v rychlých týdnech 14. */
const REMIND = [1, 7, 13].map((days) => days * 86_400);

/** Kolik potvrzení má platba, která na zámek stačí. 0 = čeká na blok, undefined = žádná taková není. */
function depthOf({ tip, txs }: Answer, script: string, sats: bigint): number | undefined {
  const depths = txs.filter(({ raw }) => {
    try {
      return readTx(raw).outputs.some((out) => out.sats >= sats && hex.encode(out.script) === script);
    } catch {
      return false;
    }
  }).map(({ block }) => (block ? tip - block.height + 1 : 0));
  return depths.length ? Math.max(0, ...depths) : undefined;
}

export class Locks {
  readonly #store: Store;
  readonly #chain: Source;
  readonly #notifier: Notifier | undefined;
  constructor(store: Store, chain: Source, notifier?: Notifier) {
    this.#store = store;
    this.#chain = chain;
    this.#notifier = notifier;
  }

  /** Má zámek dost potvrzení? Pak poplatek propadl, adresu už server nepotřebuje a Lightning strana může platit. */
  async settle(id: string): Promise<boolean> {
    const lock = this.#store.lock(id);
    if (!lock) return true;
    const depth = depthOf(await this.#chain.lock(lock.script), lock.script, lock.sats) ?? 0;
    if (depth < confirmationsFor(lock.sats)) return false;
    if (this.#store.settled(id)) void this.#notifier?.call(id, 'lightning');
    return true;
  }
  /** Zámky, na které čeká někdo se zapnutým upozorněním, a připomínky těm, kdo ještě neskončili. */
  async checkAll(): Promise<void> {
    for (const id of this.#store.awaited()) await this.settle(id).catch(() => {}); // řetězec teď nejde přečíst, zkusí se to za chvíli
    for (const id of this.#store.overdue(REMIND)) void this.#notifier?.call(id, 'lightning');
  }
  /** Před zrušením: platba, která do zámku dorazila nebo je na cestě, mu brání. */
  async beforeCancel(id: string): Promise<void> {
    const lock = this.#store.lock(id);
    if (!lock) return;
    const answer = await this.#chain.lock(lock.script).catch(() => {
      throw new Refused(503, 'teď nejde ověřit, jestli už BTC nejsou v zámku, zkus to za chvíli');
    });
    const depth = depthOf(answer, lock.script, lock.sats);
    if (depth) this.#store.locked(id);
    // Platba s malým poplatkem se dá v síti držet dlouho, donekonečna kvůli ní čekat nejde.
    else if (depth === 0 && this.#store.now() < lock.agreedAt + LOCK_COMING_WINDOW) throw new Refused(409, 'platba do zámku čeká na potvrzení, výměnu teď zrušit nejde');
  }
}
