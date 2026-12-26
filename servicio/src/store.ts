// Copia local de los buzones (los últimos 90 días), en SQLite con búsqueda de texto completo.
// Vive en <cache>/mail.db: se puede borrar sin perder nada, la sincronización la vuelve a llenar. Si cambia el
// esquema (SCHEMA_VERSION), se borra y se vuelve a bajar.
//
// Los identificadores de correo que da son los mismos que los del MCP (encodeId: cuenta, carpeta, UIDVALIDITY
// y UID), así que la PWA, el MCP y «Abrir en twb» hablan del mismo correo con el mismo id.
//
// Hilos: cada correo lleva un thread_id. En Gmail, su X-GM-THRID; en las demás, el del correo al que responde (si
// ya está en la copia) o, si no, la raíz de References. Cuando llega un correo del que otros ya colgaban (porque se
// bajaron antes, de más reciente a más antiguo), esos pasan a su hilo.

import Database from "better-sqlite3";
import { toText } from "./html.js";
import { encodeId, type MessageRef } from "./messages.js";
import { foldReactions, outlookReaction, reactionText, type Reaction } from "./reactions.js";

const SCHEMA_VERSION = 4;

export type PgpKind = "signed" | "encrypted";

export interface Address {
  name: string;
  address: string;
}

export interface PartRef {
  part: string;
  filename: string;
  contentType: string;
  size: number;
  cid?: string;
}

export interface Contact {
  address: string;
  name: string;
  score: number;
  last: number;
}

export interface StoredMessage {
  account: string;
  folder: string;
  uidValidity: string;
  uid: number;
  messageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  /** X-GM-THRID de Gmail, al bajarlo. */
  gmThreadId?: string | null;
  /** Lo pone la copia al guardar. */
  threadId?: string;
  date: number;
  from: Address | null;
  to: Address[];
  cc: Address[];
  subject: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  labels: string[];
  size: number;
  snippet: string;
  bodyText: string;
  bodyHtml: string | null;
  attachments: PartRef[];
  inline: PartRef[];
  /** Correo PGP/MIME o inline: «signed» o «encrypted». */
  pgp?: PgpKind | null;
  /** El correo es una reacción de Gmail o de Outlook a otro. */
  reaction?: Reaction | null;
}

export interface FlagState {
  uid: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  labels: string[];
}

export interface FolderState {
  account: string;
  path: string;
  specialUse: string | null;
  uidValidity: string | null;
  lastSync: number | null;
}

export interface Pin {
  account: string;
  messageId: string;
}

/** Una conversación pospuesta (ver snooze.ts), por el Message-ID de uno de sus correos. */
export interface Snooze {
  account: string;
  messageId: string;
  /** Cuándo vuelve, o cuándo ha vuelto. */
  at: number;
  /** La fecha del último correo que tenía al posponerla: uno posterior la devuelve antes. */
  last: number;
  /** Ya ha vuelto a la bandeja: está arriba hasta que se lea. */
  back: boolean;
  /** false: ha vuelto, pero aún no se ha marcado como no leída (que esté leída no dice nada). */
  marked?: boolean;
}

/** Cuántos correos hay sin leer (folders, views, labels) y en total (totalFolders, totals, totalLabels). */
export interface AccountCounts {
  folders: Record<string, number>;
  views: Partial<Record<View, number>>;
  labels: Record<string, number>;
  totalFolders: Record<string, number>;
  totals: Partial<Record<View, number>>;
  totalLabels: Record<string, number>;
}

/** Vistas que reúnen la misma carpeta de todas las cuentas. En Gmail, las que son etiquetas de \All. */
export const VIEWS = {
  inbox: { special: "\\Inbox", label: "\\Inbox" },
  sent: { special: "\\Sent", label: "\\Sent" },
  drafts: { special: "\\Drafts", label: "\\Draft" },
  archive: { special: "\\Archive", label: null },
  trash: { special: "\\Trash", label: null },
  junk: { special: "\\Junk", label: null },
  flagged: { special: null, label: null },
  // Lo de la bandeja de entrada que está pospuesto, que en ella no sale.
  snoozed: { special: "\\Inbox", label: "\\Inbox" },
} as const;
export type View = keyof typeof VIEWS;

export type Sort = "date" | "from" | "subject";

export interface ListQuery {
  account?: string;
  view?: View;
  /** Ruta de una carpeta concreta (con account). */
  folder?: string;
  /** Etiqueta de Gmail (con account). */
  label?: string;
  /** Búsqueda de texto completo; entiende de:, para:, asunto: y tiene:adjuntos. */
  q?: string;
  unread?: boolean;
  flagged?: boolean;
  attachments?: boolean;
  /** Dirigidos a la dirección de la cuenta (en Para). */
  toMe?: boolean;
  /** Con una mención (@Nombre) a la dirección de la cuenta. */
  mentions?: boolean;
  /** Direcciones de cada cuenta, para toMe y mentions. */
  me?: Record<string, string>;
  /** Agrupa en conversaciones (por defecto, sí). */
  threads?: boolean;
  sort?: Sort;
  ascending?: boolean;
  offset?: number;
  limit?: number;
}

export interface MessageSummary {
  id: string;
  account: string;
  folder: string;
  date: string;
  from: Address | null;
  to: Address[];
  subject: string;
  snippet: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  labels: string[];
  pgp: PgpKind | null;
}

export interface ThreadMessageSummary {
  id: string;
  folder: string;
  date: string;
  from: Address | null;
  snippet: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  labels: string[];
  pgp: PgpKind | null;
}

