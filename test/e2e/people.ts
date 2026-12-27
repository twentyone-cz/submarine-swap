// Lidé, jejich prohlížeče a peněženky. Každý soubor testů má vlastní svět, takže běží nezávisle na ostatních.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import encodeQR from 'qr';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { town } from '../regtest/world.ts';
import { Service } from './service.ts';

export let world: Awaited<ReturnType<typeof town>>;
export let service: Service;
export let url: string;
/** O kolik satoshi si server řekne víc, než má. */
export const cheat = { extra: 0 };
let browser: Browser | undefined;
const problems: string[] = [];
const SHOTS = process.env.SHOTS;
const LIBS = join(import.meta.dirname, '../../.cache/browser-libs');

/** `source`: odkud náš server čte řetězec. */
export function useWorld(source: 'mempool' | 'electrs'): void {
  beforeAll(async () => {
    const executablePath = process.env.CHROME ?? join(homedir(), '.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell');
    // Nejdřív prohlížeč: když nejde pustit, nemá cenu startovat uzly.
    browser = await chromium.launch({ executablePath, env: { ...process.env, ...(existsSync(LIBS) && { LD_LIBRARY_PATH: LIBS }) } as Record<string, string> });
    world = await town();
    service = new Service(world.chain, { ready: async () => true, invoice: async (sats) => (await world.anna.cli<{ payment_request: string }>('addinvoice', `--amt=${sats + cheat.extra}`)).payment_request }, source);
    url = await service.start();
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  });
  afterAll(async () => {
    await browser?.close();
    await service?.stop();
    await world?.chain.stop();
  });
}
/**
 * Zkušební prohlížeč neumí držet obrazovku ani povolit oznámení. Napodobuje se jen tohle: kolikrát je obrazovka právě
 * držená (`awake`) a Bobův souhlas s oznámeními. Ostatní mají oznámení zakázaná.
 */
function fakeSystem(name: string): void {
  let awake = 0;
  Object.defineProperty(window, 'awake', { get: () => awake });
  navigator.wakeLock.request = async () => {
    awake++;
    const lock = { released: false, release: async () => {
      if (!lock.released) awake--;
      lock.released = true;
    } };
    return lock as WakeLockSentinel;
  };
  if (name !== 'bob') return;
  Object.defineProperty(Notification, 'permission', { get: () => sessionStorage.getItem('oznameni') ?? 'default' });
  Notification.requestPermission = async () => (sessionStorage.setItem('oznameni', 'granted'), 'granted');
  PushManager.prototype.subscribe = async () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}` }) as PushSubscription;
}
/** Od posledního dotyku stránky uběhla minuta. */
export const goAway = (page: Page) => page.evaluate(() => {
  const now = performance.now.bind(performance);
  performance.now = () => now() + 60_000;
});
export const awake = (page: Page) => page.evaluate(() => (window as unknown as { awake: number }).awake);
/** Volat jako poslední: za celý soubor se nesmí objevit chyba na stránce ani porušení CSP. */
export const noProblems = () => test('žádná chyba na stránce ani porušení CSP', () => expect(problems).toEqual([]));

export async function person(name: string): Promise<Page> {
  const context = await browser!.newContext({ locale: 'cs-CZ', viewport: name === 'bob' ? { width: 390, height: 844 } : { width: 900, height: 900 }, acceptDownloads: true });
  await context.addInitScript(fakeSystem, name);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  // Rozblikaná obrazovka se zastaví klepnutím, jako u člověka.
  await page.addLocatorHandler(page.locator('.flash'), (sheet) => sheet.click());
  page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`));
  page.on('console', (line) => line.type() === 'error' && /Content Security|Refused/i.test(line.text()) && problems.push(`${name}: ${line.text()}`));
  return page;
}
export const shot = (page: Page, name: string) => (SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }) : undefined);
export const step = (page: Page, name: string) => page.locator(`[data-step="${name}"]`).waitFor();
export const value = async (page: Page, name: string) => (await page.locator(`[data-name="${name}"]`).innerText()).trim();
/** Číslo tak, jak ho ukazuje stránka, s mezerami po tisících. */
export const numberOf = (text: string): number => Number(text.replace(/\s/g, ''));
/**
 * Naskenuje QR do pole, nejdřív se zakázanou kamerou. Zkušební prohlížeč kameru neumí, proto se napodobuje jen ona:
 * obraz jde z plátna do skutečného videa a čte ho skutečný skener.
 */
