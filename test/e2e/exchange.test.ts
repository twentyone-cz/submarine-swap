// Výměna tak, jak ji zažijí lidé: každý má svůj prohlížeč a svou peněženku, spojuje je jen odkaz.
import { expect, test } from 'vitest';
import { LOCK_BLOCKS } from '../../src/core/limits.ts';
import { noProblems, accept, awake, backUp, create, goAway, lock, numberOf, offer, payFee, person, press, service, shot, step, url, value, world, useWorld } from './people.ts';

useWorld('mempool');

test('zakládá Anna s on-chain, poplatek napůl: celá výměna až do konce', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  await anna.goto(url);
  await shot(anna, '01-uvod');
  expect(await awake(anna)).toBe(0);
  const link = await create(anna, 'onchain', 'both');
  await shot(anna, '02-odkaz');
  expect(await awake(anna)).toBe(1);
  await anna.getByText('Nech stránku otevřenou. Obrazovka nezhasne').waitFor();

  await bob.goto(link);
  await bob.getByRole('button', { name: 'Přijmout výměnu' }).waitFor();
  expect(await bob.locator('main').innerText()).toMatch(/Poplatek platíte oba, každý 0,105\s%\s\(ty 1\s050\ssats\)/);
  expect(await value(bob, 'out')).toBe('1\u00a0001\u00a0050\u00a0sats');
  expect(await value(bob, 'in')).toBe('1\u00a0000\u00a0000\u00a0sats');
  await shot(bob, '03-nabidka-mobil');
  await press(bob, 'Přijmout výměnu');

  // Kdo přijde s odkazem jako druhý, už nic nedostane.
  const late = await person('pozdní');
  await late.goto(link);
  await late.getByText('už je obsazená').waitFor();

  await step(bob, 'fee');
  await step(anna, 'await-fee');
  await anna.fill('[name=address]', 'rozepsané');
  await anna.focus('[name=address]');
  await press(bob, 'Ukázat fakturu na poplatek');
  await shot(bob, '04-poplatek-mobil');
  const { proof } = await world.bob.pay(await value(bob, 'fee-invoice'));
  await bob.fill('[name=proof]', 'ab'.repeat(32));
  await press(bob, 'Ověřit doklad');
  await bob.getByText('Tohle není doklad k téhle platbě').waitFor();
  await bob.fill('[name=proof]', proof);
  await press(bob, 'Ověřit doklad');
  const to = await world.chain.address();
  await bob.fill('[name=address]', to);
  await press(bob, 'Zapnout upozornění');
  await bob.getByText('Upozornění máš zapnutá').waitFor();
  expect(await bob.inputValue('[name=address]')).toBe(to); // zapnutí nesmí smazat, co je rozepsané
  await shot(bob, '16-upozorneni-mobil');
  await press(bob, 'Pokračovat');
  await step(bob, 'await-terms');
  await bob.reload();
  await bob.getByText('Upozornění máš zapnutá').waitFor();

  // Anna psala, zrovna když Bob zaplatil: rozepsané jí zůstalo a píše dál.
  await step(anna, 'terms');
  expect(await anna.inputValue('[name=address]')).toBe('rozepsané');
  expect(await anna.evaluate(() => document.activeElement?.getAttribute('name'))).toBe('address');
  const { amount, returnBlock } = await lock(anna);
  expect(returnBlock).toBe((await world.chain.rpc<number>('getblockcount')) + 1 + LOCK_BLOCKS);
  expect(amount).toBe(998_950n);
  await step(anna, 'await-confirmation');
  await step(bob, 'await-confirmation');
  const [lockTx] = await world.chain.rpc<string[]>('getrawmempool');
  const lockLink = (page: typeof anna) => page.getByText('Zobrazit zámek na mempool.space').getAttribute('href');
  for (const page of [anna, bob]) expect(await lockLink(page)).toBe(`https://mempool.space/tx/${lockTx}`);
  await shot(bob, '15-ceka-na-potvrzeni-mobil');
  await goAway(bob);
  await world.chain.mineEmpty(); // platba se do bloku nedostala, takže se blok vrácení o jeden posune
  await expect.poll(async () => numberOf(await value(anna, 'return-block')), { timeout: 15_000 }).toBe(returnBlock + 1);
  await world.chain.mine(1);
  await step(anna, 'await-payment');
  // Bob u telefonu nesedí: obrazovka se rozbliká a první klepnutí ji jen zastaví. Anna čeká dál, její je klidná.
  await expect.poll(() => bob.locator('.flash').count()).toBe(1);
  expect(await bob.evaluate(() => document.querySelector('.flash')!.textContent)).toContain('Zaplať fakturu protistrany');
  await shot(bob, '17-blikani-mobil');
  await bob.mouse.click(100, 500);
  expect(await bob.locator('.flash').count()).toBe(0);
  await step(bob, 'pay');
  expect(await anna.locator('.flash').count()).toBe(0);
  // Fakturu zkontrolovala otevřená stránka sama, volat Boba tak bylo potřeba až k placení.
  await expect.poll(() => service.called, { timeout: 10_000 }).toEqual(['bob']);
  expect(await awake(bob)).toBe(1);
  expect(numberOf(await value(anna, 'return-block'))).toBe(returnBlock + 1); // po potvrzení už se nemění
  for (const page of [anna, bob]) expect(await lockLink(page)).toBe(`https://mempool.space/tx/${lockTx}`);
  await shot(anna, '05-ceka-na-platbu');

  await backUp(bob);
  await press(bob, 'Ukázat fakturu');
  await shot(bob, '06-platba-mobil');
  const paid = await world.bob.pay(await value(bob, 'invoice'));
  expect(paid.status).toBe('SUCCEEDED');
  await bob.fill('[name=proof]', paid.proof);
  await world.chain.mine(1); // nový blok nesmí smazat, co má Bob rozepsané
  await bob.waitForTimeout(5_000); // aspoň jedno celé kolo dotazů na řetězec
  expect(await bob.inputValue('[name=proof]')).toBe(paid.proof);
  await press(bob, 'Vybrat BTC');
  await step(bob, 'claiming');
  await world.chain.mine(1);
  await Promise.all([step(anna, 'done'), step(bob, 'done')]);
  await shot(bob, '07-hotovo-mobil');
  await shot(anna, '12-hotovo-anna');
  await expect.poll(async () => [await awake(anna), await awake(bob)]).toEqual([0, 0]);
  expect(await bob.getByText('Zobrazit transakci na mempool.space').getAttribute('href')).toBe(`https://mempool.space/tx/${await value(bob, 'txid')}`);
  const got = await world.chain.received(to);
  expect(got).toBeGreaterThan(999_000n);
  expect(got).toBeLessThan(1_000_000n);
});

