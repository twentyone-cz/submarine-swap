// Skutečný bitcoind a dva uzly LND na regtestu, jen pro testy. Každý svět má vlastní složku a porty.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { schnorr } from '@noble/curves/secp256k1.js';
import { hex } from '@scure/base';
import { type Contract, contractOf } from '../../src/core/contract.ts';
import type { SeenLock } from '../../src/core/checks.ts';
import type { Coin } from '../../src/core/spend.ts';

const run = promisify(execFile);
const BIN = resolve(import.meta.dirname, '../../.cache/regtest');
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function until<T>(what: string, ask: () => Promise<T | undefined | false>, ms = 40_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const answer = await ask();
      if (answer) return answer;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`nedočkal jsem se: ${what}${last ? ` (${String(last).slice(0, 400)})` : ''}`);
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

export const person = () => {
  const secretKey = schnorr.utils.randomSecretKey();
  return { secretKey, publicKey: hex.encode(schnorr.getPublicKey(secretKey)) };
};

export class Chain {
  readonly dir = mkdtempSync(join(tmpdir(), 'swap21-'));
  readonly children: ChildProcess[] = [];
  port = 0;
  #miner = '';

  static async start(): Promise<Chain> {
    if (!existsSync(join(BIN, 'btc/bin/bitcoind'))) throw new Error('chybí testovací uzly, spusť: pnpm regtest:fetch');
    const chain = new Chain();
    chain.port = await freePort();
    chain.child('btc/bin/bitcoind', ['-regtest', `-datadir=${chain.dir}`, `-rpcport=${chain.port}`, '-rpcuser=u', '-rpcpassword=p', '-listen=0', '-txindex=1', '-fallbackfee=0.00002', '-dbcache=16', '-printtoconsole=0']);
    await until('bitcoind', () => chain.rpc('getblockchaininfo'));
    await chain.rpc('createwallet', 'w');
    chain.#miner = await chain.rpc<string>('getnewaddress');
    await chain.mine(101);
    return chain;
  }
  child(file: string, args: string[]): void {
    this.children.push(spawn(join(BIN, file), args, { stdio: 'ignore' }));
  }
  #last: Promise<unknown> = Promise.resolve();
  /** Dotazy jdou po jednom: třicet naráz bitcoind vyřizuje čtyři sekundy, po sobě dvacet milisekund. */
  rpc<T = unknown>(method: string, ...params: unknown[]): Promise<T> {
    const answer = this.#last.then(() => this.#ask<T>(method, params));
    this.#last = answer.catch(() => {});
    return answer;
  }
  async #ask<T>(method: string, params: unknown[]): Promise<T> {
    const answer = await fetch(`http://127.0.0.1:${this.port}/`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa('u:p')}` },
      body: JSON.stringify({ method, params }),
    });
    const { result, error } = (await answer.json()) as { result: T; error: { message: string } | null };
    if (error) throw new Error(error.message);
    return result;
  }
  /** Hodně stejných dotazů jedním požadavkem. */
  async many<T>(method: string, params: unknown[][]): Promise<T[]> {
    const answer = await fetch(`http://127.0.0.1:${this.port}/`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa('u:p')}` },
      body: JSON.stringify(params.map((list, id) => ({ jsonrpc: '1.0', id, method, params: list }))),
    });
    const all = (await answer.json()) as { id: number; result: T; error: { message: string } | null }[];
    return all.sort((a, b) => a.id - b.id).map(({ result, error }) => {
      if (error) throw new Error(`${method}: ${error.message}`);
      return result;
    });
  }
  mine = (blocks: number) => this.rpc<string[]>('generatetoaddress', blocks, this.#miner);
  /** Blok, do kterého se žádná čekající platba nedostala. */
  mineEmpty = () => this.rpc('generateblock', this.#miner, []);
  address = () => this.rpc<string>('getnewaddress');
  send = (raw: string) => this.rpc<string>('sendrawtransaction', raw);

  /** Zamkne BTC obyčejnou platbou z peněženky, tak jak to udělá uživatel. */
  async lock(contract: Contract, sats: bigint): Promise<Coin> {
    const txid = await this.rpc<string>('sendtoaddress', contract.address, Number(sats) / 1e8);
    const tx = await this.rpc<{ vout: { n: number; scriptPubKey: { hex: string } }[] }>('getrawtransaction', txid, true);
    return { txid, vout: tx.vout.find((o) => o.scriptPubKey.hex === hex.encode(contract.output))!.n, sats };
  }
  /** Zámek přečtený z řetězce; null = už je utracený. */
  async see(coin: Coin): Promise<SeenLock | null> {
    const out = await this.rpc<{ value: number; confirmations: number; scriptPubKey: { hex: string } } | null>('gettxout', coin.txid, coin.vout);
    return out && { output: hex.decode(out.scriptPubKey.hex), sats: BigInt(Math.round(out.value * 1e8)), confirmations: out.confirmations, since: out.confirmations ? Math.floor(Date.now() / 1000) : null };
  }
  received = async (address: string) => BigInt(Math.round((await this.rpc<number>('getreceivedbyaddress', address, 1)) * 1e8));

  async stop(): Promise<void> {
    await Promise.all(
      this.children.map((child) => new Promise<void>((done) => {
        if (child.exitCode !== null) return done();
        const force = setTimeout(() => child.kill('SIGKILL'), 5_000);
        child.once('exit', () => (clearTimeout(force), done()));
        child.kill('SIGTERM');
      })),
    );
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export class Lightning {
  readonly chain: Chain;
  readonly name: string;
  readonly rpcPort: number;
  readonly peerPort: number;
  constructor(chain: Chain, name: string, rpcPort: number, peerPort: number) {
    this.chain = chain;
    this.name = name;
    this.rpcPort = rpcPort;
    this.peerPort = peerPort;
  }

  static async start(chain: Chain, name: string): Promise<Lightning> {
    const node = new Lightning(chain, name, await freePort(), await freePort());
    chain.child('lnd/lnd', [
      `--lnddir=${node.dir}`, '--bitcoin.regtest', '--bitcoin.node=bitcoind', '--bitcoin.defaultchanconfs=1',
      `--bitcoind.rpchost=127.0.0.1:${chain.port}`, '--bitcoind.rpcuser=u', '--bitcoind.rpcpass=p', '--bitcoind.rpcpolling',
      '--bitcoind.blockpollinginterval=100ms', '--bitcoind.txpollinginterval=100ms',
      `--rpclisten=127.0.0.1:${node.rpcPort}`, `--listen=127.0.0.1:${node.peerPort}`, '--norest', '--noseedbackup', '--no-macaroons', '--nobootstrap', '--accept-amp',
    ]);
    await until(`LND ${name}`, async () => (await node.cli<{ synced_to_chain: boolean }>('getinfo')).synced_to_chain, 60_000);
    return node;
  }
  get dir(): string {
    return join(this.chain.dir, this.name);
  }
  async cli<T = Record<string, unknown>>(...args: string[]): Promise<T> {
    const { stdout } = await run(join(BIN, 'lnd/lncli'), [`--rpcserver=127.0.0.1:${this.rpcPort}`, `--tlscertpath=${join(this.dir, 'tls.cert')}`, '--network=regtest', '--no-macaroons', ...args], { maxBuffer: 1 << 24 });
    return JSON.parse(stdout) as T;
  }
  synced = async () => {
    const height = await this.chain.rpc<number>('getblockcount');
    await until(`${this.name} dohnal řetězec`, async () => (await this.cli<{ block_height: number }>('getinfo')).block_height === height);
  };
  /** Zaplatí fakturu a vrátí to, co uvidí člověk v peněžence: stav a doklad o platbě. */
  async pay(invoice: string): Promise<{ status: string; proof: string; reason: string }> {
    type Answer = { status: string; payment_preimage: string; failure_reason: string };
    const answer = await this.cli<Answer>('payinvoice', '--force', '--json', '--timeout=15s', invoice).catch((error: { stdout?: string }) => {
      if (!error.stdout?.trim().startsWith('{')) throw error;
      return JSON.parse(error.stdout) as Answer;
    });
    return { status: answer.status, proof: answer.payment_preimage, reason: answer.failure_reason };
  }
}

/** Anna (on-chain → LN) a Bob (LN → on-chain) s kanálem, ve kterém má všechno Bob. */
export async function town() {
  const chain = await Chain.start();
  try {
    const [anna, bob] = await Promise.all([Lightning.start(chain, 'anna'), Lightning.start(chain, 'bob')]);
    const { address } = await bob.cli<{ address: string }>('newaddress', 'p2tr');
    await chain.rpc('sendtoaddress', address, 0.2);
    await chain.mine(1);
    const { identity_pubkey } = await anna.cli<{ identity_pubkey: string }>('getinfo');
    await until('Bob má na kanál', async () => Number((await bob.cli<{ confirmed_balance: string }>('walletbalance')).confirmed_balance) > 0);
    await bob.synced();
    await bob.cli('connect', `${identity_pubkey}@127.0.0.1:${anna.peerPort}`);
    await until('kanál se zakládá', () => bob.cli('openchannel', `--node_key=${identity_pubkey}`, '--local_amt=5000000'));
    await chain.mine(3);
    const open = async (node: Lightning) => (await node.cli<{ channels: { active: boolean }[] }>('listchannels')).channels.some((c) => c.active);
    await until('kanál běží', async () => (await open(anna)) && (await open(bob)));
    // LND hlásí kanál jako aktivní o chvíli dřív, než přes něj umí najít cestu.
    await until('Bob zná cestu k Anně', () => bob.cli('queryroutes', identity_pubkey, '1000000'));
    return { chain, anna, bob };
  } catch (error) {
    await chain.stop();
    throw error;
  }
}

export const contractFor = (hash: string, claimKey: string, refundKey: string) => contractOf({ network: 'regtest', hash, claimKey, refundKey });
