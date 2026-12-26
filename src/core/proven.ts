// Řetězec přes náš server. Ten i jeho zdroj můžou data zdržet nebo zatajit, ale ne si je vymyslet.
import { hex } from '@scure/base';
import { type Chain, howOf, saneRate, type Seen } from './chain.ts';
import type { Contract } from './contract.ts';
import { isInBlock, type Parsed, readHeaders, readTx, targetOf } from './proof.ts';

/** Jedna transakce, která se týká zámku. Bez `block` je zatím jen v mempoolu. */
export interface Given {
  raw: string;
  block?: { height: number; branch: string[]; position: number; headers: string };
}
export interface Answer {
  tip: number;
  txs: Given[];
}
/** Kolik hlaviček od zámku dál server posílá. Víc potvrzení, než kolik pokrývají, se už jen odhaduje z výšky. */
export const HEADERS = 40;

export interface Source {
  lock(script: string): Promise<Answer>;
  rate(): Promise<number>;
  send(raw: string): Promise<void>;
}

export class ProvenChain implements Chain {
  tip: number | null = null;
  readonly #source: Source;
  readonly #easiest: bigint;
  /** `easiest`: nejsnazší přijatelná obtížnost, zapsaná jako v hlavičce bloku. */
  constructor(source: Source, easiest: number) {
    this.#source = source;
    this.#easiest = targetOf(easiest);
  }

  #check({ raw, block }: Given, tip: number): { tx: Parsed; confirmations: number; since: number | null } | undefined {
    let tx: Parsed;
    try {
      tx = readTx(raw);
    } catch {
      return undefined; // na adresu může poslat cokoli kdokoli, nečitelná transakce nesmí zakrýt ostatní
    }
    if (!block) return { tx, confirmations: 0, since: null };
    const { root, time, count } = readHeaders(block.headers, this.#easiest);
    if (!isInBlock(tx.txid, block.branch, block.position, root)) throw new Error('server poslal neplatný důkaz o platbě');
    // Do rozhodování o placení vstupují jen doložená potvrzení; čas bloku pak hlídá, že jich server neudal míň.
    return { tx, confirmations: count < HEADERS ? count : Math.max(count, tip - block.height + 1), since: time };
  }

  async look(contract: Contract): Promise<Seen[]> {
    const output = hex.encode(contract.output);
    const { tip, txs } = await this.#source.lock(output);
    this.tip = tip;
    const checked = txs.map((tx) => this.#check(tx, tip)).filter((one) => one !== undefined);
    return checked
      .flatMap(({ tx, confirmations, since }) => tx.outputs.flatMap(({ script, sats }, vout): Seen[] => {
        if (hex.encode(script) !== output) return [];
        const spends = checked.flatMap(({ tx: spender, confirmations: depth }) => {
          const input = spender.inputs.find((i) => i.txid === tx.txid && i.vout === vout);
          const how = input && howOf(contract, input.witness);
          return how ? [{ how, txid: spender.txid, confirmations: depth }] : [];
        });
        const spent = spends.sort((a, b) => b.confirmations - a.confirmations)[0] ?? null;
        return [{ coin: { txid: tx.txid, vout, sats }, lock: { output: contract.output, sats, confirmations, since }, spent }];
      }))
      .sort((a, b) => Number(b.coin.sats - a.coin.sats));
  }
  feeRate = async (): Promise<number> => saneRate(await this.#source.rate());
  send = (raw: string): Promise<void> => this.#source.send(raw);
}