test('zakládá Bob s Lightning, poplatek platí protistrana; platba neprojde a BTC se hned vrátí', async () => {
  const [anna, bob] = [await person('anna'), await person('bob')];
  const link = await create(bob, 'lightning', 'peer');
  await shot(bob, '11-pozvanka-mobil');
  // Anna odkaz nemá, jen kód, a opíše ho po svém.
  await anna.goto(url);
  await anna.getByText('Mám kód od protistrany').click();
  await anna.fill('[name=code]', (await value(bob, 'code')).toLowerCase().replaceAll('-', ' '));
  await press(anna, 'Otevřít výměnu');
  await anna.getByRole('button', { name: 'Přijmout výměnu' }).waitFor();
  expect(await anna.locator('main').innerText()).toMatch(/Poplatek 0,21\s% \(2\s100\ssats\) platíš ty/);
  expect(await value(anna, 'in')).toBe('997\u00a0900\u00a0sats');
  await accept(anna, link);
  // Anna si fakturu připraví, než Bob zaplatí poplatek. Odejde sama, i když to napoprvé nevyjde.
  await step(anna, 'await-fee');
  await shot(anna, '18-priprava-faktury');
  await offer(anna);
  await anna.getByText('Faktura je připravená').waitFor();
  await press(anna, 'Vložit jinou fakturu');
  const ready = await offer(anna);
  await anna.getByText('Faktura je připravená').waitFor();
  await shot(anna, '19-faktura-pripravena');
  let lost = 0;
  await anna.route('**/messages/terms', (route) => (lost++, route.abort()), { times: 1 });
  await payFee(bob, true);
  const { address, hash, amount } = await lock(anna, ready);
  expect(lost).toBe(1);
  expect(amount).toBe(997_900n);
  await world.chain.mine(1);
  await step(bob, 'pay');
  await world.anna.cli('cancelinvoice', hash);
  await backUp(bob);
  await press(bob, 'Ukázat fakturu');
  expect((await world.bob.pay(await value(bob, 'invoice'))).status).toBe('FAILED');
  await bob.getByText('Platba neprošla, zrušit výměnu').click();
  await bob.locator('input[type=checkbox]').check();
  await bob.getByText('výsledek není jasný').click();
  await press(bob, 'Vrátit BTC protistraně');
  await bob.getByText('Dokud není jisté, že platba neprošla').waitFor(); // nejistota vrácení nepodepíše
  await shot(bob, '20-platba-neprosla-mobil');
  await bob.getByText('Platba selhala').click();
  await press(bob, 'Vrátit BTC protistraně');
  await step(anna, 'returning');
  await world.chain.mine(1);
  await Promise.all([step(anna, 'returned'), step(bob, 'returned')]);
  expect(await world.chain.received(address)).toBeGreaterThan(999_000n);
});

noProblems();
