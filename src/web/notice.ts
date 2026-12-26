// Aby se na výměnu nemuselo koukat: obrazovka nezhasne a rozbliká se, a kdo odejde, toho zavolá upozornění.
import { h } from './ui.ts';

export const canStayAwake = (): boolean => 'wakeLock' in navigator;
/** Drží rozsvícenou obrazovku, dokud je stránka vidět. Vrací, čím to skončit. */
export function stayAwake(): () => void {
  let held: WakeLockSentinel | undefined;
  let asking = false;
  let over = false;
  const hold = async () => {
    if (over || asking || !canStayAwake() || document.visibilityState !== 'visible' || (held && !held.released)) return;
    asking = true;
    held = await navigator.wakeLock.request('screen').catch(() => undefined); // třeba při šetření baterie
    asking = false;
    if (over) void held?.release();
  };
  // Prohlížeč ji pustí při každém odchodu ze stránky, a někdy ji dá až po klepnutí.
  document.addEventListener('visibilitychange', hold);
  document.addEventListener('click', hold);
  void hold();
  return () => {
    over = true;
    document.removeEventListener('visibilitychange', hold);
    document.removeEventListener('click', hold);
    void held?.release();
  };
}

/** Kdo na stránku před chvílí sáhl, ten u ní je a blikat na něj není potřeba. */
const HERE = 8_000;
let touched = 0;
const touch = () => void (touched = performance.now());
for (const what of ['pointerdown', 'keydown', 'visibilitychange']) document.addEventListener(what, touch);

let ending: (() => void) | undefined;
export const stopFlashing = (): void => ending?.();
/** Rozbliká celou obrazovku, dokud na ni někdo nesáhne. Funguje všude, kde je stránka vidět, i bez upozornění. */
export function flash(what: string): void {
  stopFlashing();
  if (document.visibilityState !== 'visible' || performance.now() - touched < HERE) return;
  // Leží přes celou stránku, takže první klepnutí jen zastaví blikání a nic pod ním nezmáčkne.
  const sheet = h('div', { class: 'flash', role: 'alert', onclick: stopFlashing }, h('strong', {}, what), h('span', {}, 'Klepni kamkoli a pokračuj.'));
  ending = () => {
    sheet.remove();
    document.removeEventListener('keydown', stopFlashing);
    ending = undefined;
  };
  document.addEventListener('keydown', stopFlashing);
  document.body.append(sheet);
  navigator.vibrate?.([400, 200, 400]); // iPhone neumí
}

/** iPhone a iPad pustí upozornění jen ze stránky přidané na plochu. */
export const needsHomeScreen = (): boolean => (navigator as { standalone?: boolean }).standalone === false && !('PushManager' in window);
export const canNotify = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && Notification.permission !== 'denied';
export const mayNotify = (): boolean => canNotify() && Notification.permission === 'granted';

/** Adresa, na kterou doručovací služba prohlížeče přijme upozornění. Volat rovnou po klepnutí, později už se Safari nezeptá. */
export async function subscribe(keyOf: () => Promise<string | null>): Promise<string> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('prohlížeč upozornění nepovolil, změnit to jde v nastavení stránky');
  const key = await keyOf();
  if (!key) throw new Error('upozornění teď nejdou zapnout');
  await navigator.serviceWorker.register('./sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: key };
  try {
    return (await pushManager.subscribe(options)).endpoint;
  } catch (error) {
    const old = await pushManager.getSubscription();
    if (!old) throw new Error('v tomhle prohlížeči upozornění zapnout nejdou. Nech stránku otevřenou, až budeš na řadě, rozbliká se', { cause: error });
    await old.unsubscribe(); // zůstalo od jiného klíče serveru
    return (await pushManager.subscribe(options)).endpoint;
  }
}
