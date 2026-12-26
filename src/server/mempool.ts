// Čtení řetězce z jedné instance mempool.space (rozhraní REST). Věřit jí není potřeba, důkazy ověřuje klient.
// Ptá se jen náš server: instance vidí adresy zámků, ale ne IP adresy lidí.
import { bech32m, hex } from '@scure/base';
import { isKnown } from '../core/chain.ts';
import type { Network } from '../core/invoice.ts';
import { type Answer, type Given, HEADERS, type Source } from '../core/proven.ts';
import { Refused } from './store.ts';

interface Tx {
  txid: string;
  status: { confirmed: boolean; block_height?: number; block_hash?: string };
  vin: { txid: string; vout: number }[];
  vout: { scriptpubkey: string; value: number }[];
}
interface Block { height: number; version: number; previousblockhash: string; merkle_root: string; timestamp: number; bits: number; nonce: number }

const PREFIX: Record<Network, string> = { mainnet: 'bc', signet: 'tb', regtest: 'bcrt' };
const MOST_PAGES = 10;
/** Důkazy se shání jen k největším platbám do zámku a k tomu, co je utratilo. Drobnými platbami tak zámek zakrýt nejde. */
const MOST_COINS = 5;
/** Tak hluboko se bloky už nemění a odpověď si jde nechat. */
const SETTLED = 10;

export const headerOf = (block: Block): string => {
  const header = new Uint8Array(80);
  const view = new DataView(header.buffer);
  view.setUint32(0, block.version >>> 0, true);
  header.set(hex.decode(block.previousblockhash).reverse(), 4);
  header.set(hex.decode(block.merkle_root).reverse(), 36);
  view.setUint32(68, block.timestamp, true);
  view.setUint32(72, block.bits, true);
  view.setUint32(76, block.nonce, true);
  return hex.encode(header);
};

export class Mempool implements Source {
  readonly #url: string;
  readonly #network: Network;
  readonly #fresh: number;
  readonly #ask: typeof fetch;
  readonly #kept = new Map<string, { until: number; value: Promise<unknown> }>();

  /** `fresh`: jak dlouho v sekundách platí odpovědi, které se mění s každým blokem. */
  constructor(url: string, network: Network, ask: typeof fetch = fetch, fresh = 8) {
    this.#fresh = fresh;
    this.#url = url.replace(/\/$/, '');
    this.#network = network;
    this.#ask = ask;
  }

  /** Stejný dotaz v krátké době jde ven jen jednou. Neúspěch se nepamatuje. */
  #keep<T>(name: string, seconds: number, work: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const old = this.#kept.get(name);
    if (old && old.until > now) return old.value as Promise<T>;
    if (this.#kept.size > 2_000) for (const [key, { until }] of this.#kept) if (until <= now || this.#kept.size > 2_000) this.#kept.delete(key);
    const value = work();
    this.#kept.set(name, { until: now + seconds * 1000, value });
    value.catch(() => this.#kept.delete(name));
    return value;
  }
  async #get(path: string): Promise<Response> {
    const answer = await this.#ask(`${this.#url}${path}`, { signal: AbortSignal.timeout(10_000) });
    if (!answer.ok) throw new Error(`mempool odpověděl ${answer.status} na ${path.split('/')[1]}`);
    return answer;
  }
  #json = async <T>(path: string): Promise<T> => (await this.#get(path)).json() as Promise<T>;

  #tip = (): Promise<number> => this.#keep('tip', this.#fresh, async () => {
    const tip = Number(await (await this.#get('/blocks/tip/height')).text());
    if (!Number.isSafeInteger(tip) || tip <= 0) throw new Error('mempool poslal nesmyslnou výšku');
    return tip;
  });

