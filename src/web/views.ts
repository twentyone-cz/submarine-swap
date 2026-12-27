// Co uživatel vidí v každém kroku. Rozhodování sem nepatří, to dělá core/flow.ts.
import config from '#config';
import { type Deal, dealOf, MIN_SATS, type Payer } from '../core/deal.ts';
import type { Session, Step } from '../core/flow.ts';
import { saneRate } from '../core/chain.ts';
import { CLAIM_MARGIN, confirmationsFor, invoiceValidAtLock, LOCK_BLOCKS, LOCK_OFFER_WINDOW } from '../core/limits.ts';
import { type Messages, other, type Role } from '../core/messages.ts';
import { partOf, readCode, readLinkPart, showCode } from '../core/seal.ts';
import { CLAIM_VSIZE } from '../core/spend.ts';
import * as memory from './memory.ts';
import { canNotify, canStayAwake, mayNotify, needsHomeScreen } from './notice.ts';
import { dive, harbor } from './scene.ts';
import { scannable } from './scanner.ts';
import * as service from './service.ts';
import { acceptSwap, createSwap, type Swap } from './swap.ts';
import { block, btc, type Child, clock, copyable, field, form, h, nbsp, qr, sats, sentence } from './ui.ts';

const NAME: Record<Role, string> = { onchain: 'on-chain', lightning: 'Lightning' };
const GUIDE = 'https://github.com/twentyone-cz/submarine-swap/blob/main/docs/OBNOVA.md';
export const go = (hash: string): void => void (location.hash = hash);

// ── souhrn: kdo co pošle a dostane ─────────────────────────────

/** Rozcestník se dvěma směrovkami: co odchází a co přichází. */
function board(deal: Deal, role: Role): HTMLElement {
  const sign = (way: 'out' | 'in', what: string, amount: bigint, where: Role) =>
    h('div', { class: `sign ${way}` }, h('span', {}, what), h('strong', { 'data-name': way }, sats(amount)), h('em', {}, NAME[where]));
  const onchain = role === 'onchain';
  return h('div', { class: 'board' },
    sign('out', 'Pošleš', onchain ? deal.lockSats : deal.invoiceSats + deal.feeSats, role),
    sign('in', 'Dostaneš', onchain ? deal.invoiceSats : deal.lockSats, other(role)));
}
/** Polovina z 0,21 %. Drobné číslice jsou schválně malé, hlavní je ta desetina. */
const half = () => h('span', { class: 'percent' }, '0,1', h('small', {}, '05'), '\u00a0%');
/** Kdo nese poplatek, z pohledu čtenáře. Při dělení napůl se ukazuje jen to, co zaplatí každý sám. */
function feeLine(deal: Deal, role: Role): Child[] {
  const ahead = role === 'lightning';
  const each = ' Síťové poplatky si platí každý sám.';
  if (deal.payer === 'both') {
    return ['Poplatek platíte oba, každý ', half(), ` (ty ${sats(ahead ? deal.lightningShare : deal.onchainShare)}).`,
      ahead && ` Předem zaplatíš i díl protistrany, dohromady ${sats(deal.feeSats)}. Vrátí ti ho nižší fakturou, částky nahoře už s tím počítají.`, each];
  }
  return [`Poplatek 0,21 % (${sats(deal.feeSats)}) ${deal.payer === role ? 'platíš ty' : 'platí protistrana'}.`,
    ahead && deal.payer !== role && ' Předem ho zaplatíš ty a protistrana ti ho vrátí nižší fakturou, částky nahoře už s tím počítají.', each];
}

/** Kolik teď Lightning stranu stojí výběr ze zámku. Na částce nezávisí, takže u malých výměn může hodně ukrojit. */
function claimCost(deal: Deal): HTMLElement {
  const line = h('p', { class: 'note', 'data-name': 'network', hidden: true });
  void service.chain.rate().then((answer) => {
    const cost = Math.ceil(saneRate(answer) * CLAIM_VSIZE);
    const share = Math.round((cost * 100) / Number(deal.lockSats));
    line.hidden = false;
    line.textContent = nbsp(`Výběr BTC ze zámku tě teď vyjde asi na ${sats(cost)}.${share >= 5 ? ` To je ${share} % z vyměněné částky, zvaž větší.` : ''}`);
  }, () => {});
  return line;
}

// ── úvod ───────────────────────────────────────────────────────

const choice = (name: string, value: string, checked: boolean, ...label: Child[]) => h('label', { class: 'choice' }, h('input', { type: 'radio', name, value, checked }), h('span', {}, ...label));

/** Průběh z pohledu obou stran. Co je na jednom řádku, děje se ve stejnou chvíli; jeden text platí pro oba. */
function course(): HTMLElement {
  const wait = (text: string) => h('span', { class: 'idle' }, text);
  const steps: [Child, Child?][] = [
    ['Jeden z vás založí výměnu a pošle odkaz, kód nebo QR. Druhý uvidí částky i poplatek a výměnu přijme.'],
    ['Zaplatíš poplatek, vložíš doklad o platbě a adresu, kam chceš BTC.', 'Mezitím vložíš Lightning fakturu a adresu, kam se BTC případně vrátí.'],
    [wait('Prohlížeč fakturu protistrany sám zkontroluje.'), wait('Faktura se protistraně pošle sama.')],
    [wait('Čekáš, až BTC dorazí do zámku.'), 'Uložíš zálohu a pošleš BTC do zámku. Jeho adresu si oba prohlížeče spočítají samy.'],
    ['Čekáte, až se zámek potvrdí na řetězci. U částek do milionu sats stačí jedno potvrzení, průměrně 10 minut.'],
    ['Uložíš zálohu a zaplatíš fakturu přímo protistraně.', 'Lightning ti přijde do peněženky a máš hotovo.'],
    ['Vložíš doklad o platbě. Je to klíč k zámku, prohlížeč jím vybere BTC na tvou adresu.', wait('Už nic neděláš.')],
  ];
  const cells = ([left, right]: [Child, Child?]) => (right ? [h('td', {}, left), h('td', {}, right)] : h('td', { colSpan: 2, class: 'both' }, left));
  const head = (have: string, want: string) => h('th', { scope: 'col' }, h('strong', {}, `Mám ${have}`), h('span', {}, `chci ${want}`));
  return h('table', { class: 'course' },
    h('thead', {}, h('tr', {}, h('td', {}), head('Lightning', 'on-chain'), head('on-chain', 'Lightning'))),
    h('tbody', {},
      steps.map((step, i) => h('tr', {}, h('th', { scope: 'row' }, String(i + 1)), cells(step))),
      h('tr', { class: 'fail' }, h('th', { scope: 'row', 'aria-label': 'Když platba neprojde nebo výměnu zrušíte' }, '!'), cells([
        'Když platba neprojde nebo se domluvíte na zrušení, potvrdíš vrácení BTC a Lightning ti zůstane. Poplatek za výměnu se nevrací.',
        'Jakmile protistrana vrácení potvrdí, BTC se ti hned vrátí. I kdyby protistrana zmizela, BTC se ti po vypršení zámku vrátí zpět.',
      ]))));
}

