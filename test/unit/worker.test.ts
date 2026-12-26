import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';

/** Pustí sw.js s napodobeným prohlížečem a vrátí, co v něm udělal. */
function worker(windows: string[]) {
  const did: unknown[] = [];
  const on: Record<string, (event: object) => void> = {};
  const clients = {
    claim: async () => {}, openWindow: async (url: string) => did.push(['open', url]),
    matchAll: async () => windows.map((url) => ({ url, focus: async () => did.push(['focus', url]) })),
  };
  const self = { skipWaiting: () => {}, clients, registration: { showNotification: async (title: string, { body }: { body: string }) => did.push([title, body]) } };
  runInNewContext(readFileSync(join(import.meta.dirname, '../../src/web/public/sw.js'), 'utf8'), { self, addEventListener: (name: string, run: (event: object) => void) => (on[name] = run) });
  const fire = async (name: string) => {
    let work: Promise<unknown> = Promise.resolve();
    on[name]!({ waitUntil: (promise: Promise<unknown>) => (work = promise), notification: { close: () => did.push('close') } });
    await work;
    return did.splice(0);
  };
  return { on, fire };
}

test('na zprávu ukáže oznámení a po klepnutí vrátí k výměně', async () => {
  const { on, fire } = worker(['https://swap/', 'https://swap/#KOD']);
  expect(await fire('push')).toEqual([['Submarine Swap 21', 'Výměna čeká na tebe. Otevři ji a uvidíš, co je na řadě.']]);
  expect(await fire('notificationclick')).toEqual(['close', ['focus', 'https://swap/#KOD']]);
  expect(await worker([]).fire('notificationclick')).toEqual(['close', ['open', './']]);
  expect(on.fetch).toBeUndefined(); // do načítání stránky nesmí zasahovat
});