  async #txsOf(address: string): Promise<Tx[]> {
    const all = new Map<string, Tx>();
    for (let page = 0, last = ''; page < MOST_PAGES; page++) {
      const txs = await this.#json<Tx[]>(`/address/${address}/txs${last && `?after_txid=${last}`}`);
      const before = all.size;
      for (const tx of txs) all.set(tx.txid, tx);
      if (all.size === before) break;
      last = txs.at(-1)!.txid;
      if (txs.length < 10) break;
    }
    return [...all.values()];
  }

  /** Navazující hlavičky od dané výšky nahoru. Instance je vrací po stránkách shora dolů. */
  async #headers(from: number, to: number, tip: number): Promise<string> {
    const found = new Map<number, string>();
    for (let top = to; top >= from; ) {
      const page = await this.#keep(`blocks ${top}`, top <= tip - SETTLED ? 3_600 : this.#fresh, () => this.#json<Block[]>(`/blocks/${top}`));
      for (const block of page) found.set(block.height, headerOf(block));
      const lowest = Math.min(...page.map((block) => block.height));
      if (!(lowest <= top)) throw new Error('mempool neposlal hlavičky bloků');
      top = lowest - 1;
    }
    return Array.from({ length: to - from + 1 }, (_, i) => {
      const header = found.get(from + i);
      if (!header) throw new Error('mempool vynechal hlavičku bloku');
      return header;
    }).join('');
  }

  async #given({ txid, status }: Tx, tip: number): Promise<Given> {
    const raw = this.#keep(`raw ${txid}`, 3_600, async () => (await (await this.#get(`/tx/${txid}/hex`)).text()).trim());
    const height = status.confirmed ? status.block_height : undefined;
    // Blok novější než známá špička se započítá, až ji uvidíme.
    if (!height || height > tip) return { raw: await raw };
    const [proof, headers] = await Promise.all([
      this.#keep(`proof ${txid} ${status.block_hash}`, 3_600, () => this.#json<{ merkle: string[]; pos: number }>(`/tx/${txid}/merkle-proof`)),
      this.#headers(height, Math.min(tip, height + HEADERS - 1), tip),
    ]);
    return { raw: await raw, block: { height, branch: proof.merkle, position: proof.pos, headers } };
  }

  /** Obě strany se ptají na totéž, proto odpověď pár vteřin platí pro obě. */
  lock = (script: string): Promise<Answer> => this.#keep(`lock ${script}`, this.#fresh, async () => {
    const address = bech32m.encode(PREFIX[this.#network], [1, ...bech32m.toWords(hex.decode(script.slice(4)))]);
    const [tip, txs] = await Promise.all([this.#tip(), this.#txsOf(address)]);
    const paid = (tx: Tx) => Math.max(0, ...tx.vout.filter((out) => out.scriptpubkey === script).map((out) => out.value));
    const coins = txs.filter((tx) => paid(tx) > 0).sort((a, b) => paid(b) - paid(a)).slice(0, MOST_COINS);
    const names = new Set(coins.map((tx) => tx.txid));
    const spenders = txs.filter((tx) => !names.has(tx.txid) && tx.vin.some((input) => names.has(input.txid)));
    return { tip, txs: await Promise.all([...coins, ...spenders].map((tx) => this.#given(tx, tip))) };
  });

  rate = (): Promise<number> => this.#keep('rate', 60, async () => {
    // Přesné sazby umí jen novější mempool, ty druhé jsou zaokrouhlené nahoru na celé sat/vB.
    const { hourFee } = await this.#json<{ hourFee: number }>('/v1/fees/precise').catch(() => this.#json<{ hourFee: number }>('/v1/fees/recommended'));
    if (!(hourFee > 0)) throw new Error('mempool neposlal sazbu');
    return hourFee;
  });

  async send(raw: string): Promise<void> {
    const answer = await this.#ask(`${this.#url}/tx`, { method: 'POST', body: raw, signal: AbortSignal.timeout(15_000) });
    if (answer.ok) return;
    const said = await answer.text();
    if (isKnown(said)) return;
    if (answer.status !== 400) throw new Error(`mempool odpověděl ${answer.status} na odeslání`);
    throw new Refused(400, `síť transakci nepřijala: ${said.slice(0, 200)}`);
  }
}
