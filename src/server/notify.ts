// Kdy koho zavolat zpátky ke stránce. Volá se jen strana, která je na řadě a o upozornění si řekla.
import { hex } from '@scure/base';
import { confirmationsFor } from '../core/limits.ts';
import type { Kind, Role } from '../core/messages.ts';
import { readTx } from '../core/proof.ts';
import type { Answer, Source } from '../core/proven.ts';
import type { Push } from './push.ts';
import type { Store } from './store.ts';

/** Leží v zámku dost peněz a je dost potvrzený? Jen pro upozornění, o placení rozhoduje prohlížeč podle důkazů. */
function isReady({ tip, txs }: Answer, script: string, sats: bigint): boolean {
  return txs.some(({ raw, block }) => {
    if (!block || tip - block.height + 1 < confirmationsFor(sats)) return false;
    try {
      return readTx(raw).outputs.some((out) => out.sats >= sats && hex.encode(out.script) === script);
    } catch {
      return false;
    }
  });
}

export class Notifier {
  readonly key: string;
  readonly #store: Store;
  readonly #chain: Source;
  readonly #push: Push;
  readonly #patience: number;
  readonly #log: (line: string) => void;
  readonly #timers = new Set<NodeJS.Timeout>();
  /** `patience`: jak dlouho počkat, jestli to otevřená stránka neudělá sama (v milisekundách). */
  constructor(store: Store, chain: Source, push: Push, { patience = 10_000, log = console.error }: { patience?: number; log?: (line: string) => void } = {}) {
    this.key = push.key;
    this.#store = store;
    this.#chain = chain;
    this.#push = push;
    this.#patience = patience;
    this.#log = log;
  }

  async call(id: string, role: Role): Promise<void> {
    await Promise.all(this.#store.watchers(id, role).map(async (address) => {
      try {
        if ((await this.#push.send(address)) === 'gone') this.#store.unwatch(address);
      } catch (error) {
        this.#log(`upozornění neodešlo: ${(error as Error).message}`);
      }
    }));
  }
  /** Přišla zpráva: kdo je teď na řadě? */
  sent(id: string, kind: Kind): void {
    if (kind === 'agrees' || kind === 'returns') return void this.call(id, 'onchain');
    // Připravenou fakturu pošle otevřená stránka sama během pár vteřin, a stejně tak ji protistrana sama zkontroluje.
    const [next, who] = kind === 'key' ? ['terms', 'onchain'] as const : ['agrees', 'lightning'] as const;
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (!this.#store.has(id, next)) void this.call(id, who);
    }, this.#patience).unref();
    this.#timers.add(timer);
  }
  /** Před zavřením databáze. */
  stop = (): void => this.#timers.forEach(clearTimeout);
  /** Potvrzené zámky: Lightning strana může platit. */
  async checkLocks(): Promise<void> {
    for (const { swap, script, sats } of this.#store.awaitedLocks()) {
      try {
        if (!isReady(await this.#chain.lock(script), script, sats)) continue;
      } catch {
        continue; // řetězec teď nejde přečíst, zkusí se to za chvíli
      }
      this.#store.lockTold(swap);
      await this.call(swap, 'lightning');
    }
  }
}
