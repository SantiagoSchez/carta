// Sincronización de la copia local: los últimos 90 días de cada cuenta, cada 5 minutos y cuando se pide
// (al abrir la PWA). Idempotente y por lotes: si se corta a medias (se reinicia el servidor), la siguiente
// vuelta sigue donde lo dejó, porque solo baja los UID que aún no tiene.
//
// Por carpeta: los UID de la ventana en el servidor frente a los locales. Lo nuevo se baja (del más reciente al
// más antiguo, para que la bandeja se pueda usar cuanto antes); lo que ya no está (borrado, movido o fuera de la
// ventana, salvo los antiguos que se han pedido: ver older.ts) se borra; de lo demás se refrescan las marcas (leído, destacado…) y, en Gmail, las etiquetas.

import { convert } from "html-to-text";
import type { FetchMessageObject, ImapFlow, ListResponse, MessageAddressObject, MessageStructureObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { Account, Settings } from "./config.js";
import { NON_MAIL, specialUseOf, withConnection } from "./imap.js";
import { scopeSearch } from "./older.js";
import type { Prefs } from "./prefs.js";
import { GMAIL_REACTION, gmailReaction, outlookReaction, reactionText, type Reaction } from "./reactions.js";
import type { SecretStore } from "./secrets.js";
import type { Address, FlagState, PartRef, PgpKind, Store, StoredMessage } from "./store.js";

export { NON_MAIL, specialUseOf };

export const WINDOW_DAYS = 90;
/** De aquí para atrás, un correo solo está en la copia si se ha pedido (ver older.ts). */
export const windowStart = () => Date.now() - WINDOW_DAYS * 86_400_000;
const INTERVAL = 5 * 60_000;
const BATCH = 20;
const SMALL = 1.5 * 1024 * 1024; // hasta aquí se baja el correo entero; los mayores, solo sus partes de texto
const MAX_BODY = 2 * 1024 * 1024;
const MAX_TEXT = 200_000;

/** En Gmail, \All (con sus etiquetas: cada etiqueta es una carpeta y duplicaría los correos), la papelera y el
 *  spam; en las demás, todo lo que es correo. */
export function syncedFolders(account: Account, list: ListResponse[]): ListResponse[] {
  if (account.gmail) return list.filter((f) => f.specialUse === "\\All" || f.specialUse === "\\Trash" || f.specialUse === "\\Junk");
  return list.filter((f) => !f.flags.has("\\Noselect") && !f.flags.has("\\NonExistent") && !NON_MAIL.test(f.path));
}

/** Las etiquetas propias de una cuenta de Gmail: sus carpetas IMAP que no son del sistema. */
export function gmailLabels(list: ListResponse[]): string[] {
  return list.filter((f) => !f.specialUse && !f.flags.has("\\Noselect") && f.path.toUpperCase() !== "INBOX" && !/^\[(gmail|google mail)\]/i.test(f.path)).map((f) => f.path);
}

/** [1,2,3,7,9,10] → "1:3,7,9:10", para no mandar miles de UID sueltos. */
export function uidRange(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}:${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(",");
}

export interface Structure {
  text?: string;
  html?: string;
  attachments: PartRef[];
  inline: PartRef[];
  pgp?: PgpKind;
}

/** Las partes de un correo según su BODYSTRUCTURE: cuerpo, adjuntos, imágenes incrustadas (cid:) y envoltura PGP/MIME. */
export function walkStructure(root: MessageStructureObject | undefined): Structure {
  const out: Structure = { attachments: [], inline: [] };
  const visit = (node: MessageStructureObject, fallbackPart: string) => {
    const type = node.type.toLowerCase();
    const part = node.part ?? fallbackPart;
    const protocol = node.parameters?.protocol?.toLowerCase();
    if (type === "multipart/encrypted" && (protocol === "application/pgp-encrypted" || node.childNodes?.some((c) => c.type.toLowerCase() === "application/pgp-encrypted"))) {
      out.pgp = "encrypted";
      // Las partes de control (Version: 1 y encrypted.asc) no se enseñan como adjuntos normales.
      return;
    }
    if (type === "multipart/signed" && (protocol === "application/pgp-signature" || node.childNodes?.some((c) => c.type.toLowerCase() === "application/pgp-signature"))) {
      if (out.pgp !== "encrypted") out.pgp = "signed";
    }
    if (node.childNodes?.length && type.startsWith("multipart/")) {
      node.childNodes.forEach((c, i) => visit(c, node.part ? `${node.part}.${i + 1}` : `${i + 1}`));
      return;
    }
    if (type === "application/pgp-signature") {
      if (out.pgp !== "encrypted") out.pgp = "signed";
      return;
    }
    if (type === "application/pgp-encrypted") {
      out.pgp = "encrypted";
      return;
    }
    const disposition = node.disposition?.toLowerCase();
    const filename = node.dispositionParameters?.filename ?? node.parameters?.name;
    const ref = (name: string): PartRef => ({ part, filename: name, contentType: type, size: node.size ?? 0 });
    if ((type === "text/plain" || type === "text/html") && disposition !== "attachment" && !filename) {
      const key = type === "text/plain" ? "text" : "html";
      out[key] ??= part;
      return;
    }
    const cid = node.id?.replace(/^<|>$/g, "");
    if (cid && disposition !== "attachment" && type.startsWith("image/")) {
      out.inline.push({ ...ref(filename ?? cid), cid });
      return;
    }
    if (type === "message/rfc822") {
      out.attachments.push(ref(filename ?? `${node.envelope?.subject || "correo"}.eml`));
      return;
    }
    if (filename || disposition === "attachment") out.attachments.push(ref(filename ?? `adjunto-${part}`));
  };
  if (root) visit(root, "1");
  return out;
}

function address(a: MessageAddressObject | undefined): Address | null {
  return a?.address ? { name: a.name ?? "", address: a.address } : null;
}

function addresses(list: MessageAddressObject[] | undefined): Address[] {
  return (list ?? []).map(address).filter((a): a is Address => !!a);
}

function referencesHeader(buf: Buffer | undefined): string | null {
  if (!buf) return null;
  const value = buf
    .toString("utf8")
    .replace(/\r?\n[ \t]+/g, " ")
    .replace(/^references:\s*/im, "")
    .trim();
  return value || null;
}

export function htmlToText(html: string): string {
  return convert(html, { wordwrap: false, selectors: [{ selector: "img", format: "skip" }, { selector: "a", options: { ignoreHref: true } }] });
}

export function snippetOf(text: string): string {
  return text
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function flagState(m: FetchMessageObject, inDraftsFolder = false): FlagState {
  const flags = m.flags ?? new Set<string>();
  const labels = [...(m.labels ?? [])].sort();
  return {
    uid: m.uid,
    seen: flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    answered: flags.has("\\Answered"),
    // En Exchange/Outlook o Gmail, un borrador puede estar en \Drafts o llevar la etiqueta \Draft sin la marca IMAP \Draft.
    draft: inDraftsFolder || flags.has("\\Draft") || labels.includes("\\Draft"),
    labels,
  };
}

const sameFlags = (a: FlagState, b: FlagState) =>
  a.seen === b.seen && a.flagged === b.flagged && a.answered === b.answered && a.draft === b.draft && a.labels.join("\n") === b.labels.join("\n");

async function streamToString(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_BODY) break;
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface AccountStatus {
  state: "idle" | "syncing" | "error";
  lastSync: string | null;
  lastError: string | null;
  folder: string | null;
  /** Correos nuevos bajados en la vuelta en curso, y cuántos había que bajar. */
  done: number;
  pending: number;
}

export interface SyncDeps {
  store: Store;
  secrets: SecretStore;
  settings: () => Settings;
  prefs?: Prefs;
}

export class Syncer {
  private readonly status = new Map<string, AccountStatus>();
  private readonly running = new Map<string, Promise<void>>();
  /** Cuentas a las que les ha llegado algo mientras sincronizaban: en cuanto acaben, otra vuelta. */
  private readonly again = new Set<string>();
  private readonly soon = new Map<string, NodeJS.Timeout>();
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: SyncDeps) {}

  start(): void {
    void this.syncAll();
    this.timer = setInterval(() => void this.syncAll(), INTERVAL);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Avisa cuando una cuenta empieza o termina una vuelta (la PWA enseña «Sincronizando…»). */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

  /** Una vuelta de esa cuenta dentro de `delay` ms, aunque acabe de hacer una: ha llegado correo o se acaba de enviar.
   *  Varias peticiones seguidas se juntan en una; si está sincronizando, repite al acabar. */
  syncSoon(accountId: string, delay = 1_000): void {
    if (this.soon.has(accountId)) return;
    const t = setTimeout(() => {
      this.soon.delete(accountId);
      const account = this.deps.settings().accounts.find((a) => a.id === accountId);
      if (!account) return;
      if (this.running.has(accountId)) this.again.add(accountId);
      else void this.syncAccount(account);
    }, delay);
    t.unref();
    this.soon.set(accountId, t);
  }

  statuses(): Record<string, AccountStatus> {
    return Object.fromEntries(this.deps.settings().accounts.map((a) => [a.id, this.status.get(a.id) ?? idle()]));
  }

  /** Sincroniza todas las cuentas a la vez (cada una, una sola vuelta a la vez). */
  async syncAll(): Promise<void> {
    const accounts = this.deps.settings().accounts;
    this.deps.store.dropAccountsExcept(accounts.map((a) => a.id));
    await Promise.all(accounts.map((a) => this.syncAccount(a)));
  }

  /** Pide una vuelta ya, salvo que la cuenta esté sincronizando o lo hiciera hace menos de 30 segundos. */
  requestSync(): void {
    const accounts = this.deps.settings().accounts;
    this.deps.store.dropAccountsExcept(accounts.map((a) => a.id));
    for (const a of accounts) {
      const last = this.status.get(a.id)?.lastSync;
      if (!this.running.has(a.id) && (!last || Date.now() - Date.parse(last) > 30_000)) void this.syncAccount(a);
    }
  }

  syncAccount(account: Account): Promise<void> {
    const current = this.running.get(account.id);
    if (current) return current;
    const run = this.run(account).finally(() => {
      this.running.delete(account.id);
      this.notify();
      if (this.again.delete(account.id)) this.syncSoon(account.id, 0);
    });
    this.running.set(account.id, run);
    return run;
  }

  private async run(account: Account): Promise<void> {
    const st: AccountStatus = { ...(this.status.get(account.id) ?? idle()), state: "syncing", folder: null, done: 0, pending: 0 };
    this.status.set(account.id, st);
    this.notify();
    const started = Date.now();
    try {
      await withConnection(account, this.deps.secrets, async (client) => {
        const allFolders = await client.list();
        const folders = syncedFolders(account, allFolders);
        if (account.gmail) this.deps.store.setLabels(account.id, gmailLabels(allFolders));
        const keep = new Set(folders.map((f) => f.path));
        for (const f of this.deps.store.folders(account.id)) if (!keep.has(f.path)) this.deps.store.dropFolder(account.id, f.path);
        const errors: string[] = [];
        const autoMoves: { from: string; to: string; uids: number[]; reason: "trusted" | "junk" }[] = [];
        const inboxPath = allFolders.find((f) => specialUseOf(f, account) === "\\Inbox")?.path ?? "INBOX";
        const junkPath = allFolders.find((f) => specialUseOf(f, account) === "\\Junk")?.path ?? null;
        for (const folder of folders) {
          st.folder = folder.path;
          try {
            const moved = await this.syncFolder(client, account, folder, st, inboxPath, junkPath);
            autoMoves.push(...moved);
          } catch (err) {
            errors.push(`${folder.path}: ${(err as Error).message}`);
          }
        }
        // Aplica las reglas de correo deseado / no deseado sobre los mensajes nuevos recién bajados.
        let didAutoMove = false;
        for (const move of autoMoves) {
          if (!move.uids.length || move.from === move.to) continue;
          try {
            const lock = await client.getMailboxLock(move.from);
            try {
              await client.messageMove(uidRange(move.uids), move.to, { uid: true });
              this.deps.store.delete(account.id, move.from, move.uids);
              didAutoMove = true;
              console.log(
                `Regla de ${move.reason === "trusted" ? "correo deseado" : "correo no deseado"} en «${account.id}»: ${move.uids.length} correo(s) de «${move.from}» a «${move.to}»`,
              );
            } finally {
              lock.release();
            }
          } catch (err) {
            console.error(`No se pudo aplicar regla de correo en «${account.id}» (${move.from} → ${move.to}): ${(err as Error).message}`);
          }
        }
        if (didAutoMove) this.again.add(account.id);
        if (errors.length) throw new Error(errors.join("; "));
      });
      Object.assign(st, { state: "idle", lastSync: new Date().toISOString(), lastError: null, folder: null });
      if (st.done) console.log(`Sincronizada «${account.id}»: ${st.done} correos nuevos en ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (err) {
      Object.assign(st, { state: "error", lastError: (err as Error).message, folder: null });
      console.error(`Error al sincronizar «${account.id}»: ${(err as Error).message}`);
    }
  }

  private async syncFolder(
    client: ImapFlow,
    account: Account,
    folder: ListResponse,
    st: AccountStatus,
    inboxPath: string,
    junkPath: string | null,
  ): Promise<{ from: string; to: string; uids: number[]; reason: "trusted" | "junk" }[]> {
    const store = this.deps.store;
    const prefs = this.deps.prefs;
    const toInbox: number[] = [];
    const toJunk: number[] = [];
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
      const known = store.folder(account.id, folder.path);
      if (known && known.uidValidity !== uidValidity) store.dropFolder(account.id, folder.path, true);
      const specialUse = specialUseOf(folder, account);
      const inDraftsFolder = specialUse === "\\Drafts";
      // La carpeta se registra antes de bajar nada, para que sus correos salgan en las vistas mientras llegan.
      store.setFolder({ account: account.id, path: folder.path, specialUse, uidValidity, lastSync: known?.lastSync ?? null });

      // Lo que hay aquí se mira antes que lo del servidor: lo que entre entretanto (antiguos que se están pidiendo) no se toca.
      const local = new Set(store.uids(account.id, folder.path));
      const since = new Date(windowStart());
      // En Borradores se sincronizan todos: en Exchange algunos borradores tienen fecha interna rara o más de 90 días.
      const criteria = inDraftsFolder ? { all: true } : { since };
      const inWindow = new Set((await client.search(criteria, { uid: true })) || []);
      const onServer = new Set(inWindow);
      for (const s of store.olderScopes(account.id, folder.path)) {
        for (const uid of (await client.search(scopeSearch(s.scope, s.since), { uid: true })) || []) onServer.add(uid);
      }
      const kept = store.kept(account.id, folder.path);
      if (kept.length) {
        const alive = new Set((await client.search({ uid: uidRange(kept) }, { uid: true })) || []);
        store.unkeep(account.id, folder.path, kept.filter((u) => !alive.has(u)));
        for (const uid of alive) onServer.add(uid);
      }

      const gone = [...local].filter((u) => !onServer.has(u));
      if (gone.length) store.delete(account.id, folder.path, gone);

      const existing = [...local].filter((u) => onServer.has(u));
      if (existing.length) {
        const before = store.flagStates(account.id, folder.path);
        const changed: FlagState[] = [];
        for await (const m of client.fetch(uidRange(existing), { uid: true, flags: true, labels: account.gmail }, { uid: true })) {
          const now = flagState(m, inDraftsFolder);
          const prev = before.get(m.uid);
          if (prev && !sameFlags(prev, now)) changed.push(now);
        }
        if (changed.length) store.updateFlags(account.id, folder.path, changed);
      }

      const fresh = [...onServer].filter((u) => !local.has(u)).sort((a, b) => b - a);
      st.pending += fresh.length;
      const ownAddr = account.address.toLowerCase();
      for (let i = 0; i < fresh.length; i += BATCH) {
        const batch = fresh.slice(i, i + BATCH);
        const downloaded = await downloadMessages(client, account, folder.path, uidValidity, batch, inDraftsFolder);
        store.insertMissing(downloaded);
        if (prefs) {
          for (const m of downloaded) {
            // Las reglas son para lo que llega, no para los antiguos que se han pedido.
            if (!inWindow.has(m.uid)) continue;
            const fromAddr = m.from?.address.toLowerCase();
            if (!fromAddr || fromAddr === ownAddr || m.draft) continue;
            const verdict = prefs.spamVerdict(fromAddr);
            if (verdict === "trusted" && specialUse === "\\Junk") {
              toInbox.push(m.uid);
            } else if (verdict === "junk" && junkPath) {
              const inInbox = account.gmail ? specialUse === "\\All" && m.labels.includes("\\Inbox") && !m.labels.includes("\\Sent") : specialUse === "\\Inbox";
              if (inInbox) toJunk.push(m.uid);
            }
          }
        }
        st.done += batch.length;
      }
      store.setFolder({ account: account.id, path: folder.path, specialUse, uidValidity, lastSync: Date.now() });
    } finally {
      lock.release();
    }
    const moves: { from: string; to: string; uids: number[]; reason: "trusted" | "junk" }[] = [];
    if (toInbox.length) moves.push({ from: folder.path, to: inboxPath, uids: toInbox, reason: "trusted" });
    if (toJunk.length && junkPath) moves.push({ from: folder.path, to: junkPath, uids: toJunk, reason: "junk" });
    return moves;
  }
}

/** Baja un lote de correos de la carpeta ya abierta en `client` en el formato que guarda Store. */
export async function downloadMessages(client: ImapFlow, account: Account, folder: string, uidValidity: string, uids: number[], inDraftsFolder = false): Promise<StoredMessage[]> {
  if (!uids.length) return [];
  const metas = await client.fetchAll(
    uidRange(uids),
    { uid: true, envelope: true, flags: true, internalDate: true, size: true, bodyStructure: true, labels: account.gmail, threadId: account.gmail, headers: ["references"] },
    { uid: true },
  );
  const small = metas.filter((m) => (m.size ?? 0) <= SMALL).map((m) => m.uid);
  const bodies = new Map<number, { text?: string; html?: string; reaction?: Reaction | null }>();
  if (small.length) {
    for await (const m of client.fetch(uidRange(small), { uid: true, source: true }, { uid: true })) {
      if (!m.source) continue;
      const parsed = await simpleParser(m.source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
      const reaction = parsed.attachments.find((a) => a.contentType === GMAIL_REACTION && a.contentDisposition !== "attachment");
      bodies.set(m.uid, {
        text: parsed.text || undefined,
        html: typeof parsed.html === "string" ? parsed.html : undefined,
        reaction: reaction ? gmailReaction(reaction.content) : null,
      });
    }
  }
  const out: StoredMessage[] = [];
  for (const m of metas) {
    const structure = walkStructure(m.bodyStructure);
    let body = bodies.get(m.uid);
    if (!body) {
      body = {};
      // Correo grande: solo sus partes de texto, sin bajar los adjuntos.
      for (const kind of ["text", "html"] as const) {
        const part = structure[kind];
        if (!part) continue;
        const dl = await client.download(String(m.uid), part, { uid: true });
        if ("content" in dl && dl.content) body[kind] = await streamToString(dl.content);
      }
    }
    const text = (body.text?.trim() ? body.text : body.html ? htmlToText(body.html) : "").slice(0, MAX_TEXT);
    const pgp: PgpKind | null =
      structure.pgp ??
      (text.includes("-----BEGIN PGP MESSAGE-----") ? "encrypted" : text.includes("-----BEGIN PGP SIGNED MESSAGE-----") ? "signed" : null);
    const env = m.envelope;
    const reaction = env?.inReplyTo && !pgp && !structure.attachments.length ? (body.reaction ?? outlookReaction(body.html, htmlToText)) : null;
    const date = m.internalDate ?? env?.date;
    out.push({
      account: account.id,
      folder,
      uidValidity,
      messageId: env?.messageId ?? null,
      inReplyTo: env?.inReplyTo ?? null,
      references: referencesHeader(m.headers),
      gmThreadId: m.threadId ?? null,
      date: date ? new Date(date).getTime() : Date.now(),
      from: address(env?.from?.[0]),
      to: addresses(env?.to),
      cc: addresses(env?.cc),
      subject: env?.subject ?? "",
      ...flagState(m, inDraftsFolder), // uid y marcas
      size: m.size ?? 0,
      snippet: pgp === "encrypted" ? "Correo cifrado con PGP" : reaction ? reactionText(reaction) : snippetOf(text),
      bodyText: structure.pgp === "encrypted" ? "" : text,
      bodyHtml: structure.pgp === "encrypted" ? null : (body.html ?? null),
      attachments: structure.attachments,
      inline: structure.inline,
      pgp,
      reaction,
    });
  }
  return out;
}

function idle(): AccountStatus {
  return { state: "idle", lastSync: null, lastError: null, folder: null, done: 0, pending: 0 };
}
