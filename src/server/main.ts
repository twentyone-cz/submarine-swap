import { createServer } from 'node:http';
import { join } from 'node:path';
import config from '../config/mainnet.ts';
import { appOf } from './app.ts';
import { Electrum } from './electrum.ts';
import { lnbits } from './fees.ts';
import { Mempool } from './mempool.ts';
import { Notifier } from './notify.ts';
import { newPushKey, webPush } from './push.ts';
import { Store } from './store.ts';

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`chybí nastavení ${name}, viz .env.example`);
  return value;
};
const now = () => Math.floor(Date.now() / 1000);
const store = new Store(need('DATABASE'), now);
store.clean();
setInterval(() => store.clean(), 3_600_000).unref();
const from = need('CHAIN');
const chain = /^https?:/.test(from) ? new Mempool(from, config.network) : new Electrum(from);
const key = process.env.LNBITS_INVOICE_KEY;
if (!key) console.error('chybí LNBITS_INVOICE_KEY: nové výměny nejde zakládat');
const notifier = new Notifier(store, chain, webPush(JSON.parse(store.setting('push', () => JSON.stringify(newPushKey()))), config.service));
setInterval(() => void notifier.checkLocks(), 30_000).unref();
const app = appOf({ config, store, chain, notifier, fees: key ? lnbits(need('LNBITS_URL'), key) : undefined, dist: join(import.meta.dirname, '../../dist'), now, behindProxy: process.env.BEHIND_PROXY === '1' });
const server = createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, app).listen(Number(process.env.PORT ?? 3021), process.env.HOST ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => (notifier.stop(), store.close(), process.exit(0))));
