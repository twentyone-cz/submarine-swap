// Co server ví: částku, role, zda je zaplacený poplatek, zašifrované zprávy a do potvrzení skript zámku. Žádné klíče ani IP.
// Kdo si zapne upozornění, od toho má navíc adresu jeho prohlížeče u doručovací služby.
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dealOf } from '../core/deal.ts';
import { LOCK_OFFER_WINDOW } from '../core/limits.ts';
import { AUTHOR, type Kind, other, type Role } from '../core/messages.ts';

export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const secret = () => randomBytes(24).toString('base64url');
/** Každý zámek jde vrátit zhruba po 15 dnech, měsíc tedy stačí s rezervou. */
const KEEP = 30 * 86_400;

interface Row {
  id: string; created_at: number; lock_sats: number; creator_role: Role; creator: string; guest: string | null;
  fee_sats: number; fee_paid: number; locked: number; closed: number; credited: number;
}

export class Store {
  readonly #db: DatabaseSync;
  readonly now: () => number;
  constructor(file: string, now: () => number) {
    this.now = now;
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS swaps (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, lock_sats INTEGER NOT NULL, creator_role TEXT NOT NULL,
        creator TEXT NOT NULL, guest TEXT, fee_sats INTEGER NOT NULL, fee_paid INTEGER NOT NULL DEFAULT 0,
        locked INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0, credited INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS messages (swap TEXT NOT NULL REFERENCES swaps ON DELETE CASCADE, kind TEXT NOT NULL, box TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (swap, kind)) STRICT;
      CREATE TABLE IF NOT EXISTS fees (hash TEXT PRIMARY KEY, swap TEXT NOT NULL REFERENCES swaps ON DELETE CASCADE, invoice TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS credits (code TEXT PRIMARY KEY, sats INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS watchers (swap TEXT NOT NULL REFERENCES swaps ON DELETE CASCADE, role TEXT NOT NULL, address TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (swap, role, address)) STRICT;
      CREATE TABLE IF NOT EXISTS locks (swap TEXT PRIMARY KEY REFERENCES swaps ON DELETE CASCADE, script TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS reminders (swap TEXT PRIMARY KEY REFERENCES swaps ON DELETE CASCADE, locked_at INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0) STRICT;
      DROP TABLE IF EXISTS awaited;
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`);
  }
  close = () => this.#db.close();
  clean = () => this.#db.prepare('DELETE FROM swaps WHERE created_at < ?').run(this.now() - KEEP);

  row(id: string): Row {
    const row = this.#db.prepare('SELECT * FROM swaps WHERE id = ?').get(id) as unknown as Row | undefined;
    if (!row) throw new Refused(404, 'tahle výměna neexistuje nebo už byla smazaná');
    return row;
  }
  /** Role toho, kdo se prokázal klíčem. */
  role(row: Row, token: string): Role {
    const mark = sha(token);
    if (mark === row.creator) return row.creator_role;
    if (row.guest && mark === row.guest) return other(row.creator_role);
    throw new Refused(403, 'k téhle výměně nemáš přístup');
  }

  create(id: string, lockSats: number, creatorRole: Role, offer: string): string {
    let fee: number;
    try {
      fee = Number(dealOf({ lockSats: BigInt(lockSats), payer: 'both' }).feeSats);
    } catch (error) {
      throw new Refused(400, (error as Error).message);
    }
    const token = secret();
    const { changes } = this.#db.prepare('INSERT OR IGNORE INTO swaps (id, created_at, lock_sats, creator_role, creator, fee_sats) VALUES (?, ?, ?, ?, ?, ?)').run(id, this.now(), lockSats, creatorRole, sha(token), fee);
    if (!changes) throw new Refused(409, 'výměna už existuje');
    this.#write(id, 'offer', offer);
    return token;
  }
  join(id: string): string {
    this.row(id);
    const token = secret();
    const { changes } = this.#db.prepare('UPDATE swaps SET guest = ? WHERE id = ? AND guest IS NULL AND closed = 0').run(sha(token), id);
    if (!changes) throw new Refused(409, 'tuhle výměnu už někdo přijal nebo je zrušená');
    return token;
  }
  view(id: string) {
    const row = this.row(id);
    const messages = this.#db.prepare('SELECT kind, box FROM messages WHERE swap = ?').all(id) as { kind: string; box: string }[];
    return { joined: row.guest !== null, closed: !!row.closed, feePaid: !!row.fee_paid, messages: Object.fromEntries(messages.map((m) => [m.kind, m.box])) };
  }
  #write = (id: string, kind: Kind, box: string) =>
    this.#db.prepare('INSERT INTO messages (swap, kind, box, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET box = excluded.box, at = excluded.at').run(id, kind, box, this.now());
  #sentAt = (id: string, kind: Kind) => (this.#db.prepare('SELECT at FROM messages WHERE swap = ? AND kind = ?').get(id, kind) as { at: number } | undefined)?.at;

  has = (id: string, kind: Kind): boolean => this.#sentAt(id, kind) !== undefined;

  /**
   * Zprávu smí poslat jen její autor a jen jednou. Výjimka: fakturu jde vyměnit, dokud s ní druhá strana nesouhlasila.
   * S fakturou i se souhlasem jde skript zámku. Musí být stejný: jedna strana sama by mohla ukázat na cizí peníze,
   * druhá na prázdnou adresu.
   */
  message(id: string, token: string, kind: Kind, box: string, script?: string): void {
    const row = this.row(id);
    if (this.role(row, token) !== AUTHOR[kind]) throw new Refused(403, 'tuhle zprávu posílá druhá strana');
    if (kind !== 'returns' && row.closed) throw new Refused(409, 'výměna je zrušená');
    if (!row.fee_paid) throw new Refused(409, 'poplatek ještě není zaplacený');
    const again = kind === 'terms' && this.#sentAt(id, 'agrees') === undefined;
    if (this.#sentAt(id, kind) !== undefined && !again) throw new Refused(409, 'tahle zpráva už odešla');
    if (kind === 'agrees' && this.#sentAt(id, 'terms') === undefined) throw new Refused(409, 'ještě není s čím souhlasit');
    if (kind === 'terms' || kind === 'agrees') {
      if (!script) throw new Refused(400, 'stránka je zastaralá, načti ji znovu');
      if (kind === 'terms') this.#db.prepare('INSERT INTO locks (swap, script) VALUES (?, ?) ON CONFLICT DO UPDATE SET script = excluded.script').run(id, script);
      else if (!this.#db.prepare('SELECT 1 FROM locks WHERE swap = ? AND script = ?').get(id, script)) throw new Refused(409, 'faktura se mezitím změnila, kontroluje se nová');
    }
    if (kind === 'returns') this.#db.prepare('DELETE FROM reminders WHERE swap = ?').run(id);
    this.#write(id, kind, box);
  }

  /** Lightning strana chce platit. Vrátí ještě platnou fakturu, pokud už jednu má. */
  feeDue(id: string, token: string): { sats: number; paid: boolean; invoice?: string } {
    const row = this.row(id);
    if (this.role(row, token) !== 'lightning') throw new Refused(403, 'poplatek platí Lightning strana');
    if (row.closed) throw new Refused(409, 'výměna je zrušená');
    if (!row.guest) throw new Refused(409, 'protistrana se ještě nepřipojila');
    const open = this.#db.prepare('SELECT invoice FROM fees WHERE swap = ? AND expires_at > ? ORDER BY expires_at DESC').get(id, this.now() + 300) as { invoice: string } | undefined;
    return { sats: row.fee_sats, paid: !!row.fee_paid, ...(open && { invoice: open.invoice }) };
  }
  feeIssued = (id: string, hash: string, invoice: string, expiresAt: number) =>
    this.#db.prepare('INSERT INTO fees (hash, swap, invoice, expires_at) VALUES (?, ?, ?, ?)').run(hash, id, invoice, expiresAt);
  /** Doklad k libovolné faktuře, kterou jsme k téhle výměně vystavili. Zfalšovat nejde, je to tajemství k hashi. */
  feeProved(id: string, token: string, proof: string): void {
    if (this.role(this.row(id), token) !== 'lightning') throw new Refused(403, 'poplatek platí Lightning strana');
    const hash = createHash('sha256').update(Buffer.from(proof, 'hex')).digest('hex');
    if (!this.#db.prepare('SELECT 1 FROM fees WHERE hash = ? AND swap = ?').get(hash, id)) throw new Refused(400, 'doklad k faktuře nepatří');
    this.#db.prepare('UPDATE swaps SET fee_paid = 1 WHERE id = ?').run(id);
  }
  payByCredit(id: string, token: string, code: string): void {
    const due = this.feeDue(id, token);
    if (due.paid) return;
    const { changes } = this.#db.prepare('UPDATE credits SET used = 1 WHERE code = ? AND used = 0 AND sats >= ?').run(sha(code), due.sats);
    if (!changes) throw new Refused(400, 'kredit na tenhle poplatek nestačí nebo už byl použitý');
    this.#db.prepare('UPDATE swaps SET fee_paid = 1 WHERE id = ?').run(id);
  }

  /** Zámek, na kterém se strany shodly a server si ho ještě neověřil. */
  lock(id: string): { script: string; sats: bigint; agreedAt: number } | undefined {
    const agreedAt = this.#sentAt(id, 'agrees');
    const found = this.#db.prepare('SELECT script, lock_sats FROM locks JOIN swaps ON id = swap WHERE swap = ?').get(id) as { script: string; lock_sats: number } | undefined;
    return found && agreedAt !== undefined ? { script: found.script, sats: BigInt(found.lock_sats), agreedAt } : undefined;
  }
  /** BTC jsou podle řetězce v zámku: poplatek je tím spotřebovaný. */
  locked = (id: string) => this.#db.prepare('UPDATE swaps SET locked = 1 WHERE id = ? AND credited = 0').run(id);
  /** Zámek má dost potvrzení, jeho skript už není k čemu. Vrátí false, když to mezitím zapsal někdo jiný. */
  settled(id: string): boolean {
    this.locked(id);
    if (!this.#db.prepare('DELETE FROM locks WHERE swap = ?').run(id).changes) return false;
    this.#db.prepare('INSERT OR IGNORE INTO reminders (swap, locked_at) VALUES (?, ?)').run(id, this.now());
    return true;
  }
  /** Zruší výměnu, dokud není zamčeno. Zaplacený poplatek se Lightning straně vrátí jako kredit. */
  cancel(id: string, token: string): { credit?: string } {
    const row = this.row(id);
    const role = this.role(row, token);
    if (row.locked) throw new Refused(409, 'BTC už jsou zamčené, výměnu teď zrušit nejde');
    const agreedAt = this.#sentAt(id, 'agrees');
    if (role === 'lightning' && !row.closed && agreedAt !== undefined && this.now() < agreedAt + LOCK_OFFER_WINDOW)
      throw new Refused(409, 'protistrana teď může posílat BTC, zrušit půjde do hodiny od tvého souhlasu');
    this.#db.prepare('UPDATE swaps SET closed = 1 WHERE id = ?').run(id);
    if (role !== 'lightning' || !row.fee_paid || row.credited) return {};
    const credit = secret();
    this.#db.prepare('UPDATE swaps SET credited = 1 WHERE id = ?').run(id);
    this.#db.prepare('INSERT INTO credits (code, sats) VALUES (?, ?)').run(sha(credit), row.fee_sats);
    this.#db.prepare('DELETE FROM locks WHERE swap = ?').run(id);
    return { credit };
  }

  // ── upozornění ────────────────────────────────────────────────

  /** Nastavení, které si server při prvním startu vymyslí sám a pak ho drží. */
  setting(name: string, make: () => string): string {
    this.#db.prepare('INSERT OR IGNORE INTO settings (name, value) VALUES (?, ?)').run(name, make());
    return (this.#db.prepare('SELECT value FROM settings WHERE name = ?').get(name) as { value: string }).value;
  }
  /** Nejvýš tři zařízení na stranu, starší vypadnou. */
  watch(id: string, token: string, address: string): void {
    const role = this.role(this.row(id), token);
    this.#db.prepare('INSERT INTO watchers (swap, role, address, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at').run(id, role, address, this.now());
    this.#db.prepare('DELETE FROM watchers WHERE swap = ? AND role = ? AND address NOT IN (SELECT address FROM watchers WHERE swap = ? AND role = ? ORDER BY at DESC, rowid DESC LIMIT 3)').run(id, role, id, role);
  }
  /** Strana skončila a volat už ji není proč. */
  quiet(id: string, token: string): void {
    const role = this.role(this.row(id), token);
    this.#db.prepare('DELETE FROM watchers WHERE swap = ? AND role = ?').run(id, role);
    if (role === 'lightning') this.#db.prepare('DELETE FROM reminders WHERE swap = ?').run(id);
  }
  /**
   * Výměny, kde je zamčeno a Lightning strana nedala vědět, že skončila. `after`: po kolika sekundách od zámku připomínat.
   * Každá připomínka se vydá jednou, a když jich server zmešká víc, jen ta poslední.
   */
  overdue(after: readonly number[]): string[] {
    const rows = this.#db.prepare('SELECT swap, locked_at, sent FROM reminders').all() as { swap: string; locked_at: number; sent: number }[];
    return rows.flatMap(({ swap, locked_at, sent }) => {
      const due = after.filter((seconds) => this.now() >= locked_at + seconds).length;
      if (due <= sent) return [];
      this.#db.prepare('UPDATE reminders SET sent = ? WHERE swap = ?').run(due, swap);
      return [swap];
    });
  }
  watchers = (id: string, role: Role): string[] => (this.#db.prepare('SELECT address FROM watchers WHERE swap = ? AND role = ?').all(id, role) as { address: string }[]).map(({ address }) => address);
  unwatch = (address: string) => this.#db.prepare('DELETE FROM watchers WHERE address = ?').run(address);
  /** Výměny, kde Lightning strana čeká na zámek a chce o něm vědět. */
  awaited = (): string[] =>
    (this.#db.prepare("SELECT id FROM swaps JOIN locks ON locks.swap = id JOIN messages ON messages.swap = id AND kind = 'agrees' WHERE closed = 0 AND created_at > ? AND EXISTS (SELECT 1 FROM watchers WHERE watchers.swap = id AND role = 'lightning')")
      .all(this.now() - 3 * 86_400) as { id: string }[]).map(({ id }) => id);
}
