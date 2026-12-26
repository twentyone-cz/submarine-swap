// Když se něco pokazí: protistrana zmizí, server lže nebo nejde, okno je otevřené dvakrát.
import { expect, test } from 'vitest';
import { LOCK_BLOCKS } from '../../src/core/limits.ts';
import { until } from '../regtest/world.ts';
import { noProblems, accept, cheat, create, lock, payFee, person, press, service, sessionOf, shot, step, url, world, useWorld } from './people.ts';

useWorld('electrs');

test('protistrana i server zmizí: Anna si BTC vezme ze zálohy v jiném prohlížeči', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'me', '100000'));
  await payFee(bob);
  const { address, backup } = await lock(anna);
  await world.chain.mine(1);
  await step(anna, 'await-payment');
  await Promise.all([anna.context().close(), bob.context().close()]);

  service.up = false;
  try {
    const elsewhere = await person('anna jinde');
    await elsewhere.goto(url);
    await elsewhere.setInputFiles('[name=file]', { name: 'zaloha.json', mimeType: 'application/json', buffer: backup });
    await press(elsewhere, 'Otevřít zálohu');
    await elsewhere.getByText('Server se neozývá').waitFor();
    await press(elsewhere, 'Použít veřejné průzkumníky');
    await shot(elsewhere, '08-bez-serveru');
    await world.chain.mine(LOCK_BLOCKS - 1);
    await step(elsewhere, 'refund');
    await press(elsewhere, 'Vrátit BTC na moji adresu');
    await until('vrácení je v síti', async () => (await world.chain.rpc<string[]>('getrawmempool')).length > 0);
    await world.chain.mine(1);
    await step(elsewhere, 'returned');
    expect(await world.chain.received(address)).toBeGreaterThan(99_000n);
  } finally {
    service.up = true;
  }
});

test('domluvené zrušení po zamčení: BTC se vrátí hned, bez čekání na konec zámku', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'both', '10000'));
  await payFee(bob);
  const { id, token } = await sessionOf(anna);
  const claimLocked = async () => ((await (await fetch(`${url}/api/swaps/${id}/locked`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}` } })).json()) as { done: boolean }).done;
  const { address } = await lock(anna);
  await Promise.all([step(anna, 'await-confirmation'), step(bob, 'await-confirmation')]);
  expect(await claimLocked()).toBe(false); // server se podíval sám: zámek ještě potvrzený není
  expect(service.store.row(id).locked).toBe(0);
  await anna.locator('.card summary').click();
  await anna.getByText('potřebuješ souhlas protistrany').waitFor();
  await shot(anna, '09-zrusit-anna');
  await bob.locator('.card summary').click();
  await shot(bob, '10-zrusit-bob');
  await press(bob, 'Zrušit výměnu a vrátit BTC');
  await step(bob, 'release');
  await bob.getByText('Až se platba do zámku potvrdí').waitFor();
  await world.chain.mine(1);
  await expect.poll(() => [service.store.row(id).locked, service.store.lock(id)], { timeout: 15_000 }).toEqual([1, undefined]); // ověřeno a adresa zapomenutá
  await step(anna, 'returning');
  await world.chain.mine(1);
  await Promise.all([step(anna, 'returned'), step(bob, 'returned')]);
  expect(await world.chain.received(address)).toBeGreaterThan(9_600n); // 157 vB po 2 sat/vB
});

test('server si řekne o vyšší poplatek: klient fakturu neukáže', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'both'));
  await step(bob, 'fee');
  cheat.extra = 1;
  await press(bob, 'Ukázat fakturu na poplatek');
  await bob.getByText('Poplatek nesouhlasí s vyhlášenou sazbou').waitFor();
  expect(await bob.locator('[data-name="fee-invoice"]').count()).toBe(0);
  cheat.extra = 0;
});

test('druhé okno se stejnou výměnou nic nedělá', async () => {
  const anna = await person('anna');
  await create(anna, 'onchain', 'both');
  const second = await anna.context().newPage();
  await second.goto(anna.url());
  await second.getByText('otevřená v jiném okně').waitFor();
});

test('zrušená výměna vrátí poplatek jako kredit a ten zaplatí další', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'both'));
  await payFee(bob);
  await step(anna, 'terms');
  await step(bob, 'await-terms');
  await bob.locator('summary').click();
  await press(bob, 'Zrušit výměnu');
  await step(bob, 'closed');
  await bob.getByText('zůstal jako kredit').waitFor();
  await step(anna, 'closed');
  await accept(bob, await create(anna, 'onchain', 'both', '500000'));
  await press(bob, 'Použít kredit');
  await bob.locator('[name=address]').waitFor();
});

noProblems();