export interface ConversationSummary extends MessageSummary {
  /** Correos del hilo en la copia (en todas las carpetas). */
  count: number;
  unreadCount: number;
  pinned: boolean;
  /** Pospuesta: cuándo vuelve a la bandeja de entrada. */
  snoozedUntil: string | null;
  /** En la bandeja de entrada, cuándo ha vuelto tras posponerla, si no ha llegado nada después. */
  returnedAt: string | null;
  /** Quién escribe en el hilo, del primero al último, sin repetir. */
  participants: Address[];
  /** Respondida: algún correo tiene \Answered, o hay un correo mío (no borrador) después del primero del hilo. */
  replied: boolean;
  /** Algún correo del hilo es un borrador (p. ej. un borrador de respuesta). */
  hasDraft: boolean;
  /** Mensajes del hilo (del más reciente al más antiguo), cuando el hilo tiene más de uno. */
  messages?: ThreadMessageSummary[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS folders (
  account TEXT NOT NULL,
  path TEXT NOT NULL,
  special_use TEXT,
  uid_validity TEXT,
  last_sync INTEGER,
  PRIMARY KEY (account, path)
);
CREATE TABLE IF NOT EXISTS messages (
  rowid INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  folder TEXT NOT NULL,
  uid_validity TEXT NOT NULL,
  uid INTEGER NOT NULL,
  message_id TEXT,
  in_reply_to TEXT,
  refs TEXT,
  thread_id TEXT NOT NULL,
  date INTEGER NOT NULL,
  from_json TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  seen INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  answered INTEGER NOT NULL DEFAULT 0,
  draft INTEGER NOT NULL DEFAULT 0,
  labels TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL DEFAULT 0,
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  inline_json TEXT NOT NULL DEFAULT '[]',
  pgp TEXT,
  reaction TEXT,
  UNIQUE (account, folder, uid)
);
CREATE INDEX IF NOT EXISTS messages_by_date ON messages (date DESC);
CREATE INDEX IF NOT EXISTS messages_by_folder ON messages (account, folder, date DESC);
CREATE INDEX IF NOT EXISTS messages_by_message_id ON messages (account, message_id);
CREATE INDEX IF NOT EXISTS messages_by_reply ON messages (account, in_reply_to);
CREATE INDEX IF NOT EXISTS messages_by_thread ON messages (account, thread_id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  subject, sender, recipients, body,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS labels (
  account TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (account, name)
);
-- Desde cuándo se han pedido correos más antiguos que la ventana (ver older.ts); since = 0, todos.
CREATE TABLE IF NOT EXISTS older (
  account TEXT NOT NULL,
  folder TEXT NOT NULL,
  scope TEXT NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (account, folder, scope)
);
-- Correos antiguos que se han movido o archivado desde aquí: siguen en la copia aunque su sitio nuevo no se haya pedido.
CREATE TABLE IF NOT EXISTS kept (
  account TEXT NOT NULL,
  folder TEXT NOT NULL,
  uid INTEGER NOT NULL,
  PRIMARY KEY (account, folder, uid)
);
CREATE TABLE IF NOT EXISTS pins (
  account TEXT NOT NULL,
  message_id TEXT NOT NULL,
  PRIMARY KEY (account, message_id)
);
CREATE TABLE IF NOT EXISTS snoozes (
  account TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  back INTEGER NOT NULL,
  PRIMARY KEY (account, message_id)
);
`;

/** El correo m es de una conversación pospuesta que aún no ha vuelto. */
const SNOOZED = `(m.account, m.thread_id) IN (
  SELECT x.account, x.thread_id FROM snoozes s JOIN messages x ON x.account = s.account AND x.message_id = s.message_id WHERE s.back = 0)`;

type Row = Record<string, unknown> & { rowid: number };

const json = <T>(v: unknown, fallback: T): T => (typeof v === "string" ? (JSON.parse(v) as T) : fallback);

function addrText(a: Address | null | undefined): string {
  return a ? `${a.name} ${a.address}` : "";
}

const COLUMNS: Record<string, string> = { de: "sender", from: "sender", para: "recipients", to: "recipients", asunto: "subject", subject: "subject" };

export interface ParsedSearch {
  fts: string | null;
  attachments: boolean;
}

/** «informe de:ana asunto:"acta final" tiene:adjuntos» → consulta FTS5 con columnas, sin dejar pasar su sintaxis.
 *  Cada palabra va entre comillas y la última de cada grupo, como prefijo. */
export function parseSearch(q: string): ParsedSearch {
  const terms: string[] = [];
  let attachments = false;
  const re = /(\p{L}+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/gu;
  for (const m of q.normalize("NFC").matchAll(re)) {
    const [, key, quotedValue, value, quoted, word] = m;
    if (key) {
      const k = key.toLowerCase();
      const v = quotedValue ?? value ?? "";
      if ((k === "tiene" || k === "has") && /^(adjuntos?|attachments?)$/i.test(v)) {
        attachments = true;
        continue;
      }
      const col = COLUMNS[k];
      if (col) {
        const words = tokens(v);
        if (words.length) terms.push(`${col} : (${words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ")})`);
        continue;
      }
      terms.push(...tokens(m[0]).map((w) => `"${w}"`));
      continue;
    }
    const words = tokens(quoted ?? word ?? "");
    terms.push(...words.map((w) => `"${w}"`));
  }
  // La última palabra suelta, como prefijo: así se encuentra mientras se escribe.
  const last = terms.length - 1;
  if (last >= 0 && terms[last]!.startsWith('"') && !terms[last]!.endsWith("*")) terms[last] += "*";
  return { fts: terms.length ? terms.join(" ") : null, attachments };
}

function tokens(s: string): string[] {
  return s
    .split(/[^\p{L}\p{N}@._-]+/u)
    .map((w) => w.replace(/"/g, ""))
    .filter(Boolean);
}

/** Compatibilidad: la consulta FTS de un texto suelto. */
export function ftsQuery(q: string): string | null {
  return parseSearch(q).fts;
}

/** Un correo de Gmail que, sin esa etiqueta, solo se vería en Todos: ni bandeja, ni otra etiqueta propia, ni enviado o borrador. */
export function looseWithout(labels: string[], name: string): boolean {
  return !labels.some((l) => l !== name && (!l.startsWith("\\") || ["\\Inbox", "\\Sent", "\\Draft"].includes(l)));
}

export class Store {
  readonly db: Database.Database;
  private readonly listeners = new Set<() => void>();

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version === 2) {
      // Migración sin tirar la copia local: añadir columna pgp y marcar correos PGP ya bajados.
      const cols = this.db.pragma("table_info(messages)") as { name: string }[];
      if (!cols.some((c) => c.name === "pgp")) this.db.exec("ALTER TABLE messages ADD COLUMN pgp TEXT");
      this.db.exec(`
        UPDATE messages SET pgp = 'encrypted'
         WHERE pgp IS NULL AND (attachments_json LIKE '%application/pgp-encrypted%' OR body_text LIKE '%-----BEGIN PGP MESSAGE-----%');
        UPDATE messages SET pgp = 'signed'
         WHERE pgp IS NULL AND (attachments_json LIKE '%application/pgp-signature%' OR body_text LIKE '%-----BEGIN PGP SIGNED MESSAGE-----%');
      `);
    }
    if (version === 2 || version === 3) {
      this.addReactions();
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    } else if (version !== SCHEMA_VERSION) {
      // Esquema viejo: es una caché, se tira y se vuelve a bajar.
      this.db.exec("DROP TABLE IF EXISTS messages_fts; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS folders;");
      this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }
    this.db.exec(SCHEMA);
    // Correos en \Drafts o con etiqueta \Draft en Gmail que se bajaron sin la marca IMAP \Draft.
    this.db.exec(`
      UPDATE messages SET draft = 1
       WHERE draft = 0
         AND (
           EXISTS (SELECT 1 FROM json_each(labels) WHERE value = '\\Draft')
           OR EXISTS (SELECT 1 FROM folders f WHERE f.account = messages.account AND f.path = messages.folder AND f.special_use = '\\Drafts')
         );
    `);
  }

  /** Migración sin tirar la copia: las reacciones de Outlook ya bajadas se ven en su HTML; las de Gmail no se guardaban. */
  private addReactions(): void {
    const cols = this.db.pragma("table_info(messages)") as { name: string }[];
    if (!cols.some((c) => c.name === "reaction")) this.db.exec("ALTER TABLE messages ADD COLUMN reaction TEXT");
    const rows = this.db.prepare("SELECT rowid, body_html FROM messages WHERE in_reply_to IS NOT NULL AND body_html LIKE '%/assets/reaction/%'").all() as { rowid: number; body_html: string }[];
    const set = this.db.prepare("UPDATE messages SET reaction = ?, snippet = ? WHERE rowid = ?");
    for (const r of rows) {
      const reaction = outlookReaction(r.body_html, (html) => toText(html, { wordwrap: false }));
      if (reaction) set.run(JSON.stringify(reaction), reactionText(reaction), r.rowid);
    }
  }

  close(): void {
    this.db.close();
  }

  /** Avisa de cada cambio en los correos (llegan, se van, cambian sus marcas o los fijados): la PWA se refresca. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Avisa a las PWA abiertas de que hay algo nuevo que pedir. */
  changed(): void {
    for (const fn of this.listeners) fn();
  }

  // Carpetas

  folder(account: string, path: string): FolderState | null {
    const r = this.db.prepare("SELECT * FROM folders WHERE account = ? AND path = ?").get(account, path) as Row | undefined;
    return r ? toFolder(r) : null;
  }

  folders(account?: string): FolderState[] {
    const rows = (account
      ? this.db.prepare("SELECT * FROM folders WHERE account = ? ORDER BY path").all(account)
      : this.db.prepare("SELECT * FROM folders ORDER BY account, path").all()) as Row[];
    return rows.map(toFolder);
  }

  setFolder(f: FolderState): void {
    this.db
      .prepare(
        `INSERT INTO folders (account, path, special_use, uid_validity, last_sync) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account, path) DO UPDATE SET special_use = excluded.special_use,
           uid_validity = excluded.uid_validity, last_sync = excluded.last_sync`,
      )
      .run(f.account, f.path, f.specialUse, f.uidValidity, f.lastSync);
  }

  /** Borra una carpeta y sus correos (ya no existe, o ya no se sincroniza, o cambió su UIDVALIDITY). */
  dropFolder(account: string, path: string, keepFolderRow = false): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM messages_fts WHERE rowid IN (SELECT rowid FROM messages WHERE account = ? AND folder = ?)").run(account, path);
      this.db.prepare("DELETE FROM messages WHERE account = ? AND folder = ?").run(account, path);
      this.db.prepare("DELETE FROM kept WHERE account = ? AND folder = ?").run(account, path);
      if (keepFolderRow) return;
      this.db.prepare("DELETE FROM folders WHERE account = ? AND path = ?").run(account, path);
      this.db.prepare("DELETE FROM older WHERE account = ? AND folder = ?").run(account, path);
    })();
    this.changed();
  }

  /** Borra todo lo de las cuentas que ya no están configuradas. */
  dropAccountsExcept(keep: string[]): void {
    const known = new Set(keep);
    const accounts = (this.db.prepare("SELECT DISTINCT account FROM folders UNION SELECT DISTINCT account FROM messages").all() as { account: string }[]).map((r) => r.account);
    for (const account of accounts.filter((a) => !known.has(a))) {
      this.db.transaction(() => {
        this.db.prepare("DELETE FROM messages_fts WHERE rowid IN (SELECT rowid FROM messages WHERE account = ?)").run(account);
        this.db.prepare("DELETE FROM messages WHERE account = ?").run(account);
        this.db.prepare("DELETE FROM folders WHERE account = ?").run(account);
        for (const table of ["labels", "older", "kept"]) this.db.prepare(`DELETE FROM ${table} WHERE account = ?`).run(account);
      })();
      this.changed();
    }
  }

  // Correos más antiguos que la ventana

  /** Desde cuándo está pedido ese alcance (0, entero), o null si no se ha pedido nada. */
  olderSince(account: string, folder: string, scope: string): number | null {
    const r = this.db.prepare("SELECT since FROM older WHERE account = ? AND folder = ? AND scope = ?").get(account, folder, scope) as { since: number } | undefined;
    return r?.since ?? null;
  }

  setOlder(account: string, folder: string, scope: string, since: number): void {
    this.db.prepare("INSERT OR REPLACE INTO older (account, folder, scope, since) VALUES (?, ?, ?, ?)").run(account, folder, scope, since);
  }

  olderScopes(account: string, folder: string): { scope: string; since: number }[] {
    return this.db.prepare("SELECT scope, since FROM older WHERE account = ? AND folder = ?").all(account, folder) as { scope: string; since: number }[];
  }

  kept(account: string, folder: string): number[] {
    return (this.db.prepare("SELECT uid FROM kept WHERE account = ? AND folder = ?").all(account, folder) as { uid: number }[]).map((r) => r.uid);
  }

  keep(account: string, folder: string, uids: number[]): void {
    const ins = this.db.prepare("INSERT OR IGNORE INTO kept (account, folder, uid) VALUES (?, ?, ?)");
    this.db.transaction(() => uids.forEach((uid) => ins.run(account, folder, uid)))();
  }

  unkeep(account: string, folder: string, uids: number[]): void {
    const del = this.db.prepare("DELETE FROM kept WHERE account = ? AND folder = ? AND uid = ?");
    this.db.transaction(() => uids.forEach((uid) => del.run(account, folder, uid)))();
  }

  // Fijados (los guarda el servicio en /data; aquí, una copia para poder ordenar con ellos)

  setPins(pins: Pin[]): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM pins").run();
      const ins = this.db.prepare("INSERT OR IGNORE INTO pins (account, message_id) VALUES (?, ?)");
      for (const p of pins) ins.run(p.account, p.messageId);
    })();
    this.changed();
  }

  // Pospuestos (como los fijados: los guarda el servicio en /data)

  setSnoozes(list: Snooze[]): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM snoozes").run();
      const ins = this.db.prepare("INSERT OR REPLACE INTO snoozes (account, message_id, at, back) VALUES (?, ?, ?, ?)");
      for (const s of list) ins.run(s.account, s.messageId, s.at, +s.back);
    })();
    this.changed();
  }

  /** Cuándo vuelve la conversación de ese correo, si está pospuesta. */
  snoozedUntil(m: StoredMessage): string | null {
    const r = this.db
      .prepare("SELECT max(s.at) AS at FROM messages x JOIN snoozes s ON s.account = x.account AND s.message_id = x.message_id WHERE x.account = ? AND x.thread_id = ? AND s.back = 0")
      .get(m.account, m.threadId) as { at: number | null };
    return r.at === null ? null : new Date(r.at).toISOString();
  }

  // Correos

  uids(account: string, folder: string): number[] {
    return (this.db.prepare("SELECT uid FROM messages WHERE account = ? AND folder = ?").all(account, folder) as { uid: number }[]).map((r) => r.uid);
  }

  flagStates(account: string, folder: string): Map<number, FlagState> {
    const rows = this.db.prepare("SELECT uid, seen, flagged, answered, draft, labels FROM messages WHERE account = ? AND folder = ?").all(account, folder) as Row[];
    return new Map(rows.map((r) => [r.uid as number, toFlags(r)]));
  }

  insert(messages: StoredMessage[]): void {
    const ins = this.db.prepare(
      `INSERT OR REPLACE INTO messages (account, folder, uid_validity, uid, message_id, in_reply_to, refs, thread_id, date,
         from_json, to_json, cc_json, subject, seen, flagged, answered, draft, labels, size, snippet, body_text, body_html,
         attachments_json, inline_json, pgp, reaction)
       VALUES (@account, @folder, @uidValidity, @uid, @messageId, @inReplyTo, @references, @threadId, @date, @fromJson,
         @toJson, @ccJson, @subject, @seen, @flagged, @answered, @draft, @labelsJson, @size, @snippet, @bodyText,
         @bodyHtml, @attachmentsJson, @inlineJson, @pgp, @reactionJson)`,
    );
    const delFts = this.db.prepare("DELETE FROM messages_fts WHERE rowid = ?");
    const insFts = this.db.prepare("INSERT INTO messages_fts (rowid, subject, sender, recipients, body) VALUES (?, ?, ?, ?, ?)");
    const adopt = this.db.prepare("UPDATE messages SET thread_id = ? WHERE account = ? AND thread_id = ?");
    this.db.transaction(() => {
      for (const m of messages) {
        const threadId = this.threadFor(m);
        const { lastInsertRowid } = ins.run({
          ...m,
          threadId,
          fromJson: m.from ? JSON.stringify(m.from) : null,
          toJson: JSON.stringify(m.to),
          ccJson: JSON.stringify(m.cc),
          seen: +m.seen,
          flagged: +m.flagged,
          answered: +m.answered,
          draft: +m.draft,
          labelsJson: JSON.stringify(m.labels),
          attachmentsJson: JSON.stringify(m.attachments),
          inlineJson: JSON.stringify(m.inline),
          pgp: m.pgp ?? null,
          reaction: null, // better-sqlite3 no admite objetos entre los parámetros
          reactionJson: m.reaction ? JSON.stringify(m.reaction) : null,
        });
        // Los que ya colgaban de este correo (llegaron antes) pasan a su hilo.
        if (!m.gmThreadId && m.messageId && m.messageId !== threadId) adopt.run(threadId, m.account, m.messageId);
        delFts.run(lastInsertRowid);
        insFts.run(lastInsertRowid, m.subject, addrText(m.from), [...m.to, ...m.cc].map(addrText).join(" "), m.bodyText);
      }
    })();
    if (messages.length) this.changed();
  }

  /** Los que aún no están: la sincronización y la carga de antiguos pueden bajar el mismo correo a la vez. */
  insertMissing(messages: StoredMessage[]): void {
    this.insert(messages.filter((m) => !this.get(m)));
  }

  private threadFor(m: StoredMessage): string {
    if (m.gmThreadId) return `gm:${m.gmThreadId}`;
    const refs = (m.references ?? "").split(/\s+/).filter(Boolean);
    const related = [...new Set([m.inReplyTo, ...refs.reverse(), m.messageId].filter((x): x is string => !!x))];
    if (related.length) {
      const marks = related.map(() => "?").join(",");
      const hit = this.db.prepare(`SELECT thread_id FROM messages WHERE account = ? AND message_id IN (${marks}) LIMIT 1`).get(m.account, ...related) as { thread_id: string } | undefined;
      if (hit) return hit.thread_id;
    }
    return refs[refs.length - 1] ?? m.inReplyTo ?? m.messageId ?? `${m.folder}:${m.uidValidity}:${m.uid}`;
  }

  updateFlags(account: string, folder: string, states: FlagState[]): void {
    const up = this.db.prepare(
      "UPDATE messages SET seen = ?, flagged = ?, answered = ?, draft = ?, labels = ? WHERE account = ? AND folder = ? AND uid = ?",
    );
    this.db.transaction(() => {
      for (const s of states) up.run(+s.seen, +s.flagged, +s.answered, +s.draft, JSON.stringify(s.labels), account, folder, s.uid);
    })();
    if (states.length) this.changed();
  }

  delete(account: string, folder: string, uids: number[]): void {
    const delFts = this.db.prepare("DELETE FROM messages_fts WHERE rowid IN (SELECT rowid FROM messages WHERE account = ? AND folder = ? AND uid = ?)");
    const del = this.db.prepare("DELETE FROM messages WHERE account = ? AND folder = ? AND uid = ?");
    this.db.transaction(() => {
      for (const uid of uids) {
        delFts.run(account, folder, uid);
        del.run(account, folder, uid);
      }
    })();
    if (uids.length) this.changed();
  }

  /** Borra de la copia local los borradores con ese Message-ID (en Gmail pueden figurar en [Gmail]/Todos). */
  deleteDraftByMessageId(account: string, messageId: string): void {
    const rows = this.db.prepare("SELECT folder, uid FROM messages WHERE account = ? AND message_id = ? AND draft = 1").all(account, messageId) as { folder: string; uid: number }[];
    if (!rows.length) return;
    const byFolder = new Map<string, number[]>();
    for (const r of rows) byFolder.set(r.folder, [...(byFolder.get(r.folder) ?? []), r.uid]);
    for (const [folder, uids] of byFolder) this.delete(account, folder, uids);
  }

  get(ref: MessageRef): StoredMessage | null {
    const r = this.db
      .prepare("SELECT * FROM messages WHERE account = ? AND folder = ? AND uid = ? AND uid_validity = ?")
      .get(ref.account, ref.folder, ref.uid, ref.uidValidity) as Row | undefined;
    return r ? toMessage(r) : null;
  }

  /** Los correos del hilo, del más antiguo al más reciente, sin repetir el mismo correo en dos carpetas. */
  conversation(m: StoredMessage): StoredMessage[] {
    const rows = this.db.prepare("SELECT * FROM messages WHERE account = ? AND thread_id = ? ORDER BY date ASC").all(m.account, m.threadId) as Row[];
    const seen = new Set<string>();
    return rows.map(toMessage).filter((x) => {
      const key = x.messageId ?? `${x.folder}/${x.uid}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** Todas las copias del hilo, también las repetidas en varias carpetas (para moverlas o borrarlas). */
  threadCopies(m: StoredMessage): StoredMessage[] {
    return (this.db.prepare("SELECT * FROM messages WHERE account = ? AND thread_id = ? ORDER BY date ASC").all(m.account, m.threadId) as Row[]).map(toMessage);
  }

  /** Todas las copias del hilo al que pertenece ese Message-ID. */
  threadOf(account: string, messageId: string): StoredMessage[] {
    return (
      this.db
        .prepare("SELECT * FROM messages WHERE account = @account AND thread_id IN (SELECT thread_id FROM messages WHERE account = @account AND message_id = @messageId) ORDER BY date ASC")
        .all({ account, messageId }) as Row[]
    ).map(toMessage);
  }

  /** Resúmenes del hilo (compatibilidad con la primera versión de la API). */
  thread(m: StoredMessage): MessageSummary[] {
    return this.conversation(m).map(summary);
  }

  pinned(m: StoredMessage): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM messages x JOIN pins p ON p.account = x.account AND p.message_id = x.message_id WHERE x.account = ? AND x.thread_id = ? LIMIT 1")
      .get(m.account, m.threadId);
  }

  list(q: ListQuery): ConversationSummary[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.account) {
      where.push("m.account = ?");
      params.push(q.account);
    }
    if (q.folder) {
      where.push("m.folder = ?");
      params.push(q.folder);
    }
    if (q.label) {
      where.push("EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = ?)");
      params.push(q.label);
    }
    if (q.view) {
      const v = VIEWS[q.view];
      if (q.view === "flagged") where.push("m.flagged = 1");
      else {
        // Carpeta con ese SPECIAL-USE (cuentas IMAP) o, en Gmail, etiqueta de \All.
        const alts = ["EXISTS (SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use = ?)"];
        params.push(v.special);
        if (v.label) {
          alts.push(
            "(EXISTS (SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use = '\\All') AND EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = ?))",
          );
          params.push(v.label);
        }
        where.push(`(${alts.join(" OR ")})`);
        if (q.view === "snoozed") where.push(SNOOZED);
        // Al buscar en la bandeja sí salen: lo pospuesto también se tiene que poder encontrar.
        else if (q.view === "inbox" && !q.q) where.push(`NOT ${SNOOZED}`);
      }
    }
    const search = q.q ? parseSearch(q.q) : null;
    // Buscando en todo, la papelera y el correo no deseado no cuentan.
    if (search && !q.folder && q.view !== "trash" && q.view !== "junk") {
      where.push("NOT EXISTS (SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use IN ('\\Trash', '\\Junk'))");
    }
    if (q.unread) where.push("m.seen = 0");
    if (q.flagged && q.view !== "flagged") where.push("m.flagged = 1");
    if (q.attachments || search?.attachments) where.push("m.attachments_json <> '[]'");
    const me = JSON.stringify(Object.entries(q.me ?? {}).map(([account, address]) => ({ account, address: address.toLowerCase() })));
    if (q.toMe) {
      where.push(
        "EXISTS (SELECT 1 FROM json_each(m.to_json) t, json_each(?) a WHERE json_extract(a.value, '$.account') = m.account AND lower(json_extract(t.value, '$.address')) = json_extract(a.value, '$.address'))",
      );
      params.push(me);
    }
    if (q.mentions) {
      // Outlook escribe las menciones como <a href="mailto:dirección">@Nombre</a>.
      where.push(
        "m.body_html LIKE '%>@%' AND EXISTS (SELECT 1 FROM json_each(?) a WHERE json_extract(a.value, '$.account') = m.account AND instr(lower(m.body_html), 'mailto:' || json_extract(a.value, '$.address')) > 0)",
      );
      params.push(me);
    }
    let from = "messages m";
    if (search?.fts) {
      from = "messages m JOIN messages_fts ON messages_fts.rowid = m.rowid";
      where.push("messages_fts MATCH ?");
      params.push(search.fts);
    }
    const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
    const offset = Math.max(q.offset ?? 0, 0);
    const dir = q.ascending ? "ASC" : "DESC";
    const inbox = q.view === "inbox" && !q.q;
    const snoozeAt = (back: 0 | 1) =>
      `(SELECT max(s.at) FROM messages x JOIN snoozes s ON s.account = x.account AND s.message_id = x.message_id
                WHERE x.account = r.account AND x.thread_id = r.thread_id AND s.back = ${back})`;
    const order =
      q.sort === "from"
        ? `lower(coalesce(nullif(json_extract(r.from_json, '$.name'), ''), json_extract(r.from_json, '$.address'), '')) ${q.ascending === false ? "DESC" : "ASC"}, r.date DESC`
        : q.sort === "subject"
          ? `lower(r.subject) ${q.ascending === false ? "DESC" : "ASC"}, r.date DESC`
          : q.view === "snoozed"
            ? "snoozed_at ASC"
            : inbox
              ? `max(r.date, coalesce(back_at, 0)) ${dir}`
              : `r.date ${dir}`;
    const threads = q.threads ?? true;
    const partition = threads ? "m.account, m.thread_id" : "m.rowid";
    const sql = `
      WITH ranked AS (
        SELECT m.*, ROW_NUMBER() OVER (PARTITION BY ${partition} ORDER BY m.date DESC) AS rn,
          MAX(m.flagged) OVER w AS any_flagged, MAX(m.attachments_json <> '[]') OVER w AS any_attachment
        FROM ${from} ${filter}
        WINDOW w AS (PARTITION BY ${partition})
      )
      SELECT r.*,
        ${threads ? "(SELECT count(*) FROM messages x WHERE x.account = r.account AND x.thread_id = r.thread_id)" : "1"} AS total,
        ${threads ? "(SELECT count(*) FROM messages x WHERE x.account = r.account AND x.thread_id = r.thread_id AND x.seen = 0)" : "(1 - r.seen)"} AS unread_total,
        EXISTS (SELECT 1 FROM messages x JOIN pins p ON p.account = x.account AND p.message_id = x.message_id
                WHERE x.account = r.account AND x.thread_id = r.thread_id) AS is_pinned,
        ${snoozeAt(0)} AS snoozed_at, ${snoozeAt(1)} AS back_at,
        ${
          threads
            ? `(EXISTS (SELECT 1 FROM messages x WHERE x.account = r.account AND x.thread_id = r.thread_id AND x.answered = 1)
                OR EXISTS (SELECT 1 FROM messages x, json_each(?) a
                           WHERE x.account = r.account AND x.thread_id = r.thread_id
                             AND x.draft = 0
                             AND json_extract(a.value, '$.account') = x.account
                             AND lower(json_extract(x.from_json, '$.address')) = json_extract(a.value, '$.address')
                             AND x.date > (SELECT min(y.date) FROM messages y WHERE y.account = r.account AND y.thread_id = r.thread_id)))`
            : "r.answered"
        } AS is_replied,
        ${
          threads
            ? `EXISTS (SELECT 1 FROM messages x
                       WHERE x.account = r.account AND x.thread_id = r.thread_id
                         AND (x.draft = 1
                              OR EXISTS (SELECT 1 FROM json_each(x.labels) WHERE value = '\\Draft')
                              OR EXISTS (SELECT 1 FROM folders f WHERE f.account = x.account AND f.path = x.folder AND f.special_use = '\\Drafts')))`
            : `(r.draft = 1
                OR EXISTS (SELECT 1 FROM json_each(r.labels) WHERE value = '\\Draft')
                OR EXISTS (SELECT 1 FROM folders f WHERE f.account = r.account AND f.path = r.folder AND f.special_use = '\\Drafts'))`
        } AS has_draft
      FROM ranked r WHERE r.rn = 1
      ORDER BY ${q.view === "snoozed" ? "" : "is_pinned DESC, "}${order}
      LIMIT ${limit} OFFSET ${offset}`;
    if (threads) params.push(me);
    const rows = this.db.prepare(sql).all(...params) as Row[];
    const threadStmt = this.db.prepare(
      `SELECT x.account, x.folder, x.uid_validity, x.uid, x.message_id, x.in_reply_to, x.date, x.from_json, x.to_json, x.cc_json, x.reaction,
              x.seen, x.flagged, x.answered, x.draft, x.labels, x.snippet, x.attachments_json, x.pgp,
              EXISTS (SELECT 1 FROM folders f WHERE f.account = x.account AND f.path = x.folder AND f.special_use = '\\Drafts') AS in_drafts
       FROM messages x
       WHERE x.account = ? AND x.thread_id = ?
       ORDER BY x.date ASC`,
    );
    type ThreadRow = {
      account: string;
      folder: string;
      uid_validity: string;
      uid: number;
      message_id: string | null;
      in_reply_to: string | null;
      date: number;
      from_json: string | null;
      to_json: string;
      cc_json: string;
      reaction: string | null;
      seen: number;
      flagged: number;
      answered: number;
      draft: number;
      labels: string;
      snippet: string;
      attachments_json: string;
      pgp: PgpKind | null;
      in_drafts: number;
    };
    return rows.map((r) => {
      const m = toMessage(r);
      const people: Address[] = [];
      let count = r.total as number;
      let threadMessages: ThreadMessageSummary[] | undefined;
      if (threads && count > 1) {
        const byKey = new Map<string, ThreadRow>();
        for (const x of threadStmt.all(m.account, m.threadId) as ThreadRow[]) {
          const key = x.message_id ?? `${x.folder}/${x.uid}`;
          const prev = byKey.get(key);
          if (!prev || (x.folder === m.folder && x.uid === m.uid) || (x.folder === m.folder && prev.folder !== m.folder)) {
            byKey.set(key, x);
          }
        }
        const all = [...byKey.values()].sort((a, b) => a.date - b.date);
        // Las reacciones van bajo su correo: ni cuentan ni salen en el hilo desplegado.
        const deduped = foldReactions(
          all.map((row) => ({
            row,
            messageId: row.message_id,
            inReplyTo: row.in_reply_to,
            from: json<Address | null>(row.from_json, null),
            to: json<Address[]>(row.to_json, []),
            cc: json<Address[]>(row.cc_json, []),
            reaction: json<Reaction | null>(row.reaction, null),
          })),
        ).messages.map((x) => x.row);
        count = deduped.length;
        for (const x of all) {
          const a = json<Address | null>(x.from_json, null);
          if (a && !people.some((p) => p.address.toLowerCase() === a.address.toLowerCase())) people.push(a);
        }
        // También con un solo correo si el resto son reacciones: la fila es la de la última, y así se sabe de quién es.
        if (all.length > 1) {
          threadMessages = [...deduped].reverse().map((x) => {
            const labels = json<string[]>(x.labels, []);
            return {
              id: encodeId({ account: x.account, folder: x.folder, uidValidity: x.uid_validity, uid: x.uid }),
              folder: x.folder,
              date: new Date(x.date).toISOString(),
              from: json<Address | null>(x.from_json, null),
              snippet: x.snippet,
              unread: !x.seen,
              flagged: !!x.flagged,
              answered: !!x.answered,
              draft: !!x.draft || !!x.in_drafts || labels.includes("\\Draft"),
              hasAttachments: x.attachments_json !== "[]",
              labels,
              pgp: x.pgp ?? null,
            };
          });
        }
      } else if (m.from) people.push(m.from);
      return {
        ...summary(m),
        flagged: !!r.any_flagged,
        hasAttachments: !!r.any_attachment,
        count,
        unreadCount: r.unread_total as number,
        unread: (r.unread_total as number) > 0,
        pinned: !!r.is_pinned,
        snoozedUntil: r.snoozed_at ? new Date(r.snoozed_at as number).toISOString() : null,
        returnedAt: inbox && (r.back_at as number | null ?? 0) > m.date ? new Date(r.back_at as number).toISOString() : null,
        participants: people,
        replied: !!r.is_replied,
        hasDraft: !!r.has_draft,
        ...(threadMessages ? { messages: threadMessages } : {}),
      };
    });
  }

  /**
   * Correos sin leer y totales de cada cuenta por carpeta, por vista (en Gmail, las etiquetas de \\All) y por etiqueta
   * de Gmail. Solo salen los que no son cero.
   */
  counts(): Record<string, AccountCounts> {
    const out: Record<string, AccountCounts> = {};
    const entry = (a: string) => (out[a] ??= { folders: {}, views: {}, labels: {}, totalFolders: {}, totals: {}, totalLabels: {} });
    type Counted = { account: string; key: string; total: number; unread: number };
    const add = (rows: Counted[], unread: "folders" | "views" | "labels", total: "totalFolders" | "totals" | "totalLabels") => {
      for (const r of rows) {
        const e = entry(r.account);
        (e[total] as Record<string, number>)[r.key] = r.total;
        if (r.unread) (e[unread] as Record<string, number>)[r.key] = r.unread;
      }
    };
    const N = "count(*) AS total, sum(m.seen = 0) AS unread";
    add(this.db.prepare(`SELECT m.account, m.folder AS key, ${N} FROM messages m GROUP BY m.account, m.folder`).all() as Counted[], "folders", "totalFolders");
    add(
      this.db.prepare(`SELECT m.account, j.value AS key, ${N} FROM messages m, json_each(m.labels) j WHERE substr(j.value, 1, 1) <> '\\' GROUP BY m.account, j.value`).all() as Counted[],
      "labels",
      "totalLabels",
    );
    for (const [view, v] of Object.entries(VIEWS)) {
      const where =
        view === "flagged"
          ? "m.flagged = 1"
          : `EXISTS (SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use = @special)
             OR (@label IS NOT NULL AND EXISTS (SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use = '\\All')
                 AND EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = @label))`;
      const params = view === "flagged" ? {} : { special: v.special, label: v.label };
      const snoozed = view === "snoozed" ? `AND ${SNOOZED}` : view === "inbox" ? `AND NOT ${SNOOZED}` : "";
      // De las pospuestas se dice cuántas conversaciones hay.
      const n = view === "snoozed" ? "count(DISTINCT m.thread_id) AS total, 0 AS unread" : N;
      const rows = this.db.prepare(`SELECT m.account, ${n} FROM messages m WHERE (${where}) ${snoozed} GROUP BY m.account`).all(params) as Omit<Counted, "key">[];
      add(rows.map((r) => ({ ...r, key: view })), "views", "totals");
    }
    return out;
  }

  /** Etiquetas propias de una cuenta de Gmail (sin las del sistema, que empiezan por «\»), también las vacías. */
  labels(account: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT name AS label FROM labels WHERE account = @account
         UNION SELECT j.value AS label FROM messages m, json_each(m.labels) j WHERE m.account = @account ORDER BY 1`,
      )
      .all({ account }) as { label: string }[];
    return rows.map((r) => r.label).filter((l) => !l.startsWith("\\"));
  }

  /** Las etiquetas que tiene la cuenta en Gmail: así salen también las que no llevan ningún correo de la copia. */
  setLabels(account: string, names: string[]): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM labels WHERE account = ?").run(account);
      for (const name of names) this.addLabel(account, name);
      this.db
        .prepare("DELETE FROM older WHERE account = @account AND scope <> '' AND substr(scope, 1, 1) <> '\\' AND scope NOT IN (SELECT name FROM labels WHERE account = @account)")
        .run({ account });
    })();
  }

  /** Borra una etiqueta de Gmail: los correos se quedan sin ella y, con `toInbox`, los sueltos vuelven a la bandeja. */
  removeLabel(account: string, name: string, toInbox = false): void {
    const rows = this.db
      .prepare("SELECT folder, uid, labels FROM messages m WHERE account = ? AND EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = ?)")
      .all(account, name) as { folder: string; uid: number; labels: string }[];
    const set = this.db.prepare("UPDATE messages SET labels = ? WHERE account = ? AND folder = ? AND uid = ?");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM labels WHERE account = ? AND name = ?").run(account, name);
      this.db.prepare("DELETE FROM older WHERE account = ? AND scope = ?").run(account, name);
      for (const r of rows) {
        const labels = json<string[]>(r.labels, []);
        const left = labels.filter((l) => l !== name);
        if (toInbox && looseWithout(labels, name)) left.push("\\Inbox");
        set.run(JSON.stringify(left.sort()), account, r.folder, r.uid);
      }
    })();
    // Los antiguos estaban en la copia por la etiqueta: sin ella, la siguiente vuelta los quitaría.
    for (const r of rows) this.keep(account, r.folder, [r.uid]);
    this.changed();
  }

  addLabel(account: string, name: string): void {
    this.db.prepare("INSERT OR IGNORE INTO labels (account, name) VALUES (?, ?)").run(account, name);
  }

  /** El id de un correo (no borrador) de la cuenta por su Message-ID, o null si no está en la copia. */
  byMessageId(account: string, messageId: string): string | null {
    const r = this.db
      .prepare("SELECT account, folder, uid_validity, uid FROM messages WHERE account = ? AND message_id = ? AND draft = 0 ORDER BY date DESC LIMIT 1")
      .get(account, messageId) as { account: string; folder: string; uid_validity: string; uid: number } | undefined;
    return r ? encodeId({ account: r.account, folder: r.folder, uidValidity: r.uid_validity, uid: r.uid }) : null;
  }

  /** Los correos enviados que hay en la copia, y si alguien que no soy yo ha respondido a cada uno. */
  sent(me: string[]): { account: string; messageId: string; at: number; replied: boolean }[] {
    const rows = this.db
      .prepare(
        `WITH mine(address) AS (SELECT lower(value) FROM json_each(?))
         SELECT m.account, m.message_id AS messageId, MIN(m.date) AS at,
                EXISTS (SELECT 1 FROM messages r WHERE r.in_reply_to = m.message_id AND r.account = m.account AND r.draft = 0
                          AND lower(json_extract(r.from_json, '$.address')) NOT IN (SELECT address FROM mine)) AS replied
           FROM messages m JOIN folders f ON f.account = m.account AND f.path = m.folder
          WHERE m.message_id IS NOT NULL AND m.draft = 0 AND m.reaction IS NULL
            AND (f.special_use = '\\Sent' OR (f.special_use = '\\All' AND EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = '\\Sent')))
          GROUP BY m.account, m.message_id ORDER BY at`,
      )
      .all(JSON.stringify(me)) as { account: string; messageId: string; at: number; replied: number }[];
    return rows.map((r) => ({ ...r, replied: !!r.replied }));
  }

  /**
   * Las personas de la copia, para autocompletar direcciones: remitentes, destinatarios y copias, sin la papelera ni
   * el correo no deseado. Pesa más a quien se ha escrito (5 por correo) que de quien se ha recibido (1).
   */
  contacts(me: string[]): Contact[] {
    const rows = this.db
      .prepare(
        `WITH mine(address) AS (SELECT lower(value) FROM json_each(?)),
         usable AS (
           SELECT m.* FROM messages m WHERE NOT EXISTS (
             SELECT 1 FROM folders f WHERE f.account = m.account AND f.path = m.folder AND f.special_use IN ('\\Trash', '\\Junk'))
         ),
         people(address, name, date, weight) AS (
           SELECT json_extract(j.value, '$.address'), json_extract(j.value, '$.name'), u.date,
                  CASE WHEN lower(json_extract(u.from_json, '$.address')) IN (SELECT address FROM mine) THEN 5 ELSE 0 END
             FROM usable u, json_each(u.to_json) j
           UNION ALL
           SELECT json_extract(j.value, '$.address'), json_extract(j.value, '$.name'), u.date,
                  CASE WHEN lower(json_extract(u.from_json, '$.address')) IN (SELECT address FROM mine) THEN 5 ELSE 0 END
             FROM usable u, json_each(u.cc_json) j
           UNION ALL
           SELECT json_extract(u.from_json, '$.address'), json_extract(u.from_json, '$.name'), u.date, 1
             FROM usable u WHERE u.from_json IS NOT NULL
         )
         SELECT address, name, date, weight FROM people WHERE address LIKE '%@%'`,
      )
      .all(JSON.stringify(me)) as { address: string; name: string | null; date: number; weight: number }[];
    // Se agrupa aquí: el nombre que vale es el más reciente que no esté vacío.
    const byAddress = new Map<string, Contact & { named: number }>();
    for (const r of rows) {
      const address = r.address.toLowerCase();
      const c = byAddress.get(address) ?? { address, name: "", score: 0, last: 0, named: 0 };
      c.score += r.weight;
      c.last = Math.max(c.last, r.date);
      if (r.name && r.date >= c.named) {
        c.name = r.name;
        c.named = r.date;
      }
      byAddress.set(address, c);
    }
    return [...byAddress.values()].map(({ named: _named, ...c }) => c);
  }

  stats(): { account: string; messages: number }[] {
    return this.db.prepare("SELECT account, count(*) AS messages FROM messages GROUP BY account").all() as { account: string; messages: number }[];
  }
}