export function home(): HTMLElement {
  const preview = h('div', { 'aria-live': 'polite' });
  const read = (data: FormData) => {
    const role = data.get('role') as Role;
    const raw = String(data.get('sats')).replace(/\s/g, '');
    if (!/^\d{1,12}$/.test(raw)) throw new Error('napiš částku v satoshi');
    const who = data.get('payer') as 'both' | 'me' | 'peer';
    const payer: Payer = who === 'both' ? 'both' : who === 'me' ? role : other(role);
    return { role, offer: { lockSats: BigInt(raw), payer } };
  };
  const amount = h('input', { name: 'sats', inputmode: 'numeric', value: '1 000 000', required: true, autocomplete: 'off', 'aria-describedby': 'range' });
  const node = form('Vytvořit výměnu a odkaz', async (data) => {
    const { role, offer } = read(data);
    if (offer.lockSats < MIN_SATS) throw new Error(`částka musí být aspoň ${sats(MIN_SATS)}`);
    const session = await createSwap(role, offer);
    go(partOf(session));
  },
    h('fieldset', { class: 'ways' }, h('legend', {}, 'Co chceš vyměnit?'),
      choice('role', 'onchain', true, h('b', {}, 'Mám on-chain'), h('i', {}, 'chci Lightning')),
      choice('role', 'lightning', false, h('b', {}, 'Mám Lightning'), h('i', {}, 'chci on-chain'))),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Kolik satoshi on-chain se vymění?'), amount, h('small', { id: 'range' }, `Nejméně ${sats(MIN_SATS)}. Velkou částku musí zvládnout Lightning peněženky obou.`)),
    h('fieldset', { class: 'payer' }, h('legend', {}, 'Kdo zaplatí poplatek?'),
      choice('payer', 'both', true, 'Oba po ', half()), choice('payer', 'me', false, 'Já 0,21 %'), choice('payer', 'peer', false, 'Protistrana 0,21 %')),
    preview);
  let shown = '';
  const port = harbor(h('h1', {}, 'Vyměň Lightning za on-chain přímo s druhým člověkem'),
    h('p', { class: 'lead' }, 'Založíš výměnu a pošleš odkaz nebo krátký kód. Buď proběhne celá, nebo nikdo o svou částku nepřijde. Peníze ani klíče nikdy nedržíme.'));
  const show = () => {
    port.turn(new FormData(node).get('role') as Role);
    try {
      const { role, offer } = read(new FormData(node));
      const deal = dealOf(offer);
      const next = [role, offer.lockSats, offer.payer].join();
      if (next === shown) return;
      shown = next;
      preview.replaceChildren(board(deal, role), h('p', { class: 'note' }, ...feeLine(deal, role)), ...(role === 'lightning' ? [claimCost(deal)] : []));
    } catch {
      shown = '';
      preview.replaceChildren();
    }
  };
  node.addEventListener('input', show);
  show();

  const shut = h('p', { class: 'trouble', role: 'status', hidden: true });
  const close = (why: string) => {
    shut.textContent = nbsp(`Nové výměny teď nejde zakládat: ${why}. Zkus to prosím později, rozdělané výměny běží dál.`);
    shut.hidden = false;
  };
  void service.status().then(({ open, broken }) => open || close(broken === 'fees' ? 'naše Lightning peněženka nevystaví fakturu na poplatek' : 'nemáme spojení s bitcoinovou sítí'), () => close('server se neozývá'));

  const running = memory.all();
  return h('div', {},
    port.node,
    shut,
    h('details', { class: 'join' }, h('summary', {}, 'Mám kód od protistrany'), form('Otevřít výměnu', (data) => {
      const text = String(data.get('code')).trim().replace(/^.*#/, ''); // kdo vloží celý odkaz, tomu to projde taky
      const code = readCode(text);
      if (!code && !readLinkPart(text)) throw new Error('kód má 12 písmen a číslic, zkontroluj ho prosím');
      go(code ? showCode(code) : text);
    }, scannable('code', field('Kód výměny', 'code', 'Vypadá třeba takhle: K7QD-M3XA-9FTP. Na velikosti písmen a pomlčkách nezáleží.', { autocapitalize: 'characters', spellcheck: 'false' })))),
    node,
    running.length > 0 && h('section', {}, h('h2', {}, 'Tvoje výměny'), h('ul', { class: 'swaps' }, running.map((s) =>
      h('li', {}, h('a', { href: `#${partOf(s)}` }, `${sats(s.offer.lockSats)}, ${NAME[s.role]} → ${NAME[other(s.role)]}`), h('span', {}, new Date(s.createdAt * 1000).toLocaleString('cs')))))),
    h('section', {}, h('h2', {}, 'Jak to probíhá'), course()),
    h('section', {}, h('h2', {}, 'Proč nemusíš věřit nám ani protistraně'), h('ul', { class: 'how' },
      h('li', {}, 'BTC leží v zámku na bitcoinovém řetězci. Otevře ho jen doklad o zaplacení faktury, po lhůtě ten, kdo do něj poslal, nebo oba společně. My k němu klíč nemáme.'),
      h('li', {}, 'Klíče vznikají ve tvém prohlížeči a nikam se neposílají. Zprávy s protistranou jsou zašifrované a klíč k nim je jen v odkazu a kódu výměny, takže je posílej soukromě.'),
      h('li', {}, 'Že jsou BTC opravdu v zámku, si tvůj prohlížeč ověří sám podle důkazu z bloku.'),
      h('li', {}, 'Co o výměně víme my: částku, kdo je na které straně, jestli je zaplacený poplatek, a adresu zámku. Přes nás jde do sítě i transakce, která zámek otevírá, a v ní je vidět adresa, kam BTC jdou. Jako každý web vidíme taky tvoji IP adresu. Zprávy mezi vámi, třeba fakturu, nepřečteme.'),
      h('li', {}, 'Kdyby naše služba uprostřed výměny přestala fungovat, dokončíš ji nebo dostaneš BTC zpět i bez ní, přes veřejné průzkumníky řetězce. Kdyby zmizel i tenhle web, otevřeš zálohu ', h('a', { href: GUIDE, target: '_blank', rel: 'noopener noreferrer' }, 'podle návodu'), ' na svém počítači.'))),
    h('section', {}, h('h2', {}, 'Kolik to stojí'), h('ul', { class: 'how' },
      h('li', {}, 'Poplatek z vyměněné částky zaplatíte oba, každý ', half(), ', nebo ho vezme na sebe jeden z vás, pak je to 0,21 %. Volí se při zakládání a protistrana to vidí, než výměnu přijme.'),
      h('li', {}, 'Síťové poplatky si platí každý sám: on-chain strana poslání do zámku, Lightning strana cestu platby a výběr ze zámku.'),
      h('li', {}, 'Když protistrana BTC nezamkne, zaplacený poplatek ti zůstane jako kredit na další výměnu. Po zamčení se už nevrací, ani když platba neprojde.'))),
    h('section', {}, h('h2', {}, 'Co je dobré vědět'), h('ul', { class: 'how' },
      h('li', {}, 'Služba je nová. Začni malou částkou a vždycky si ulož zálohu, kterou ti stránka nabídne.'),
      h('li', {}, 'Zálohu nikomu neposílej, ani protistraně, ani nám. Kdo ji má, může tě o BTC připravit.'),
      h('li', {}, 'Stránku nech během výměny otevřenou. Obrazovka nezhasne a rozbliká se, až budeš na řadě. Když potřebuješ odejít, zapni si ve výměně upozornění a ozveme se, až budeš na řadě. Kdyby se stránka zavřela, vrať se přes svůj odkaz ve stejném prohlížeči nebo přes zálohu.'),
      needsHomeScreen() && h('li', {}, 'Na iPhonu a iPadu upozornění fungují jen ze stránky na ploše. Než výměnu začneš, dej Sdílet a Přidat na plochu, otevři ji odtud a založ výměnu tam, nebo tam zadej kód od protistrany. Rozdělané výměny se mezi Safari a plochou nepřenášejí.'),
      h('li', {}, 'Zrušit výměnu jde i po zamčení BTC, když s tím souhlasíte oba. Lightning strana to potvrdí na své stránce a BTC se vrátí bez čekání na konec zámku. Poplatek za výměnu se už nevrací a síťový poplatek za vrácení zaplatí on-chain strana.'),
      h('li', {}, 'Dokud Lightning platba visí, zrušit výměnu nejde. Mohla by ještě projít a Lightning strana by přišla o peníze.'),
      h('li', {}, `Kdyby protistrana zmizela, když máš BTC v zámku, vezmeš si je zpět po ${LOCK_BLOCKS} blocích. Číslo bloku uvidíš, než BTC pošleš. Pak stačí otevřít výměnu nebo zálohu a vrácení potvrdit.`))),
    h('section', {}, h('h2', {}, 'Obnovit ze zálohy'), form('Otevřít zálohu', async (data) => {
      const session = memory.restore(await (data.get('file') as File).text());
      go(partOf(session));
    }, backupFile('Soubor swap21-….json', 'file'))));
}

/** Výběr souboru se zálohou. Čte ho jen prohlížeč. */
const backupFile = (label: string, name: string) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), h('input', { type: 'file', name, accept: '.json,application/json', required: true }));

