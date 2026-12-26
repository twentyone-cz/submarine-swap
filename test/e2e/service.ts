// Celá služba pro testy: náš server s klientem z .cache/dist-regtest, náhrada mempoolu nebo electrs a dva „veřejné průzkumníky“.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import config from '../../src/config/regtest.ts';
import { appOf } from '../../src/server/app.ts';
import { Electrum } from '../../src/server/electrum.ts';
import { Locks } from '../../src/server/locks.ts';
import { Notifier } from '../../src/server/notify.ts';
import { Mempool } from '../../src/server/mempool.ts';
import type { FeeSource } from '../../src/server/fees.ts';
import { Store } from '../../src/server/store.ts';
import type { Chain } from '../regtest/world.ts';
import { Electrs, esplora, Index } from './chain.ts';

export class Service {
  #server: Server | undefined;
  #electrum: Electrum | undefined;
  #notifier: Notifier | undefined;
  #rounds: NodeJS.Timeout | undefined;
  /** Komu odešlo upozornění. */
  readonly called: string[] = [];
  readonly store = new Store(':memory:', () => Math.floor(Date.now() / 1000));
  readonly #fees: FeeSource;
  readonly #index: Index;
  readonly #electrs: Electrs;
  /** false = naše služba neodpovídá vůbec, veřejné průzkumníky ano. */
  up = true;

  readonly #source: 'mempool' | 'electrs';

  constructor(chain: Chain, fees: FeeSource, source: 'mempool' | 'electrs') {
    this.#fees = fees;
    this.#source = source;
    this.#index = new Index(chain);
    this.#electrs = new Electrs(this.#index);
  }
  async start(): Promise<string> {
    let app: ReturnType<typeof appOf>;
    this.#server = createServer((request, response) => {
      const match = /^\/x[12](\/.*)$/.exec(request.url ?? '');
      if (!match) return this.up || !request.url!.startsWith('/api') ? app(request, response) : void request.socket.destroy();
      let body = '';
      request.on('data', (part) => (body += part)).on('end', () => void esplora(this.#index, match[1]!, body).then(({ status, text }) => response.writeHead(status).end(text), () => response.writeHead(500).end()));
    });
    await new Promise<void>((done) => this.#server!.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    this.#electrum = new Electrum(await this.#electrs.start());
    const chain = this.#source === 'electrs' ? this.#electrum : new Mempool(`${url}/x1`, config.network, fetch, 1);
    const notifier = (this.#notifier = new Notifier(this.store, { key: 'klic', send: async (address) => (this.called.push(address.split('/').at(-1)!), 'sent') }));
    const locks = new Locks(this.store, chain, notifier);
    this.#rounds = setInterval(() => void locks.checkAll(), 1_000);
    app = appOf({ config, store: this.store, fees: this.#fees, chain, locks, notifier, dist: join(import.meta.dirname, '../../.cache/dist-regtest'), now: () => Math.floor(Date.now() / 1000), behindProxy: false });
    return url;
  }
  async stop(): Promise<void> {
    clearInterval(this.#rounds);
    this.#notifier?.stop();
    this.#server?.closeAllConnections();
    await new Promise((done) => (this.#server ? this.#server.close(done) : done(undefined)));
    await this.#electrum?.close();
    this.#electrs.stop();
    this.store.close();
  }
}