export async function scanInto(page: Page, name: string, text: string, expected: string): Promise<void> {
  const button = page.locator('.scannable', { has: page.locator(`[name=${name}]`) }).getByRole('button', { name: 'Naskenovat QR' });
  expect(await page.evaluate(() => (document as unknown as { featurePolicy: { allowsFeature(name: string): boolean } }).featurePolicy.allowsFeature('camera'))).toBe(true);
  await page.evaluate(() => void (navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); }));
  await button.click();
  await page.getByText('Prohlížeč kameru nepovolil').waitFor();
  await shot(page, '13-kamera-zakazana');
  await press(page, 'Zavřít');
  await page.evaluate((rows) => {
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: 1280, height: 720 });
    const paint = canvas.getContext('2d')!;
    const size = Math.floor(600 / rows.length);
    setInterval(() => {
      paint.fillStyle = '#9a9a9a';
      paint.fillRect(0, 0, 1280, 720);
      rows.forEach((row, y) => row.forEach((on, x) => {
        paint.fillStyle = on ? '#141414' : '#ebebeb';
        paint.fillRect(340 + x * size, 60 + y * size, size, size);
      }));
    }, 50);
    const stream = canvas.captureStream(10);
    Object.assign(window, { camera: stream });
    navigator.mediaDevices.getUserMedia = async () => stream;
  }, encodeQR(text, 'raw', { ecc: 'low', border: 4 }));
  await button.click();
  await expect.poll(() => page.inputValue(`[name=${name}]`), { timeout: 15_000 }).toBe(expected);
  expect(await page.locator('dialog').count()).toBe(0);
  // Po přečtení se kamera musí vypnout.
  expect(await page.evaluate(() => (window as unknown as { camera: MediaStream }).camera.getTracks().every((track) => track.readyState === 'ended'))).toBe(true);
}
export const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

export async function create(page: Page, role: 'onchain' | 'lightning', payer: 'both' | 'me' | 'peer', amount = '1 000 000'): Promise<string> {
  await page.goto(url);
  await page.locator(`[name=role][value=${role}]`).check({ force: true });
  await page.locator(`[name=payer][value=${payer}]`).check({ force: true });
  await page.fill('[name=sats]', amount);
  await press(page, 'Vytvořit výměnu a odkaz');
  await step(page, 'invite');
  return value(page, 'link');
}
export async function accept(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await press(page, 'Přijmout výměnu');
}
/** Lightning strana: poplatek, doklad, adresa. */
export async function payFee(page: Page, scan = false): Promise<string> {
  await step(page, 'fee');
  await press(page, 'Ukázat fakturu na poplatek');
  const { proof } = await world.bob.pay(await value(page, 'fee-invoice'));
  await page.fill('[name=proof]', proof);
  await press(page, 'Ověřit doklad');
  const address = await world.chain.address();
  if (scan) await scanInto(page, 'address', `bitcoin:${address.toUpperCase()}?amount=0.01`, address);
  else await page.fill('[name=address]', address);
  await press(page, 'Pokračovat');
  return address;
}
/** On-chain strana: faktura a adresa pro vrácení, ať už předem, nebo až po zaplacení poplatku. */
export async function offer(page: Page) {
  const amount = await value(page, 'invoice-sats');
  const { payment_request, r_hash } = await world.anna.cli<{ payment_request: string; r_hash: string }>('addinvoice', `--amt=${amount}`, '--expiry=3600');
  const address = await world.chain.address();
  await page.fill('[name=invoice]', payment_request);
  await page.fill('[name=address]', address);
  await press(page, 'Pokračovat');
  return { amount, address, hash: r_hash };
}
/** Uloží zálohu a ukáže ji stránce, jinak dál nepustí. */
export async function backUp(page: Page): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), press(page, 'Uložit zálohu')]);
  const buffer = readFileSync(await download.path());
  await page.setInputFiles('[name=backup]', { name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await press(page, 'Zkontrolovat a pokračovat');
  return buffer;
}
/** On-chain strana: faktura (pokud ji nemá připravenou), záloha, zámek. */
export async function lock(page: Page, ready?: Awaited<ReturnType<typeof offer>>) {
  if (!ready) await step(page, 'terms');
  const { amount, address, hash } = ready ?? (await offer(page));
  await step(page, 'backup');
  const backup = await backUp(page);
  await step(page, 'lock');
  const returnBlock = numberOf(await value(page, 'return-block'));
  await shot(page, `zamek-${amount}`);
  await world.chain.rpc('sendtoaddress', await value(page, 'address'), Number(await value(page, 'amount')));
  return { amount: BigInt(amount), address, returnBlock, hash, backup };
}
/** Číslo výměny a přístupový klíč, jak si je pamatuje prohlížeč. */
export const sessionOf = (page: Page): Promise<{ id: string; token: string }> =>
  page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((name) => name.includes(':s:'))!)!) as { id: string; token: string });