// ── pozvánka pro protistranu ───────────────────────────────────

export function invitation(id: string, key: string, offer: Messages['offer'], taken: boolean, opened: (session: Session) => void, code?: string): HTMLElement {
  if (taken) return h('div', {}, h('h1', {}, 'Tahle výměna už je obsazená'), h('p', {}, 'Odkaz už někdo přijal, nebo je výměna zrušená. Jestli je tvoje, otevři ji ve stejném prohlížeči nebo ze zálohy.'), h('p', {}, h('a', { href: '#' }, 'Založit vlastní výměnu')));
  const role = other(offer.creator);
  const deal = dealOf(offer);
  return h('div', {},
    dive(role, TRAIL[role], 0),
    h('h1', {}, `Nabídka: tvoje ${NAME[role]} za ${NAME[offer.creator]}`),
    board(deal, role),
    h('p', { class: 'note' }, ...feeLine(deal, role)),
    role === 'lightning' && claimCost(deal),
    role === 'lightning'
      ? h('p', {}, 'Potřebuješ Lightning peněženku, která u odeslané platby umí ukázat preimage (doklad o platbě). Než zaplatíš poplatek, najdi si to v detailu některé starší platby.')
      : h('p', {}, `Potřebuješ Lightning peněženku, ve které vystavíš fakturu${confirmationsFor(deal.lockSats) > 1 ? ' s platností aspoň půl dne' : ''}, a on-chain peněženku, ze které hned potom pošleš BTC.`),
    form('Přijmout výměnu', async () => opened(await acceptSwap(id, key, offer, code))));
}

