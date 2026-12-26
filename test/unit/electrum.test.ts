// Spojení s electrs: výpadek ani zaseknutí nesmí službu odříznout natrvalo.
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Electrum } from '../../src/server/electrum.ts';

let server: Server, sockets: Socket[], silent: boolean, electrum: Electrum;
beforeEach(async () => {
  sockets = [];
  silent = false;
  server = createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {}).on('data', (data) => {
      if (silent) return;
      for (const line of data.toString().trim().split('\n')) {
        const { id, method } = JSON.parse(line) as { id: number; method: string };
        const said = method === 'blockchain.estimatefee' ? { result: 0.00002 } : method === 'blockchain.transaction.broadcast' ? { error: { message: 'sendrawtransaction RPC error: min relay fee not met' } } : { result: ['test', '1.4'] };
        const text = `${JSON.stringify({ jsonrpc: '2.0', id, ...said })}\n`;
        socket.write(text.slice(0, 9)); // odpověď může přijít po kouskách
        socket.write(text.slice(9));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  electrum = new Electrum(`127.0.0.1:${(server.address() as AddressInfo).port}`, 200);
});
afterEach(async () => {
  await electrum.close();
  for (const socket of sockets) socket.destroy();
  await new Promise((done) => server.close(done));
});

test('sazba v sat/vB, všechny dotazy jedním spojením', async () => {
  expect(await Promise.all([electrum.rate(), electrum.rate(), electrum.rate()])).toEqual([2, 2, 2].map((n) => expect.closeTo(n, 6)));
  expect(sockets).toHaveLength(1);
});

test('po přerušení se spojí znovu', async () => {
  await electrum.rate();
  sockets[0]!.destroy();
  await new Promise((done) => setTimeout(done, 30));
  expect(await electrum.rate()).toBeCloseTo(2);
  expect(sockets).toHaveLength(2);
});

test('mlčící spojení zahodí a příště naváže nové', async () => {
  await electrum.rate();
  silent = true;
  await expect(Promise.all([electrum.rate(), electrum.rate()])).rejects.toThrow(/electrs/);
  silent = false;
  // hned, dokud staré spojení teprve doznívá
  expect(await Promise.all([electrum.rate(), electrum.rate()])).toHaveLength(2);
  expect(sockets).toHaveLength(2);
});

test('když nejde ani navázat, řekne to a příště to zkusí znovu', async () => {
  silent = true;
  await expect(electrum.rate()).rejects.toThrow(/electrs/);
  silent = false;
  expect(await electrum.rate()).toBeCloseTo(2);
});

test('odmítnutí od uzlu je srozumitelné a spojení nechá být', async () => {
  await expect(electrum.send('00')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('min relay fee') });
  await electrum.rate();
  expect(sockets).toHaveLength(1);
});
