// Nouzové čtení řetězce z veřejných průzkumníků (rozhraní Esplora), když náš server neodpovídá. Zapíná ho uživatel.
// Platí jen to, na čem se shodnou aspoň dva: jeden lživý nebo zpožděný průzkumník nikoho nepřesvědčí, že je zamčeno.
import { hex } from '@scure/base';
import { type Chain, type How, howOf, isKnown, saneRate, type Seen } from './chain.ts';
import type { Contract } from './contract.ts';
import type { Coin } from './spend.ts';

interface Status { confirmed: boolean; block_height?: number; block_time?: number }
interface Tx {
  txid: string;
  status: Status;
  vin: { txid: string; vout: number; witness?: string[] }[];
  vout: { scriptpubkey: string; value: number }[];
}
interface Found { coin: Coin; depths: number[]; times: number[]; spends: Map<string, { how: How; txid: string; depths: number[] }> }
type Ask = (url: string, init?: RequestInit) => Promise<Response>;

const NEED = 2;
/** Nejvyšší hodnota, kterou potvrzují aspoň NEED zdroje; undefined, když jich tolik není. */
const agreed = (values: number[]): number | undefined => values.toSorted((a, b) => b - a)[NEED - 1];

export class Explorers implements Chain {
  tip: number | null = null;
  readonly urls: readonly string[];
  readonly #ask: Ask;
  readonly #timeout: number;
  constructor(urls: readonly string[], ask: Ask = (url, init) => fetch(url, init), timeout = 12_000) {
    this.urls = urls;
    this.#ask = ask;
    this.#timeout = timeout;
  }

  async #get(url: string): Promise<Response> {
    const answer = await this.#ask(url, { signal: AbortSignal.timeout(this.#timeout) });
    if (!answer.ok) throw new Error(`průzkumník odpověděl ${answer.status}`);
    return answer;
  }

  /** Všechny platby do zámku, na kterých se zdroje shodnou, od největší. */
  async look(contract: Contract): Promise<Seen[]> {
    const output = hex.encode(contract.output);
    const answers = await Promise.allSettled(
      this.urls.map(async (url) => {
        const [height, txs] = await Promise.all([
          this.#get(`${url}/blocks/tip/height`).then(async (r) => Number(await r.text())),
          this.#get(`${url}/address/${contract.address}/txs`).then((r) => r.json() as Promise<Tx[]>),
        ]);
        if (!Number.isSafeInteger(height) || !Array.isArray(txs)) throw new Error('průzkumník odpověděl nesmyslně');
        const deep = ({ confirmed, block_height }: Status) => (confirmed && block_height ? Math.max(0, height - block_height + 1) : 0);
        return { txs, deep, height };
      }),
    );
    const good = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []));
    if (good.length < NEED) throw new Error('nepodařilo se přečíst řetězec aspoň ze dvou zdrojů');

    this.tip = Math.min(...good.map(({ height }) => height));

    const coins = new Map<string, Found>();
    for (const { txs, deep } of good) {
      for (const tx of txs) {
        tx.vout.forEach((out, vout) => {
          if (out.scriptpubkey !== output || !Number.isSafeInteger(out.value)) return;
          const name = `${tx.txid}:${vout}:${out.value}`;
          const entry: Found = coins.get(name) ?? { coin: { txid: tx.txid, vout, sats: BigInt(out.value) }, depths: [], times: [], spends: new Map() };
          coins.set(name, entry);
          entry.depths.push(deep(tx.status));
          if (tx.status.confirmed && tx.status.block_time) entry.times.push(tx.status.block_time);
          for (const spender of txs) {
            const input = spender.vin.find((i) => i.txid === tx.txid && i.vout === vout);
            const how = input && howOf(contract, (input.witness ?? []).map((item) => hex.decode(item)));
            if (!how) continue;
            const spend = entry.spends.get(spender.txid) ?? { how, txid: spender.txid, depths: [] };
            entry.spends.set(spender.txid, spend);
            spend.depths.push(deep(spender.status));
          }
        });
      }
    }
    return [...coins.values()]
      .flatMap(({ coin, depths, times, spends }) => {
        const confirmations = agreed(depths);
        if (confirmations === undefined) return [];
        const spent = [...spends.values()].flatMap(({ how, txid, depths: d }) => {
          const deepness = agreed(d);
          return deepness === undefined ? [] : [{ how, txid, confirmations: deepness }];
        });
        return [{ coin, lock: { output: contract.output, sats: coin.sats, confirmations, since: confirmations ? Math.min(...times) : null }, spent: spent[0] ?? null }];
      })
      .sort((a, b) => Number(b.coin.sats - a.coin.sats));
  }

  /** Sazba na potvrzení zhruba do hodiny: prostřední z odpovědí, aby ji jeden zdroj nerozhodil. */
  async feeRate(): Promise<number> {
    const answers = await Promise.allSettled(this.urls.map(async (url) => ((await (await this.#get(`${url}/fee-estimates`)).json()) as Record<string, number>)['6']));
    const rates = answers.flatMap((a) => (a.status === 'fulfilled' && typeof a.value === 'number' && a.value > 0 ? [a.value] : [])).sort((a, b) => a - b);
    return saneRate(rates[Math.floor((rates.length - 1) / 2)] ?? 0);
  }

  /** Pošle transakci přes všechny zdroje; stačí, když ji vezme jeden. */
  async send(raw: string): Promise<void> {
    const answers = await Promise.allSettled(
      this.urls.map(async (url) => {
        const answer = await this.#ask(`${url}/tx`, { method: 'POST', body: raw, signal: AbortSignal.timeout(this.#timeout) });
        const said = await answer.text();
        if (!answer.ok && !isKnown(said)) throw new Error(said.slice(0, 200));
      }),
    );
    const failed = answers.flatMap((a) => (a.status === 'rejected' ? [String((a.reason as Error).message)] : []));
    if (failed.length === answers.length) throw new Error(`síť transakci nepřijala: ${failed[0]}`);
  }
}