// ── průběh výměny ──────────────────────────────────────────────

const TRAIL: Record<Role, string[]> = { onchain: ['Protistrana', 'Faktura', 'Zámek', 'Platba', 'Hotovo'], lightning: ['Protistrana', 'Poplatek', 'Zámek', 'Platba', 'Výběr'] };
const PLACE: Record<Step, number> = {
  invite: 0, closed: 0, 'await-fee': 1, fee: 1, terms: 1, offer: 1, 'await-terms': 2, 'bad-terms': 2, 'await-agree': 1, agree: 2, stale: 2, backup: 2, lock: 2, 'await-lock': 2, 'await-confirmation': 2,
  'await-payment': 3, pay: 3, resolve: 3, claim: 4, claiming: 4, release: 3, released: 3, return: 3, returning: 3, refund: 3, late: 4, returned: 4, done: 5,
};
const proofField = () => field('Doklad o platbě (preimage)', 'proof', '64 znaků z detailu odeslané platby. Někde se jmenuje „payment proof“ nebo „doklad o platbě“.', { rows: 2 }, 'textarea');
const bolt11 = (text: string, name: string): Child[] => [qr(`lightning:${text}`.toUpperCase(), 'QR kód faktury'), copyable('Lightning faktura', text, name), h('p', {}, h('a', { class: 'button quiet', href: `lightning:${text}` }, 'Otevřít v peněžence'))];
const mempoolLink = (txid: string, text: string) => h('p', {}, h('a', { href: `https://mempool.space/tx/${txid}`, target: '_blank', rel: 'noopener noreferrer' }, text));
const onMempool = (swap: Swap) => swap.seen?.spent && mempoolLink(swap.seen.spent.txid, 'Zobrazit transakci na mempool.space');
/** Platba do zámku, dokud v něm BTC leží. */
const lockOnMempool = (swap: Swap) => swap.seen && mempoolLink(swap.seen.coin.txid, 'Zobrazit zámek na mempool.space');
const waiting = (text: string) => h('p', { class: 'waiting', role: 'status' }, text);
const cancelBox = (swap: Swap, text: string) => h('details', { class: 'cancel' }, h('summary', {}, 'Zrušit výměnu'), h('p', {}, text), form('Zrušit výměnu', () => swap.cancel()));
/** Zrušení po zamčení z pohledu on-chain strany: BTC uvolní jen podpis protistrany. */
const askToCancel = () => h('details', { class: 'cancel' }, h('summary', {}, 'Zrušit výměnu'),
  h('p', {}, 'BTC už jsou v zámku, takže ke zrušení potřebuješ souhlas protistrany. Domluv se s ní, ať na své stránce potvrdí vrácení BTC. Tuhle stránku nech otevřenou, BTC se pak samy pošlou na tvou adresu pro vrácení.'),
  h('p', { class: 'note' }, 'Zaplatíš jen síťový poplatek za vrácení. Poplatek za výměnu se po zamčení nevrací.'));
/** Totéž z pohledu Lightning strany, dokud jí stránka neukázala fakturu. */
const giveBackBox = (swap: Swap) => h('details', { class: 'cancel' }, h('summary', {}, 'Zrušit výměnu a vrátit BTC'),
  h('p', {}, 'Zatím se nic neplatilo, takže výměnu můžeš zrušit. Protistrana dostane BTC hned zpátky a tobě Lightning zůstane. Poplatek za výměnu se po zamčení nevrací.'),
  form('Zrušit výměnu a vrátit BTC', () => swap.giveBack()));
/** Od kterého bloku si on-chain strana může vzít BTC sama. */
const returnLine = (swap: Swap) => swap.returnBlock !== null && h('p', {}, 'Kdyby protistrana přestala reagovat, můžeš si BTC vzít zpátky v bloku ', h('strong', { 'data-name': 'return-block' }, block(swap.returnBlock)),
  swap.seen?.lock.confirmations ? '. Zálohu si do té doby nech.' : '.');
const KEEP_SAFE = 'Zálohu nikomu neposílej, ani protistraně, ani nám. Kdo ji má, může tě o BTC připravit, protistrana hned. Nejlíp jí bude ve správci hesel nebo v jiném zařízení.';
/** Dál to pustí až soubor, který jde přečíst. Stažení, které tiše selhalo, by se jinak poznalo, až když je pozdě. */
const backupBox = (swap: Swap, text: string) => [h('p', {}, text), h('p', { class: 'warning' }, KEEP_SAFE),
  form('Uložit zálohu', () => swap.downloadBackup()),
  form('Zkontrolovat a pokračovat', async (d) => swap.checkBackup(await (d.get('backup') as File).text()), backupFile('Vyber soubor, který se právě uložil', 'backup')),
  h('p', { class: 'note' }, 'Tím se ověří, že se záloha opravdu uložila. Soubor nikam neodejde, přečte ho jen tvůj prohlížeč. Když ho uložit nejde, výměnu zruš a založ novou v jiném prohlížeči.')];
/** Soubor se může ztratit i později, a po zaplacení je v něm navíc doklad. */
const backupAgain = (swap: Swap) => h('details', { class: 'again' }, h('summary', {}, 'Uložit zálohu znovu'), h('p', {}, KEEP_SAFE), form('Stáhnout zálohu', () => swap.downloadBackup()));
const reasons = (why: string[]) => why.map((w) => h('p', { class: 'error' }, sentence(w)));

