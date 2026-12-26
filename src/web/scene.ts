// Ponorka: nahoře obloha s bleskem (Lightning), dole na dně zámek na řetězu (on-chain). Kdo má Lightning, ten se
// k zámku potápí, kdo má on-chain, ten se od něj vynořuje. Je to jen kresba, o ničem nerozhoduje.
import type { Role } from '../core/messages.ts';
import { h } from './ui.ts';

const NS = 'http://www.w3.org/2000/svg';
type Shape = [tag: string, props: Record<string, string | number>];
function draw(name: string, box: string, shapes: Shape[], stretch = false): SVGElement {
  const node = document.createElementNS(NS, 'svg');
  for (const [key, value] of Object.entries({ viewBox: box, class: name, 'aria-hidden': 'true', ...(stretch && { preserveAspectRatio: 'none' }) })) node.setAttribute(key, value);
  for (const [tag, props] of shapes) {
    const shape = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(props)) shape.setAttribute(key, String(value));
    node.append(shape);
  }
  return node;
}

/** Trup je bílý s oranžovým pruhem, stejně jako v ikoně (public/favicon.svg). */
const submarine = () => draw('boat', '0 0 132 76', [
  ['path', { class: 'steel', d: 'M66 22V7h13v5h-7v10z' }],
  ['path', { class: 'white', d: 'M48 32l5-13h27l6 13z' }],
  ['path', { class: 'steel', d: 'M15 45L3 33v28l12-9zM15 44h8v10h-8z' }],
  ['path', { class: 'white', d: 'M20 49c0-13 20-21 50-21 34 0 57 9 57 21S104 70 70 70C40 70 20 62 20 49z' }],
  ['path', { class: 'orange', d: 'M21 44c3-1 24-2 49-2s51 1 55 3c1 1 2 3 2 4s-1 4-2 5c-6 1-30 2-55 2s-46-1-49-2c-1-3-1-7 0-10z' }],
  ['path', { class: 'shade', d: 'M22 55c7 9 25 15 48 15 28 0 48-6 55-15-14 5-33 7-55 7s-37-2-48-7z' }],
  ...[56, 78, 100].flatMap((x): Shape[] => [['circle', { class: 'steel', cx: x, cy: 49, r: 7 }], ['circle', { class: 'glass', cx: x, cy: 49, r: 4.6 }]]),
]);
const storm = () => draw('storm', '0 0 110 92', [
  ['path', { class: 'bolt', d: 'M60 36L40 66h13l-7 24 27-34H59l10-20z' }],
  ['path', { class: 'cloud', d: 'M27 50C12 50 5 42 5 33s8-16 18-15C27 8 37 3 48 4c10 0 18 5 22 12 3-1 6-2 10-2 14 0 24 8 24 19 0 10-8 17-20 17z' }],
]);
/** Zámek na dně a řetěz, který mizí v písku. */
const vault = () => draw('vault', '0 0 150 84', [
  ...[0, 1, 2, 3].map((i): Shape => ['rect', { class: 'chain', x: 4 + i * 19, y: 58 + (i % 2) * 3, width: 24, height: 12, rx: 6, transform: `rotate(${i % 2 ? 7 : -5} ${16 + i * 19} 64)` }]),
  ['path', { class: 'shackle', d: 'M92 42V28a19 19 0 0 1 38 0v14' }],
  ['rect', { class: 'body', x: 80, y: 38, width: 62, height: 44, rx: 7 }],
  ['path', { class: 'shade', d: 'M80 66h62v9a7 7 0 0 1-7 7H87a7 7 0 0 1-7-7z' }],
  ['path', { class: 'hole', d: 'M111 49a6 6 0 0 1 4 10.500l2 10.500h-12l2-10.500a6 6 0 0 1 4-10.500z' }],
]);
const waves = () => draw('waves', '0 0 1200 40', [['path', { d: 'M0 22C60 8 130 8 200 20s150 14 220 2 140-14 210-2 140 14 210 2 130-12 190 0 110 12 170 0v18H0z' }]], true);
const seabed = () => draw('seabed', '0 0 1200 60', [['path', { d: 'M0 34C120 12 260 10 400 26s260 22 420 6 260-14 380 4v24H0z' }]], true);

/** Trasa ponorky, x a y v procentech scény. Musí sedět s `.trail li` ve stylech. */
const STOPS = { lightning: [23, 31, 39, 47, 53], onchain: [53, 47, 39, 31, 23] };
const route = (role: Role, place: number) => {
  const points = STOPS[role].map((y, i) => `${10 + i * 20} ${y}`);
  return draw('route', '0 0 100 100', [['polyline', { class: 'ahead', points: points.join(' ') }], ['polyline', { class: 'behind', points: points.slice(0, place + 1).join(' ') }]], true);
};

/** Průběh výměny: kde na trase zrovna jsme. */
export const dive = (role: Role, names: string[], place: number): HTMLElement =>
  h('div', { class: `scene dive ${role}${place > 4 ? ' opened' : ''}` }, waves(), seabed(),
    h('div', { class: 'stage' }, storm(), vault(), route(role, Math.min(place, 4)),
      h('ol', { class: 'trail', 'aria-label': 'Průběh' }, names.map((name, i) =>
        h('li', { class: i === Math.min(place, 4) ? 'now' : i < place ? 'past' : '', ...(i === place && { 'aria-current': 'step' }) }, h('span', {}, name)))),
      h('div', { class: `sub at${Math.min(place, 4)}` }, submarine())));

/** Úvod: nadpis na obloze, pod ním moře. `turn` otočí ponorku podle toho, co kdo má. */
export function harbor(...words: HTMLElement[]): { node: HTMLElement; turn: (role: Role) => void } {
  const sea = h('div', { class: 'scene open onchain' }, waves(), seabed(), h('div', { class: 'stage' }, vault(), h('div', { class: 'sub' }, submarine())));
  return { node: h('div', { class: 'harbor' }, h('div', { class: 'sky' }, h('div', {}, ...words), storm()), sea), turn: (role) => void (sea.className = `scene open ${role}`) };
}
