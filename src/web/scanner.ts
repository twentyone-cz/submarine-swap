// Čtení QR kamerou. Obraz zpracuje přímo prohlížeč, nikam se neposílá ani neukládá.
import decodeQR from 'qr/decode.js';
import { fromQr, type Wanted } from '../core/scan.ts';
import { h } from './ui.ts';

const WIDEST = 800;
const reason = (error: unknown): string => {
  const { name } = error as Error;
  if (name === 'NotAllowedError') return 'Prohlížeč kameru nepovolil. Povol ji pro tuhle stránku, nebo údaj vlož ručně.';
  if (name === 'NotFoundError') return 'Tohle zařízení nemá kameru. Vlož údaj ručně.';
  return 'Kameru se nepodařilo spustit. Vlož údaj ručně.';
};

/** Otevře kameru a vrátí text prvního přečteného QR, nebo nic, když ji uživatel zavře. */
function scan(): Promise<string | undefined> {
  return new Promise((done) => {
    const video = h('video', { muted: true, playsinline: '', 'aria-label': 'Obraz z kamery' });
    const says = h('p', { role: 'status' }, 'Namiř kameru na QR kód.');
    const box = h('dialog', { class: 'scanner' }, says, video, h('button', { type: 'button', class: 'quiet', onclick: () => box.close() }, 'Zavřít'));
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    let camera: MediaStream | undefined;
    let found: string | undefined;

    const look = () => {
      if (!box.open) return;
      const scale = Math.min(1, WIDEST / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
      if (width && height) {
        Object.assign(context.canvas, { width, height });
        context.drawImage(video, 0, 0, width, height);
        try {
          found = decodeQR(context.getImageData(0, 0, width, height)) || undefined;
        } catch { /* v tomhle snímku žádný čitelný kód není */ }
        if (found) return box.close();
      }
      setTimeout(look, 120);
    };
    const stop = () => camera?.getTracks().forEach((track) => track.stop());
    box.addEventListener('close', () => {
      stop();
      box.remove();
      done(found);
    });
    document.body.append(box);
    box.showModal();
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }).then(async (stream) => {
      camera = stream;
      if (!box.open) return stop(); // zavřel ji dřív, než se rozběhla
      video.srcObject = stream;
      await video.play();
      look();
    }).catch((error: unknown) => {
      stop();
      video.hidden = true;
      says.textContent = reason(error);
    });
  });
}

/** Pole, do kterého jde údaj i naskenovat. Bez kamery nebo na nezabezpečené stránce zůstane jen pole. */
export function scannable(wanted: Wanted, field: HTMLElement): HTMLElement {
  if (!navigator.mediaDevices?.getUserMedia) return field;
  return h('div', { class: 'scannable' }, field, h('button', { type: 'button', class: 'quiet', onclick: async () => {
    const text = await scan();
    const input = field.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')!;
    if (text) input.value = fromQr(text, wanted);
    input.focus();
  } }, 'Naskenovat QR'));
}
