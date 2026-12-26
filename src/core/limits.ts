// Lhůty v blocích. Drží pohromadě: součet tří dílů musí dát celou dobu zámku.
//
// Proč tak dlouho: Lightning platba může viset, dokud nevyprší její zámek, a po celou tu dobu smí příjemce
// ukázat tajemství. Kdyby on-chain zámek vypršel dřív, mohl by si příjemce nechat obojí.

/** Do kdy po potvrzení zámku smí Lightning strana začít platit. */
export const START_WINDOW = 36;
/** Totéž v čase, s dvojnásobnou rezervou na pomalé bloky. Víc než dalších 36 bloků se do ní nevejde ani v rychlých dnech. */
export const START_SECONDS = 12 * 3600;
/**
 * Jak dlouho může viset celá platba, včetně uzlů uprostřed trasy. Tu vybírá peněženka plátce a my ji neznáme, takže platí
 * její strop: LND, CLN a Eclair 2016, LDK 1008. Víc než 2016 nepředají ani běžné uzly na trase.
 */
export const LONGEST_PAYMENT = 2016;
/** Co musí zbýt na výběr BTC, i když tajemství přijde v poslední chvíli. */
export const CLAIM_MARGIN = 144;

/** Doba zámku: teprve potom si může on-chain strana vzít BTC zpět sama. */
export const LOCK_BLOCKS = START_WINDOW + LONGEST_PAYMENT + CLAIM_MARGIN;

/** Nejdelší zdržení, o které si smí říct sama faktura (konec cesty + nápovědy trasy). Phoenix potřebuje 288. */
export const MAX_INVOICE_DELAY = 396;

/**
 * Kolik potvrzení musí zámek mít, než se smí platit. Podvrhnout jedno stojí přes půl BTC (viz easiestBlock), tři tedy
 * přes 1,5 BTC. Víc než tři se nechce ani u velkých částek, čekání by bylo dlouhé.
 */
export const confirmationsFor = (sats: bigint): number => (sats <= 1_000_000n ? 1 : sats <= 5_000_000n ? 2 : 3);

/**
 * Jak dlouho musí faktura ještě platit ve chvíli, kdy se podle ní zamyká, aby se zámek stihl potvrdit. U jednoho
 * potvrzení to vychází na běžnou hodinovou fakturu: zbývá 20 minut na poslání a blok do dalších 35 přijde v 97 %.
 * Když nepřijde, neplatí se a BTC se vrátí se souhlasem obou.
 */
export const invoiceValidAtLock = (sats: bigint): number => [40, 120, 180][confirmationsFor(sats) - 1]! * 60;
/** O kolik déle musí platit faktura připravená předem: tolik času pak má on-chain strana na zálohu a poslání BTC. */
export const DRAFT_SPARE = 15 * 60;
/** Totéž ve chvíli, kdy se platí. */
export const INVOICE_VALID_AT_PAY = 5 * 60;
/** Jak dlouho po souhlasu Lightning strany smí on-chain strana poslat BTC (sekundy). Potom už Lightning strana nemusí čekat. */
export const LOCK_OFFER_WINDOW = 3600;
/** Jak dlouho po souhlasu brání zrušení platba, která v síti čeká na potvrzení (sekundy). */
export const LOCK_COMING_WINDOW = 24 * 3600;