function toFolder(r: Row): FolderState {
  return {
    account: r.account as string,
    path: r.path as string,
    specialUse: (r.special_use as string | null) ?? null,
    uidValidity: (r.uid_validity as string | null) ?? null,
    lastSync: (r.last_sync as number | null) ?? null,
  };
}

function toFlags(r: Row): FlagState {
  return {
    uid: r.uid as number,
    seen: !!r.seen,
    flagged: !!r.flagged,
    answered: !!r.answered,
    draft: !!r.draft,
    labels: json<string[]>(r.labels, []),
  };
}

function toMessage(r: Row): StoredMessage {
  return {
    account: r.account as string,
    folder: r.folder as string,
    uidValidity: r.uid_validity as string,
    uid: r.uid as number,
    messageId: (r.message_id as string | null) ?? null,
    inReplyTo: (r.in_reply_to as string | null) ?? null,
    references: (r.refs as string | null) ?? null,
    threadId: r.thread_id as string,
    date: r.date as number,
    from: json<Address | null>(r.from_json, null),
    to: json<Address[]>(r.to_json, []),
    cc: json<Address[]>(r.cc_json, []),
    subject: r.subject as string,
    seen: !!r.seen,
    flagged: !!r.flagged,
    answered: !!r.answered,
    draft: !!r.draft,
    labels: json<string[]>(r.labels, []),
    size: r.size as number,
    snippet: r.snippet as string,
    bodyText: r.body_text as string,
    bodyHtml: (r.body_html as string | null) ?? null,
    attachments: json<PartRef[]>(r.attachments_json, []),
    inline: json<PartRef[]>(r.inline_json, []),
    pgp: (r.pgp as PgpKind | null) ?? null,
    reaction: json<Reaction | null>(r.reaction, null),
  };
}

export function refOf(m: Pick<StoredMessage, "account" | "folder" | "uidValidity" | "uid">): MessageRef {
  return { account: m.account, folder: m.folder, uidValidity: m.uidValidity, uid: m.uid };
}

export function summary(m: StoredMessage): MessageSummary {
  return {
    id: encodeId(refOf(m)),
    account: m.account,
    folder: m.folder,
    date: new Date(m.date).toISOString(),
    from: m.from,
    to: m.to,
    subject: m.subject,
    snippet: m.snippet,
    unread: !m.seen,
    flagged: m.flagged,
    answered: m.answered,
    draft: m.draft,
    hasAttachments: m.attachments.length > 0,
    labels: m.labels,
    pgp: m.pgp ?? null,
  };
}
