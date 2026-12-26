// Skládání stránky. Text se vždy vkládá jako text, nikdy jako HTML, takže protistrana nemá jak něco podstrčit.
import encodeQR from 'qr';

export type Child = Node | string | false | null | undefined | Child[];
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') node.addEventListener(name.slice(2), value as EventListener);
    else if (name in node && typeof value !== 'string') (node as unknown as Props)[name] = value;
    else node.setAttribute(name, String(value));
  }
  node.append(...flat(children));
  return node;
}
const flat = (children: Child[]): (Node | string)[] => children.flatMap((c) => (Array.isArray(c) ? flat(c) : c ? [typeof c === 'string' ? nbsp(c) : c] : []));
/** Česká typografie: jednopísmenné předložky a čísla s jednotkou drží pohromadě. */
export const nbsp = (text: string): string => text.replace(/(^|[\s(„])([ksvzouaiKSVZOUAI]) /g, '$1$2\u00a0').replace(/(\d) (?=\d|sats|bloků|blocích|dní|minut|h\b|%)/g, '$1\u00a0');

export const sats = (value: bigint | number): string => `${String(value).replace(/\B(?=(\d{3})+$)/g, '\u00a0')}\u00a0sats`;
/** Čas dne, na lhůty v nejbližších hodinách. */
export const clock = (at: number): string => new Date(at * 1000).toLocaleTimeString('cs', { hour: 'numeric', minute: '2-digit' });
export const btc = (value: bigint): string => `${value / 100_000_000n}.${String(value % 100_000_000n).padStart(8, '0')}`;
/** Číslo bloku, po třech číslicích jako částky. */
export const block = (height: number): string => String(height).replace(/\B(?=(\d{3})+$)/g, '\u00a0');

export function qr(text: string, label: string): SVGElement {
  const rows = encodeQR(text, 'raw', { ecc: 'low', border: 3 });
  const make = (tag: string, props: Record<string, string>) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
    return node;
  };
  const svg = make('svg', { viewBox: `0 0 ${rows.length} ${rows.length}`, class: 'qr', role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' });
  svg.append(make('path', { d: rows.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') }));
  return svg as SVGElement;
}

/** Hodnota ke zkopírování, celá a čitelná. */
export function copyable(label: string, value: string, name: string): HTMLElement {
  const button = h('button', { type: 'button', class: 'quiet', onclick: async () => {
    await navigator.clipboard.writeText(value).then(() => (button.textContent = 'Zkopírováno'), () => (button.textContent = 'Označ a zkopíruj ručně'));
    setTimeout(() => (button.textContent = 'Kopírovat'), 2_500);
  } }, 'Kopírovat');
  return h('div', { class: 'copy' }, h('span', { class: 'label' }, label), h('code', { 'data-name': name }, value), button);
}

/** Formulář, který během práce zamkne tlačítko a důvod odmítnutí ukáže u sebe. */
export function form(submit: string, work: (data: FormData) => Promise<unknown> | unknown, ...children: Child[]): HTMLFormElement {
  const why = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { type: 'submit' }, submit);
  const node = h('form', { onsubmit: async (event: Event) => {
    event.preventDefault();
    button.disabled = true;
    why.hidden = true;
    try {
      await work(new FormData(node));
    } catch (error) {
      why.textContent = nbsp(sentence((error as Error).message));
      why.hidden = false;
    } finally {
      button.disabled = false;
    }
  } }, ...children, why, button);
  return node;
}
export const field = (label: string, name: string, hint: string, props: Props = {}, tag: 'input' | 'textarea' = 'input'): HTMLElement =>
  h('label', { class: 'field' }, h('span', { class: 'label' }, label), h(tag, { name, required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...props }), hint && h('small', {}, hint));

export const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;
