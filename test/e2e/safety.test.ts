// Místa, kde by člověk mohl přijít o celou částku: ztracená záloha, zapomenutý výběr, doklad smazaný pod rukama, drahá síť.
import { expect, test } from 'vitest';
import { LOCK_BLOCKS } from '../../src/core/limits.ts';
import { accept, backUp, create, lock, noProblems, numberOf, offer, payFee, person, press, service, shot, step, url, useWorld, value, world } from './people.ts';

useWorld('electrs');

/** Výměna dotažená do chvíle, kdy má Bob platit. */
async function toPay(sats: string) {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'me', sats));
  const to = await payFee(bob);
  const locked = await lock(anna);
  await world.chain.mine(1);
  await step(bob, 'pay');
  return { anna, bob, to, locked };
}
const sentBy = (page: Awaited<ReturnType<typeof person>>) =>
  page.evaluate(() => (JSON.parse(localStorage.getItem(Object.keys(localStorage).find((name) => name.includes(':s:'))!)!) as { sent: { feeRate: number } }).sent.feeRate);

test('bez zálohy, která jde přečíst, se adresa zámku neukáže', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await accept(bob, await create(anna, 'onchain', 'me', '100000'));
  await payFee(bob);
  await step(anna, 'terms');
  await offer(anna);
  await step(anna, 'backup');
  await anna.getByText('Zálohu nikomu neposílej').waitFor();
  await shot(anna, '21-zaloha');
  const file = (text: string) => ({ name: 'zaloha.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  const check = async (text: string, says: string) => {
    await anna.setInputFiles('[name=backup]', file(text));
    await press(anna, 'Zkontrolovat a pokračovat');
    await anna.getByText(says).waitFor();
  };
  await check('', 'Soubor nejde přečíst');
  await check('{}', 'Tohle není záloha výměny');
  const good = JSON.parse((await backUp(anna)).toString()) as { secretKey: string };
  await step(anna, 'lock');
  await anna.reload();
  await step(anna, 'lock');
  // Kdo o soubor přijde, stáhne si ho znovu.
  await anna.locator('.again summary').click();
  const [again] = await Promise.all([anna.waitForEvent('download'), press(anna, 'Stáhnout zálohu')]);
  expect(again.suggestedFilename()).toMatch(/^swap21-.+\.json$/);

  // Bobova záloha Annin krok neodemkne, i když je ze stejné výměny.
  await anna.evaluate(() => {
    const name = Object.keys(localStorage).find((key) => key.includes(':s:'))!;
    localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name)!), backup: false }));
  });
  await anna.reload();
  await step(anna, 'backup');
  await check(JSON.stringify({ ...good, secretKey: '01'.repeat(32) }), 'Tohle je záloha jiné výměny');
  await Promise.all([anna, bob].map((page) => page.context().close()));
});

test('kdo se vrátí ze zálohy po zaplacení, nedostane fakturu znovu, ale výběr a lhůtu', async () => {
  const { anna, bob, to, locked } = await toPay('100000');
  const backup = await backUp(bob);
  await press(bob, 'Ukázat fakturu');
  const deadline = bob.locator('[data-name=deadline]');
  await expect.poll(() => deadline.innerText()).toMatch(/za asi 15\sdní/);
  expect(numberOf(/před blokem ([\d\s]+),/.exec(await deadline.innerText())![1]!)).toBe(locked.returnBlock);
  const { proof } = await world.bob.pay(await value(bob, 'invoice'));
  await bob.context().close();

  const elsewhere = await person('bob jinde');
  let hold = true;
  await elsewhere.route('**/api/chain/lock/**', async (route) => {
    while (hold) await new Promise((done) => setTimeout(done, 50));
    await route.continue();
  });
  await elsewhere.goto(url);
  await elsewhere.setInputFiles('[name=file]', { name: 'zaloha.json', mimeType: 'application/json', buffer: backup });
  await press(elsewhere, 'Otevřít zálohu');
  await step(elsewhere, 'resolve');
  await elsewhere.fill('[name=proof]', proof);
  hold = false;
  await step(elsewhere, 'pay');
  expect(await elsewhere.inputValue('[name=proof]')).toBe(proof); // načtený řetězec rozepsaný doklad nesmaže
  await elsewhere.getByText('Je faktura už zaplacená?').waitFor();
  expect(await elsewhere.locator('[data-name=invoice]').count()).toBe(0);
  await shot(elsewhere, '22-obnova-po-zaplaceni');
  await press(elsewhere, 'Vybrat BTC');
  await step(elsewhere, 'claiming');
  await world.chain.mine(1);
  await step(elsewhere, 'done');
  expect(await world.chain.received(to)).toBeGreaterThan(99_000n);
  await anna.context().close();
});

test('kdo ještě neplatil, dostane se k faktuře i po znovunačtení', async () => {
  const { anna, bob } = await toPay('100000');
  await backUp(bob);
  await press(bob, 'Ukázat fakturu');
  const invoice = await value(bob, 'invoice');
  await bob.reload();
  await bob.getByText('Je faktura už zaplacená?').waitFor();
  await bob.getByText('Ještě není zaplacená').click();
  await press(bob, 'Ukázat fakturu');
  expect(await value(bob, 'invoice')).toBe(invoice);
  await Promise.all([anna, bob].map((page) => page.context().close()));
});

test('drahá síť: strop poplatku se přizná a poslední den před koncem zámku se zvedne', async () => {
  const { anna, bob } = await toPay('10000');
  await bob.route('**/api/chain/rate', (route) => route.fulfill({ json: { rate: 200 } }));
  await backUp(bob);
  await press(bob, 'Ukázat fakturu');
  const { proof } = await world.bob.pay(await value(bob, 'invoice'));
  await bob.fill('[name=proof]', proof);
  await press(bob, 'Vybrat BTC');
  await step(bob, 'claiming');
  expect(await sentBy(bob)).toBe(31.25);
  const faster = async () => {
    if (!(await bob.locator('.card details[open]').count())) await bob.getByText('Trvá to dlouho').click();
    await press(bob, 'Zrychlit');
  };
  await faster();
  await bob.getByText('Víc teď dát nejde').waitFor();
  expect(await sentBy(bob)).toBe(31.25);

  // Výběr zůstává nepotvrzený skoro do konce zámku: bloky se těží prázdné.
  const miner = await world.chain.address();
  await world.chain.many('generateblock', Array.from({ length: LOCK_BLOCKS - 100 }, () => [miner, []]));
  await expect.poll(() => bob.locator('[data-name=deadline]').innerText(), { timeout: 20_000 }).toMatch(/za asi 1\d\shodin/);
  await shot(bob, '23-konci-lhuta');
  await faster();
  await expect.poll(() => sentBy(bob), { timeout: 15_000 }).toBe(56.25);
  await world.chain.mine(1);
  await step(bob, 'done');
  expect(service.called).not.toContain('anna');
  await anna.context().close();
});

noProblems();
