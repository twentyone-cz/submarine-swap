import { openCode, readCode, readLinkPart } from '../core/seal.ts';
import type { Session } from '../core/flow.ts';
import * as memory from './memory.ts';
import { flash, mayNotify, stayAwake, stopFlashing } from './notice.ts';
import { readOffer, Swap } from './swap.ts';
import { sentence } from './ui.ts';
import { home, invitation, isOver, isTurn, keyOf, message, progress, showDeadline, showNotice, showTrouble } from './views.ts';

const app = document.getElementById('app')!;
const TITLE = document.title;
/** Co právě běží na stránce; při přechodu jinam se to zastaví. */
let leave = (): void => {};

function show(node: HTMLElement, title = TITLE): void {
  app.replaceChildren(node);
  document.title = title;
}

/** Rozdělanou výměnu smí mít otevřenou jen jedno okno: dvě by si navzájem přepisovala, co už se zaplatilo. */
function openSwap(session: Session): void {
  let stopped = false;
  let release = (): void => {};
  let sleep = (): void => {};
  leave = () => {
    stopped = true;
    sleep();
    stopFlashing();
    release();
  };
  void navigator.locks.request(`swap21:${session.id}`, { ifAvailable: true }, async (lock) => {
    if (stopped) return;
    if (!lock) return show(message('Výměna je otevřená v jiném okně', 'Pokračuj tam, nebo to okno zavři a načti tuhle stránku znovu.'));
    let drawn = '';
    let step = '';
    const draw = () => {
      // Během skenování se čeká: přečtený kód by po překreslení neměl kam přijít.
      if (stopped || document.querySelector('dialog[open]')) return;
      if (drawn !== keyOf(swap)) {
        drawn = keyOf(swap);
        const { title, node } = progress(swap);
        // Krok se může změnit zrovna, když uživatel píše: druhá strana zaplatí poplatek, načte se řetězec. Co má rozepsané, mu zůstane.
        const typed = [...app.querySelectorAll<HTMLInputElement>('[name=invoice], [name=address], [name=proof]')];
        const active = typed.find((old) => old === document.activeElement)?.name;
        show(node, `${title} · Submarine Swap 21`);
        for (const { name, value } of typed) {
          const field = app.querySelector<HTMLInputElement>(`[name=${name}]`);
          if (field && value) field.value = value;
          if (field && name === active) field.focus();
        }
        if (step && step !== swap.plan.step) isTurn(swap) ? flash(title) : stopFlashing();
        step = swap.plan.step;
      }
      showTrouble(app, swap);
      showDeadline(app, swap);
      showNotice(app, swap);
    };
    // Znovu z paměti: mezi kliknutím a zámkem mohlo zapisovat jiné okno.
    const swap = new Swap(memory.load(session.id) ?? session, draw);
    draw();
    if (!isOver(swap)) sleep = stayAwake();
    // Kdo upozornění jednou povolil, nemusí je u každé výměny zapínat znovu. Prohlížeč navíc mohl adresu mezitím změnit.
    if (mayNotify() && !isOver(swap)) void swap.enableNotices().catch(() => {});
    const loop = async () => {
      while (!stopped) {
        await swap.tick();
        if (isOver(swap)) sleep();
        await new Promise((next) => setTimeout(next, 3_000));
      }
    };
    await Promise.race([loop(), new Promise<void>((done) => (release = done))]);
  });
}

async function route(): Promise<void> {
  leave();
  leave = () => {};
  const hash = location.hash.slice(1);
  if (!hash) return show(home());
  const code = readCode(hash) ?? undefined;
  const mine = code && memory.all().find((one) => one.code === code);
  if (mine) return openSwap(mine);
  if (code) show(message('Otevírám výměnu', 'Chvilku to trvá, klíč ke zprávám se z kódu počítá schválně pomalu.'));
  const link = code ? await openCode(code) : readLinkPart(hash);
  if (location.hash.slice(1) !== hash) return;
  if (!link) return show(message('Odkaz není celý', 'Popros protistranu, ať ti ho pošle znovu.'));
  const session = memory.load(link.id);
  if (session) return openSwap(session);
  try {
    const { offer, taken } = await readOffer(link.id, link.key);
    if (location.hash.slice(1) === hash) show(invitation(link.id, link.key, offer, taken, openSwap, code));
  } catch (error) {
    show(message('Výměnu nejde otevřít', `${sentence((error as Error).message)}${code ? ' Zkontroluj, jestli je kód správně.' : ''}`));
  }
}
addEventListener('hashchange', () => void route());
void route();
