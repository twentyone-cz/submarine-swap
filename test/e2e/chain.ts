// Náhrady za electrs (protokol Electrum) a za mempool a veřejné průzkumníky (Esplora), obojí nad testovacím bitcoind.
import { createHash } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import type { Chain } from '../regtest/world.ts';

interface CoreTx { txid: string; hex: string; vin: { txid?: string; vout?: number; txinwitness?: string[] }[]; vout: { value: number; scriptPubKey: { hex: string } }[] }
interface Known { tx: CoreTx; height: number; scripts: Set<string> }
const twice = (b: Buffer) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();
const flip = (text: string) => Buffer.from(text, 'hex').reverse();

/** Které transakce se týkají kterého výstupního skriptu. */
export class Index {
  readonly chain: Chain;
  readonly #done = new Map<string, Known>();
  #next = 1;
  #reading: Promise<Known[]> | undefined;
  constructor(chain: Chain) {
    this.chain = chain;
  }
  async #read(): Promise<Known[]> {
    const { chain } = this;
    const fresh = new Map<string, Known>();
    const add = (to: Map<string, Known>, tx: CoreTx, height: number) => {
      const spent = tx.vin.map((i) => (fresh.get(i.txid ?? '') ?? this.#done.get(i.txid ?? ''))?.tx.vout[i.vout!]?.scriptPubKey.hex);
      to.set(tx.txid, { tx, height, scripts: new Set([...tx.vout.map((o) => o.scriptPubKey.hex), ...spent].filter((s) => s !== undefined)) });
    };
    const tip = await chain.rpc<number>('getblockcount');
    // Po dávkách: test s koncem lhůty vytěží přes dva tisíce bloků a po jednom by se četly dvacet sekund.
    while (this.#next <= tip) {
      const heights = Array.from({ length: Math.min(200, tip - this.#next + 1) }, (_, i) => [this.#next + i]);
      const hashes = await chain.many<string>('getblockhash', heights);
      const blocks = await chain.many<{ tx: CoreTx[] }>('getblock', hashes.map((hash) => [hash, 2]));
      for (const { tx: txs } of blocks) {
        for (const tx of txs) add(this.#done, tx, this.#next);
        this.#next++;
      }
    }
    for (const txid of await chain.rpc<string[]>('getrawmempool')) add(fresh, await chain.rpc<CoreTx>('getrawtransaction', txid, true), 0);
    return [...this.#done.values(), ...fresh.values()];
  }
  of = async (fits: (script: string) => boolean): Promise<Known[]> =>
    (await (this.#reading ??= this.#read().finally(() => (this.#reading = undefined)))).filter(({ scripts }) => [...scripts].some(fits));
}

async function merkleOf(chain: Chain, txid: string, height: number): Promise<{ merkle: string[]; pos: number; block_height: number }> {
  const { tx } = await chain.rpc<{ tx: string[] }>('getblock', await chain.rpc('getblockhash', height), 1);
  const pos = tx.indexOf(txid);
  const merkle: string[] = [];
  for (let row = tx.map(flip), at = pos; row.length > 1; at >>= 1) {
    if (row.length % 2) row.push(row.at(-1)!);
    merkle.push(Buffer.from(row[at ^ 1]!).reverse().toString('hex'));
    row = Array.from({ length: row.length / 2 }, (_, i) => twice(Buffer.concat([row[2 * i]!, row[2 * i + 1]!])));
  }
  return { merkle, pos, block_height: height };
}

export class Electrs {
  readonly #index: Index;
  readonly #server: Server;
  constructor(index: Index) {
    this.#index = index;
    this.#server = createServer((socket) => {
      let rest = '';
      socket.setEncoding('utf8').on('error', () => {}).on('data', (part: string) => {
        const lines = (rest += part).split('\n');
        rest = lines.pop()!;
        for (const line of lines) {
          const { id, method, params } = JSON.parse(line) as { id: number; method: string; params: unknown[] };
          void this.#answer(method, params).then((result) => ({ result }), (error: Error) => ({ error: { code: 1, message: error.message } })).then((said) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...said })}\n`));
        }
      });
    });
  }
  async start(): Promise<string> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    return `127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
  stop = () => void this.#server.close();

  async #answer(method: string, params: unknown[]): Promise<unknown> {
    const { chain } = this.#index;
    const header = async (height: number) => chain.rpc<string>('getblockheader', await chain.rpc('getblockhash', height), false);
    switch (method) {
      case 'server.version': return ['test', '1.4'];
      case 'blockchain.headers.subscribe': return { height: await chain.rpc('getblockcount') };
      case 'blockchain.estimatefee': return 0.00002;
      case 'blockchain.transaction.get': return chain.rpc('getrawtransaction', params[0]);
      case 'blockchain.transaction.broadcast': return chain.send(params[0] as string);
      case 'blockchain.block.headers': {
        const all = await Promise.all(Array.from({ length: params[1] as number }, (_, i) => header((params[0] as number) + i)));
        return { hex: all.join(''), count: all.length };
      }
      case 'blockchain.scripthash.get_history': {
        const name = (script: string) => createHash('sha256').update(Buffer.from(script, 'hex')).digest().reverse().toString('hex');
        return (await this.#index.of((script) => name(script) === params[0])).map(({ tx, height }) => ({ tx_hash: tx.txid, height }));
      }
      case 'blockchain.transaction.get_merkle': return merkleOf(chain, params[0] as string, params[1] as number);
      default: throw new Error(`neznámá metoda ${method}`);
    }
  }
}

/** Tolik z rozhraní mempool a Esplora, kolik používá náš server a v nouzi klient. */
export async function esplora(index: Index, target: string, body: string): Promise<{ status: number; text: string }> {
  const { chain } = index;
  const { pathname: path, searchParams } = new URL(target, 'http://x');
  const ok = (value: unknown) => ({ status: 200, text: typeof value === 'string' ? value : JSON.stringify(value) });
  if (path === '/blocks/tip/height') return ok(String(await chain.rpc('getblockcount')));
  if (path === '/fee-estimates') return ok({ 1: 3, 3: 2.5, 6: 1 });
  if (path === '/tx') return chain.send(body).then(ok, (error: Error) => ({ status: 400, text: error.message }));
  if (path === '/v1/fees/precise') return ok({ hourFee: 0.2 });
  const [, txid, what] = /^\/tx\/(\w+)\/(hex|merkle-proof)$/.exec(path) ?? [];
  if (txid && what === 'hex') return ok(await chain.rpc<string>('getrawtransaction', txid));
  if (txid) {
    const { blockhash } = await chain.rpc<{ blockhash: string }>('getrawtransaction', txid, true);
    return ok(await merkleOf(chain, txid, (await chain.rpc<{ height: number }>('getblockheader', blockhash)).height));
  }
  const top = /^\/blocks\/(\d+)$/.exec(path)?.[1];
  if (top) {
    const heights = Array.from({ length: 15 }, (_, i) => Number(top) - i).filter((height) => height > 0);
    return ok(await Promise.all(heights.map(async (height) => {
      const b = await chain.rpc<{ version: number; previousblockhash: string; merkleroot: string; time: number; bits: string; nonce: number }>('getblockheader', await chain.rpc('getblockhash', height));
      return { height, version: b.version, previousblockhash: b.previousblockhash, merkle_root: b.merkleroot, timestamp: b.time, bits: Number.parseInt(b.bits, 16), nonce: b.nonce };
    })));
  }
  const address = /^\/address\/(\w+)\/txs$/.exec(path)?.[1];
  if (!address) return { status: 404, text: '' };
  const { scriptPubKey } = await chain.rpc<{ scriptPubKey: string }>('validateaddress', address);
  const time = Math.floor(Date.now() / 1000);
  // Po stránkách od nejnovější, jako skutečná instance.
  const all = (await index.of((script) => script === scriptPubKey)).reverse();
  const from = all.findIndex(({ tx }) => tx.txid === searchParams.get('after_txid')) + 1;
  return ok(all.slice(from, from + 10).map(({ tx, height }) => ({
    txid: tx.txid, status: height ? { confirmed: true, block_height: height, block_time: time } : { confirmed: false },
    vin: tx.vin.map((i) => ({ txid: i.txid ?? '', vout: i.vout ?? 0, witness: i.txinwitness })),
    vout: tx.vout.map((o) => ({ scriptpubkey: o.scriptPubKey.hex, value: Math.round(o.value * 1e8) })),
  })));
}