function feeStep(swap: Swap): Child[] {
  const { session, plan: { deal } } = swap;
  if (session.remote.feePaid) {
    return [h('p', {}, 'Poplatek je zaplacený a tvoje peněženka doklad umí. Teď napiš, kam si nechat poslat BTC ze zámku.'),
      form('Pokračovat', (d) => swap.chooseClaim(d.get('address')), scannable('address', field('Tvoje on-chain adresa', 'address', 'Z vlastní peněženky, ke které máš klíče. Po vložení ji porovnej s peněženkou.')))];
  }
  const credit = memory.credits().find((c) => c.sats >= deal.feeSats);
  const invoice = swap.feeInvoice();
  return [
    h('p', {}, `Zaplať poplatek ${sats(deal.feeSats)} a vlož doklad o platbě. Je to zároveň zkouška: bez dokladu by později nešlo vybrat BTC ze zámku.`),
    credit && [h('p', {}, `Máš kredit ${sats(credit.sats)} z výměny, která se neuskutečnila.`), form('Použít kredit', () => swap.askFee(credit.code))],
    invoice ? [...bolt11(invoice, 'fee-invoice'), form('Ověřit doklad', (d) => swap.proveFee(d.get('proof')), proofField())] : form('Ukázat fakturu na poplatek', () => swap.askFee()),
    h('p', { class: 'note' }, 'Když protistrana BTC nezamkne, zůstane ti poplatek jako kredit na další výměnu. Po zamčení se už nevrací.'),
  ];
}

/** Do kdy platit, když faktura brzy vyprší. */
function soon({ plan: { invoice } }: Swap): string {
  return invoice && invoice.expiresAt * 1000 - Date.now() < 6 * 3_600_000 ? `, nejpozději v ${clock(invoice.expiresAt)}` : '';
}

