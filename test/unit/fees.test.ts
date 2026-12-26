import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type FeeSource, lnbits } from '../../src/server/fees.ts';

/** Napodobené LNbits: hlásí, jak dlouho běží, a bez uzlu odmítá faktury stejně jako skutečné. */
let node: { connected: boolean; started: number; amounts: number[]; asked: number };
let clock: number, server: Server, fees: FeeSource, lines: string[];
const START = 1_798_314_000;
beforeEach(async () => {
  node = { connected: true, started: START, amounts: [], asked: 0 };
  clock = START + 60;
  lines = [];
  server = createServer((request, response) => {
    const say = (status: number, body: object) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (request.url === '/api/v1/health') return void say(200, { server_time: clock, up_time: new Date(((clock - node.started) % 86_400) * 1000).toISOString().slice(11, 19) });
    let body = '';
    request.on('data', (part) => (body += part)).on('end', () => {
      node.asked++;
      if (request.headers['x-api-key'] !== 'klic') return say(401, {});
      if (!node.connected) return say(520, { detail: 'VoidWallet cannot create invoices.', status: 'pending' });
      node.amounts.push(JSON.parse(body).amount);
      say(201, { bolt11: 'lnbcrt1' });
    });
  }).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  fees = lnbits(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'klic', { now: () => clock * 1000, log: (line) => lines.push(line) });
});
afterEach(() => new Promise((done) => (server.listening ? (server.closeAllConnections(), server.close(done)) : done(undefined))));

test('dokud LNbits běží v kuse, stačí jediná zkušební faktura', async () => {
  for (const later of [0, 31, 3_600, 86_400, 3 * 86_400 + 5]) {
    clock = START + 60 + later;
    expect(await fees.ready()).toBe(true);
  }
  await Promise.all([fees.ready(), fees.ready()]);
  expect(node.amounts).toEqual([1]);
});

test('restart bez uzlu výměny zavře, restart s uzlem je zase otevře', async () => {
  expect(await fees.ready()).toBe(true);
  clock += 5_000;
  Object.assign(node, { started: clock - 20, connected: false });
  for (let i = 0; i < 3; i++, clock += 31) expect(await fees.ready()).toBe(false);
  expect(lines).toEqual(['poplatky nejdou: LNbits odpovědělo 520: VoidWallet cannot create invoices.']);
  Object.assign(node, { started: clock - 5, connected: true });
  expect(await fees.ready()).toBe(true);
  expect(node.amounts).toEqual([1, 1]);
});

test('odmítnutá faktura na poplatek se pozná hned, ne až po příští kontrole', async () => {
  expect(await fees.ready()).toBe(true);
  node.connected = false;
  await expect(fees.invoice(21)).rejects.toThrow('LNbits odpovědělo 520');
  expect(await fees.ready()).toBe(false);
  const { asked } = node;
  await fees.ready();
  expect(node.asked).toBe(asked); // během půl minuty se znovu neptá
});

test('když LNbits neběží vůbec, je zavřeno', async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  expect(await fees.ready()).toBe(false);
});
