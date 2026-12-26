// Spojení s naším electrs (protokol Electrum, řádky JSON přes TCP). Klient se nemůže ptát na cokoli, jen na zámek,
// sazbu a odeslání transakce.
import { createHash } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { isKnown } from '../core/chain.ts';
import { type Answer, type Given, HEADERS } from '../core/proven.ts';
import { Refused } from './store.ts';

interface Waiting { done: (value: unknown) => void; fail: (error: Error) => void; timer: NodeJS.Timeout }
class NodeSaid extends Error {}
const LONGEST_LINE = 8_000_000;
const MOST_TXS = 50;

export class Electrum {
  readonly #host: string;
  readonly #port: number;
  readonly #patience: number;
  #socket: Promise<Socket> | undefined;
  #waiting = new Map<number, Waiting>();
  #next = 1;

  /** `patience`: kolik ms čekat na odpověď, než se spojení zahodí a příště naváže znovu. */
  constructor(address: string, patience = 10_000) {
    const [host = '', port = ''] = address.split(':');
    if (!host || !/^\d+$/.test(port)) throw new Error('CHAIN musí být adresa instance mempool (https://…/api) nebo electrs (adresa:port)');
    this.#host = host;
    this.#port = Number(port);
    this.#patience = patience;
  }

  #open(): Promise<Socket> {
    return (this.#socket ??= new Promise<Socket>((done, fail) => {
      const socket = connect({ host: this.#host, port: this.#port, timeout: Math.min(5_000, this.#patience) });
      let ended = false;
      const end = (error?: Error) => {
        if (ended) return; // po chybě přijde ještě zavření, to už může běžet nové spojení
        ended = true;
        const reason = error ?? new Error('electrs ukončil spojení');
        this.#socket = undefined;
        socket.destroy();
        for (const { fail: stop, timer } of this.#waiting.values()) {
          clearTimeout(timer);
          stop(reason);
        }
        this.#waiting.clear();
        fail(reason);
      };
      let rest = '';
      socket.setEncoding('utf8').setNoDelay(true).setKeepAlive(true, 30_000);
      socket.once('timeout', () => end(new Error('electrs neodpovídá'))).once('error', end).once('close', () => end());
      socket.once('connect', () => {
        socket.setTimeout(0);
        done(socket);
      });
      socket.on('data', (part: string) => {
        rest += part;
        if (rest.length > LONGEST_LINE) return end(new Error('electrs poslal příliš dlouhou odpověď'));
        const lines = rest.split('\n');
        rest = lines.pop()!;
        for (const line of lines) this.#take(line);
      });
    }).then(async (socket) => {
      await this.#ask(socket, 'server.version', ['swap21', '1.4']);
      return socket;
    }));
  }
  #take(line: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string } | string };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    const waiting = this.#waiting.get(message.id ?? -1);
    if (!waiting) return; // oznámení o novém bloku, nepotřebujeme ho
    this.#waiting.delete(message.id!);
    clearTimeout(waiting.timer);
    if (message.error) waiting.fail(new NodeSaid(typeof message.error === 'string' ? message.error : (message.error.message ?? 'chyba electrs')));
    else waiting.done(message.result);
  }
  #ask<T>(socket: Socket, method: string, params: unknown[]): Promise<T> {
    return new Promise<T>((done, fail) => {
      const id = this.#next++;
      // Mlčící spojení je nejspíš mrtvé. Jeho konec odmítne i všechny ostatní čekající.
      const timer = setTimeout(() => socket.destroy(new Error(`electrs neodpověděl na ${method}`)), this.#patience);
      this.#waiting.set(id, { done: done as Waiting['done'], fail, timer });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  async call<T>(method: string, ...params: unknown[]): Promise<T> {
    return this.#ask<T>(await this.#open(), method, params);
  }
  close = async (): Promise<void> => void (await this.#socket?.catch(() => undefined))?.destroy();

  /** Vše o jednom výstupním skriptu i s důkazy, aby si to klient mohl ověřit. */
  async lock(script: string): Promise<Answer> {
    const name = createHash('sha256').update(Buffer.from(script, 'hex')).digest().reverse().toString('hex');
    const [{ height: tip }, history] = await Promise.all([
      this.call<{ height: number }>('blockchain.headers.subscribe'),
      this.call<{ tx_hash: string; height: number }[]>('blockchain.scripthash.get_history', name),
    ]);
    const some = history.length > MOST_TXS ? [...history.slice(0, MOST_TXS / 2), ...history.slice(-MOST_TXS / 2)] : history;
    const txs = await Promise.all(some.map(async ({ tx_hash: txid, height }): Promise<Given> => {
      if (height <= 0) return { raw: await this.call<string>('blockchain.transaction.get', txid) };
      const [raw, proof, headers] = await Promise.all([
        this.call<string>('blockchain.transaction.get', txid),
        this.call<{ merkle: string[]; pos: number }>('blockchain.transaction.get_merkle', txid, height),
        this.call<{ hex: string }>('blockchain.block.headers', height, Math.min(HEADERS, tip - height + 1)),
      ]);
      return { raw, block: { height, branch: proof.merkle, position: proof.pos, headers: headers.hex } };
    }));
    return { tip, txs };
  }
  /** sat/vB. Uzel bez dost dat vrací -1, klient si pak vezme spodní mez. */
  rate = async (): Promise<number> => Math.max(0, (await this.call<number>('blockchain.estimatefee', 6)) * 1e5);
  async send(raw: string): Promise<void> {
    await this.call('blockchain.transaction.broadcast', raw).catch((error: Error) => {
      if (error instanceof NodeSaid && isKnown(error.message)) return;
      throw error instanceof NodeSaid ? new Refused(400, `síť transakci nepřijala: ${error.message.slice(0, 200)}`) : error;
    });
  }
}