function payStep(swap: Swap): Child[] {
  const { session, plan: { deal } } = swap;
  if (session.payment === 'not-shown') {
    if (!session.backup) return [...backupBox(swap, 'BTC jsou v zámku a zámek je v pořádku. Než zaplatíš, ulož si zálohu. Kdyby se prohlížeč zavřel, dostaneš se s ní k BTC odkudkoli.'), giveBackBox(swap)];
    return [h('p', {}, `BTC jsou v zámku a zámek je v pořádku. Zaplať teď ${sats(deal.invoiceSats)} přímo protistraně, najednou a z jedné peněženky${soon(swap)}.`), form('Ukázat fakturu', () => swap.showInvoice()), giveBackBox(swap)];
  }
  if (!swap.invoiceShown) {
    return [h('p', {}, `Podívej se do historie peněženky, jestli z ní platba ${sats(deal.invoiceSats)} protistraně už neodešla. Když je zaplacená, vlož doklad a BTC budou tvoje. Podruhé ji neplať.`), ...paidOrNot(swap),
      h('details', { class: 'cancel' }, h('summary', {}, 'Ještě není zaplacená'), h('p', {}, 'Fakturu si nech ukázat, jen když v peněžence žádná taková platba není, ani čekající.'), form('Ukázat fakturu', () => swap.showInvoice()))];
  }
  return [h('p', {}, `Zaplať ${sats(deal.invoiceSats)} přímo protistraně${soon(swap)}. Potom sem vlož doklad o platbě, tím se zámek otevře.`), ...bolt11(session.pinned!.invoice, 'invoice'), ...paidOrNot(swap)];
}
const outcome = (value: string, text: string) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'outcome', value, required: true }), h('span', {}, text));
function paidOrNot(swap: Swap): Child[] {
  return [
    form('Vybrat BTC', (d) => swap.provePayment(d.get('proof')), proofField()),
    h('details', { class: 'cancel' }, h('summary', {}, 'Platba neprošla, zrušit výměnu'),
      h('p', {}, `Vrácení nejde vzít zpátky. Kdyby platba prošla až po něm, přijdeš o celých ${sats(swap.plan.deal.invoiceSats)}. Najdi ji proto nejdřív v historii peněženky.`),
      form('Vrátit BTC protistraně', (d) => swap.confirmFailed(d.get('outcome')),
        h('fieldset', { class: 'outcome' }, h('legend', {}, 'Co ukazuje peněženka?'),
          outcome('none', 'Fakturu nikdo platit nezkoušel.'), outcome('failed', 'Platba selhala, peníze zůstaly v peněžence.'), outcome('pending', 'Platba čeká, visí, nebo výsledek není jasný.')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', required: true }), h('span', {}, 'Tuhle fakturu už nikdy nezaplatím, ani z historie peněženky.')))),
  ];
}

/** Jakou platnost má mít faktura, ať se zámek stihne potvrdit. */
function validity({ plan: { step, deal: { lockSats } } }: Swap): string {
  if (confirmationsFor(lockSats) > 1) return `Platnost jí nastav aspoň na ${Math.ceil(invoiceValidAtLock(lockSats) / 3600) + 1} hodiny, nejlépe na den.`;
  return step === 'await-fee'
    ? 'Platnost jí nastav nejlépe na den. Hodinová stačí, jen když protistrana zaplatí poplatek do pár minut.'
    : 'Obvyklá hodinová platnost stačí, když BTC pošleš do 20 minut. S delší máš větší jistotu, že se zámek stihne potvrdit.';
}
const termsForm = (swap: Swap): Child[] => [
  copyable('Částka faktury v satoshi', String(swap.plan.deal.invoiceSats), 'invoice-sats'),
  form('Pokračovat', (d) => swap.offerTerms(d.get('invoice'), d.get('address')),
    scannable('invoice', field('Lightning faktura', 'invoice', `Začíná na lnbc. LNURL ani lightning adresa tu nestačí. ${validity(swap)}`, { rows: 3 }, 'textarea')),
    scannable('address', field('Adresa pro vrácení BTC', 'address', 'Tvoje on-chain adresa. Použije se jen tehdy, když výměna neproběhne.', { value: swap.session.draft?.returnTo }))),
];

function lockStep(swap: Swap): Child[] {
  const { deal, contract, invoice } = swap.plan;
  const until = Math.min(swap.session.remote.agrees!.at + LOCK_OFFER_WINDOW, invoice!.expiresAt - invoiceValidAtLock(deal.lockSats));
  const uri = `bitcoin:${contract!.address}?amount=${btc(deal.lockSats)}`;
  return [
    h('p', {}, `Pošli do zámku přesně ${sats(deal.lockSats)}, jednou platbou a nejpozději v ${clock(until)}. Sazbu pro těžaře zvol na nejbližší blok, tady na ní nešetři: kdyby se platba nestihla potvrdit, výměna neproběhne a BTC se budou vracet.`),
    returnLine(swap),
    qr(uri, 'QR kód adresy zámku'),
    copyable('Adresa zámku', contract!.address, 'address'),
    copyable('Částka v BTC', btc(deal.lockSats), 'amount'),
    h('p', {}, h('a', { class: 'button quiet', href: uri }, 'Otevřít v peněžence')),
    h('p', { class: 'note' }, 'Neposílej z burzy, výběr odtamtud může trvat i několik hodin.'),
  ];
}

function invite(session: Session): Child[] {
  const link = `${config.service || location.origin}/#${partOf(session)}`;
  return [
    h('p', {}, `Ať si naskenuje QR, zadá kód na ${new URL(link).host}, nebo jí pošli odkaz. Všechno vede na stejnou výměnu. Kdo ji přijme první, stane se protistranou. Předem uvidí částky i to, kdo platí poplatek.`),
    qr(link, 'QR kód s odkazem na výměnu'),
    session.code && copyable('Kód výměny', showCode(session.code), 'code'),
    copyable('Odkaz na výměnu', link, 'link'),
  ];
}

type Made = [title: string, ...body: Child[]];
const STEPS: Record<Step, (swap: Swap) => Made> = {
  invite: (s) => ['Pozvi protistranu', ...invite(s.session),
    waiting('Čekám, až se protistrana připojí.'), cancelBox(s, 'Odkaz přestane platit.')],
  closed: (s) => ['Výměna je zrušená',
    s.session.credit ? h('p', {}, `Poplatek ${sats(s.plan.deal.feeSats)} ti zůstal jako kredit. Nabídne se sám u další výměny v tomhle prohlížeči.`)
      : s.session.role === 'lightning' && s.session.remote.feePaid && form('Vzít si poplatek jako kredit', () => s.cancel()),
    s.session.role === 'onchain' && s.plan.contract && h('p', {}, 'Na adresu zámku už nic neposílej. Jestli platba už odešla, nech stránku otevřenou, protistrana ti ji pomůže vrátit.'),
    h('p', {}, h('a', { href: '#' }, 'Založit novou výměnu'))],

  'await-fee': (s) => s.session.draft
    ? ['Faktura je připravená', h('p', {}, 'Jakmile protistrana zaplatí poplatek, pošle se jí sama. Potom už jen zamkneš BTC.'), waiting('Čekám, až protistrana zaplatí poplatek.'),
      h('button', { type: 'button', class: 'quiet', onclick: () => s.dropDraft() }, 'Vložit jinou fakturu'), cancelBox(s, 'Protistrana dostane poplatek zpátky jako kredit.')]
    : ['Připrav si fakturu', h('p', {}, 'Protistrana se připojila a platí poplatek. Mezitím vystav fakturu přesně na tuhle částku, pak se jí pošle sama:'), ...termsForm(s),
      waiting('Čekám, až protistrana zaplatí poplatek.'), cancelBox(s, 'Protistrana dostane poplatek zpátky jako kredit.')],
  terms: (s) => ['Vlož svou Lightning fakturu', ...reasons(s.plan.why), h('p', {}, 'Vystav fakturu přesně na tuhle částku:'), ...termsForm(s)],
  offer: () => ['Posílám fakturu protistraně', waiting('Poplatek je zaplacený, předávám připravenou fakturu.')],
  'await-agree': (s) => ['Protistrana kontroluje fakturu', waiting('Její prohlížeč si skládá stejný zámek jako tvůj. Když je otevřený, trvá to pár vteřin.'), cancelBox(s, 'Protistrana dostane poplatek zpátky jako kredit.')],
  backup: (s) => ['Ulož si zálohu', ...backupBox(s, 'Je v ní klíč, kterým si BTC vezmeš zpátky, kdyby protistrana zmizela. Bez zálohy a bez tohohle prohlížeče by zůstaly v zámku.'), cancelBox(s, 'Zatím od tebe nic neodešlo. Protistrana dostane poplatek zpátky jako kredit.')],
  lock: (s) => ['Zamkni BTC', ...lockStep(s)],
  stale: (s) => ['Na adresu už nic neposílej', ...reasons(s.plan.why), h('p', {}, 'Jestli platba už odešla, nech stránku otevřenou: jakmile se objeví, výměna může pokračovat, nebo ji protistrana vrátí.'), cancelBox(s, 'Zruš ji jen v případě, že od tebe nic neodešlo.')],
  'await-payment': (s) => ['Protistrana platí fakturu',
    h('p', {}, `Zámek je potvrzený. Až ti v Lightning peněžence přistane ${sats(s.plan.deal.invoiceSats)}, máš hotovo.`),
    waiting('Čekám na platbu.'), lockOnMempool(s),
    returnLine(s), askToCancel()],
  return: () => ['BTC se ti vracejí', waiting('Protistrana s vrácením souhlasila, posílám transakci.')],
  returning: (s) => ['BTC se ti vracejí', waiting('Transakce je odeslaná a čeká na potvrzení.'), onMempool(s)],
  refund: (s) => ['Vezmi si BTC zpátky', h('p', {}, 'Lhůta uplynula. Udělej to hned, ale jen pokud ti Lightning platba nepřišla.'), lockOnMempool(s), s.session.sent ? waiting('Transakce je odeslaná.') : form('Vrátit BTC na moji adresu', () => s.takeBack())],

  fee: (s) => [s.session.remote.feePaid ? 'Kam poslat BTC?' : 'Zaplať poplatek', ...feeStep(s), cancelBox(s, s.session.remote.feePaid ? 'Poplatek ti zůstane jako kredit.' : 'Zatím se nic neplatilo.')],
  'await-terms': (s) => ['Protistrana chystá fakturu', waiting('Čekám, až ji vloží. Tvůj prohlížeč ji pak zkontroluje.'), cancelBox(s, 'Poplatek ti zůstane jako kredit.')],
  'bad-terms': (s) => ['Faktura protistrany nevyhovuje', ...reasons(s.plan.why), waiting('Čekám na novou.'), cancelBox(s, 'Poplatek ti zůstane jako kredit.')],
  agree: () => ['Kontroluji fakturu', waiting('Skládám zámek a porovnávám ho s protistranou.')],
  'await-lock': (s) => ['Protistrana zamyká BTC', h('p', {}, 'Nic neplať, dokud tě k tomu stránka nevyzve.'), waiting('Čekám, až se platba objeví na řetězci.'), cancelBox(s, 'Jde to až hodinu po kontrole faktury, protistrana teď může posílat BTC. Poplatek ti zůstane jako kredit.')],
  'await-confirmation': (s) => ['BTC jsou na cestě do zámku',
    waiting(`Potvrzení: ${s.seen!.lock.confirmations} z ${confirmationsFor(s.plan.deal.lockSats)}. Jeden blok trvá v průměru deset minut.`), lockOnMempool(s),
    s.session.role === 'lightning' ? [h('p', {}, 'Nic zatím neplať.'), s.session.payment === 'not-shown' && giveBackBox(s)] : [returnLine(s), askToCancel()]],
  pay: (s) => [s.session.payment === 'not-shown' || s.invoiceShown ? 'Zaplať fakturu protistrany' : 'Je faktura už zaplacená?', lockOnMempool(s), ...payStep(s)],
  resolve: (s) => ['Jak dopadla tvoje platba?', ...reasons(s.plan.why), h('p', {}, 'Fakturu teď už neplať. Pokud už zaplacená je, vlož doklad a BTC budou tvoje.'), lockOnMempool(s), ...paidOrNot(s)],
  claim: () => ['Vybírám BTC ze zámku', h('p', {}, 'Doklad souhlasí. Nech stránku otevřenou, dokud se transakce nepotvrdí.'), waiting('Posílám transakci do sítě.')],
  claiming: (s) => ['BTC jsou na cestě k tobě', copyable('Transakce', s.seen!.spent!.txid, 'txid'), onMempool(s), waiting('Čekám na první potvrzení. Stránku do té doby nezavírej.'),
    h('details', {}, h('summary', {}, 'Trvá to dlouho'), h('p', {}, `Teď platíš ${String(s.session.sent?.feeRate ?? '?').replace('.', ',')} sat/vB. Transakci jde nahradit dražší, rozdíl se odečte z tvých BTC.`), form('Zrychlit', () => s.speedUp()),
      !s.inEmergency && [h('p', {}, 'Transakci můžeš poslat i přes veřejné průzkumníky, kdyby ji naše služba nepředala dál.'), h('button', { type: 'button', class: 'quiet', onclick: () => s.useExplorers() }, 'Poslat i přes veřejné průzkumníky')])],
  release: (s) => ['Vracím BTC protistraně', h('p', {}, 'Fakturu už neplať, ani z historie peněženky.'), waiting(s.seen?.lock.confirmations ? 'Podepisuji souhlas s vrácením.' : 'Až se platba do zámku potvrdí, podepíšu souhlas s vrácením. Stránku nech otevřenou.')],
  released: () => ['BTC se vracejí protistraně', h('p', {}, 'Výměna neproběhla a z tvých peněz nic neodešlo. Fakturu už neplať, ani z historie peněženky.')],
  late: () => ['BTC si vzala zpátky protistrana', h('p', {}, 'Lhůta vypršela dřív, než se tvůj výběr potvrdil. Výměna tím skončila a vrátit ji nejde.')],
  returned: (s) => ['Výměna neproběhla', h('p', {}, s.session.role === 'onchain' ? 'BTC máš zpátky na své adrese.' : 'BTC se vrátily protistraně. Fakturu už neplať, ani z historie peněženky.'), onMempool(s), h('p', {}, h('a', { href: '#' }, 'Založit novou výměnu'))],
  done: (s) => [s.session.role === 'onchain' ? 'Hotovo, jsi na hladině' : 'Hotovo, zámek je otevřený', h('p', {}, s.session.role === 'onchain' ? `Protistrana zaplatila a otevřela zámek. V Lightning peněžence máš ${sats(s.plan.deal.invoiceSats)}.` : 'BTC ze zámku jsou na tvé adrese.'),
    s.session.role === 'lightning' && copyable('Transakce', s.seen!.spent!.txid, 'txid'), onMempool(s), h('p', {}, h('a', { href: '#' }, 'Založit další výměnu'))],
};

/** Podle tohohle se pozná, jestli je co překreslit. Rozepsaný formulář se jinak nechává být. */
export const keyOf = ({ plan, session, seen, returnBlock, invoiceShown }: Swap): string =>
  JSON.stringify([plan.step, plan.why, session.payment, invoiceShown, session.backup, session.remote.feePaid, session.draft?.invoice, session.fees?.[0], session.credit, session.sent?.txid, seen?.spent, seen?.coin.txid,
    // Počet potvrzení mění jen kroky, které ho ukazují. Jinde by každý blok smazal rozepsaný doklad.
    COUNTS.has(plan.step) && seen?.lock.confirmations, plan.step === 'release' && !!seen?.lock.confirmations,
    // Před potvrzením se blok vrácení posouvá s každým novým blokem.
    SHOWS_RETURN.has(plan.step) && returnBlock]);
const COUNTS = new Set<Step>(['await-confirmation']);
const SHOWS_RETURN = new Set<Step>(['lock', 'await-confirmation', 'await-payment']);
/** Potíže na pozadí se vypisují zvlášť, ze stejného důvodu. */
export function showTrouble(page: HTMLElement, swap: Swap): void {
  const { trouble } = swap;
  const line = page.querySelector<HTMLElement>('.trouble');
  if (!line) return;
  line.hidden = !trouble;
  line.textContent = trouble && nbsp(`${sentence(trouble)} Zkouším to dál.`);
  page.querySelector<HTMLElement>('.emergency')!.hidden = !swap.blind || swap.inEmergency;
}
/** Kroky, ve kterých už Lightning strana mohla zaplatit a BTC ještě nemá. */
const DEADLINE = new Set<Step>(['pay', 'resolve', 'claim', 'claiming']);
/** Zhruba kolik času je v tolika blocích. */
function roughly(blocks: number): string {
  const [count, few, many] = blocks >= 2 * CLAIM_MARGIN ? [Math.floor(blocks / 144), 'dny', 'dní'] as const : [Math.floor(blocks / 6), 'hodiny', 'hodin'] as const;
  return count < 2 ? 'méně než dvě hodiny' : `asi ${count}\u00a0${count < 5 ? few : many}`;
}
/** Do kdy musí být vybráno. Zbývající čas se mění s každým blokem, proto se vypisuje na místě a nic nepřekresluje. */
export function showDeadline(page: HTMLElement, { plan, left, returnBlock }: Swap): void {
  const line = page.querySelector<HTMLElement>('.deadline');
  if (!line) return;
  line.hidden = left === null || returnBlock === null || !DEADLINE.has(plan.step);
  if (line.hidden) return;
  line.classList.toggle('error', left! < 2 * CLAIM_MARGIN);
  line.textContent = nbsp(left
    ? `Výběr BTC se musí potvrdit před blokem ${block(returnBlock!)}, to je za ${roughly(left)}. Potom si je může vzít zpátky protistrana, i když je faktura zaplacená.`
    : 'Doba zámku uplynula a protistrana si BTC může kdykoli vzít zpátky. Jestli je faktura zaplacená, vyber je hned.');
}
/** Nouzová cesta k řetězci, aby výběr ani vrácení nikdy nezávisely jen na nás. */
const emergency = (swap: Swap) => h('div', { class: 'emergency', hidden: true },
  h('p', {}, 'Naše služba teď nemůže přečíst řetězec. Pokud nechceš čekat, můžeš přejít na veřejné průzkumníky (blockstream.info, mempool.space, mempool.guide). Uvidí tvoji IP adresu a adresu zámku.'),
  h('button', { type: 'button', class: 'quiet', onclick: () => swap.useExplorers() }, 'Použít veřejné průzkumníky'));

/** Kroky, po kterých už na nikoho nic nečeká. */
const OVER = new Set<Step>(['closed', 'done', 'returned', 'released', 'late']);
export const isOver = ({ plan }: Swap): boolean => OVER.has(plan.step);
/** Kroky, ve kterých má něco udělat uživatel, ne protistrana ani síť. */
const TURN = new Set<Step>(['fee', 'await-fee', 'terms', 'stale', 'backup', 'lock', 'pay', 'resolve', 'refund', 'closed']);
export const isTurn = ({ plan, session }: Swap): boolean => TURN.has(plan.step) && !(plan.step === 'await-fee' && session.draft);
type Notice = 'over' | 'on' | 'home' | 'stay' | 'offer';
const noticeOf = (swap: Swap): Notice => (isOver(swap) ? 'over' : swap.session.notify && mayNotify() ? 'on' : needsHomeScreen() ? 'home' : !canNotify() ? 'stay' : 'offer');
const stay = () => `Nech stránku otevřenou.${canStayAwake() ? ' Obrazovka nezhasne' : ' Nenech obrazovku zhasnout'} a rozbliká se, až budeš na řadě.`;
const NOTICE: Record<Notice, (swap: Swap) => Child> = {
  over: () => null,
  on: () => h('p', { class: 'note' }, 'Upozornění máš zapnutá. Klidně odejdi, ozveme se, až budeš na řadě.'),
  home: () => h('p', { class: 'note' }, `${stay()} Upozornění umí iPhone jen u stránky přidané na plochu.`),
  stay: () => h('p', { class: 'note' }, stay()),
  offer: (swap) => {
    const node = form('Zapnout upozornění', () => swap.enableNotices(), h('p', {}, 'Nemusíš tu čekat. Zapni si upozornění a ozveme se, až budeš na řadě.'));
    node.querySelector('button')!.className = 'quiet';
    return node;
  },
};
/** Nabídka upozornění se mění na místě: překreslit kvůli ní celý krok by smazalo rozepsaný formulář. */
export function showNotice(page: HTMLElement, swap: Swap): void {
  const box = page.querySelector<HTMLElement>('.notice');
  const kind = noticeOf(swap);
  if (!box || box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  box.replaceChildren(...[NOTICE[kind](swap)].filter((node) => node instanceof Node));
}

export function progress(swap: Swap): { title: string; node: HTMLElement } {
  const { plan, session } = swap;
  const [title, ...body] = STEPS[plan.step](swap);
  return { title, node: h('div', { 'data-step': plan.step },
    dive(session.role, TRAIL[session.role], PLACE[plan.step]),
    h('h1', {}, title),
    h('p', { class: 'trouble', role: 'status', hidden: true }),
    emergency(swap),
    session.role === 'lightning' && h('p', { class: 'deadline', 'data-name': 'deadline', hidden: true }),
    h('div', { class: 'card' }, ...body),
    h('div', { class: 'notice' }),
    session.backup && !isOver(swap) && backupAgain(swap),
    h('aside', {}, board(plan.deal, session.role), h('p', { class: 'note' }, ...feeLine(plan.deal, session.role)))) };
}
export const message = (title: string, text: string): HTMLElement => h('div', {}, h('h1', {}, title), h('p', {}, text), h('p', {}, h('a', { href: '#' }, 'Zpátky na začátek')));
