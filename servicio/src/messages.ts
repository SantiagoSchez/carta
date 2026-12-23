// Leer y buscar correo en directo por IMAP, sin copia local.

import { convert } from "html-to-text";
import type { FetchMessageObject, ImapFlow, MessageAddressObject, MessageStructureObject, SearchObject } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Account } from "./config.js";
import { resolveFolder, withImap } from "./imap.js";
import type { SecretStore } from "./secrets.js";

/** Referencia estable a un correo: cuenta, carpeta, UIDVALIDITY de la carpeta y UID. */
export interface MessageRef {
  account: string;
  folder: string;
  uidValidity: string;
  uid: number;
}

/** El identificador opaco que ven Claude y la PWA. */
export function encodeId(ref: MessageRef): string {
  return Buffer.from(JSON.stringify([ref.account, ref.folder, ref.uidValidity, ref.uid])).toString("base64url");
}

export function decodeId(id: string): MessageRef {
  try {
    const [account, folder, uidValidity, uid] = JSON.parse(Buffer.from(id, "base64url").toString()) as unknown[];
    if (typeof account === "string" && typeof folder === "string" && typeof uidValidity === "string" && typeof uid === "number") {
      return { account, folder, uidValidity, uid };
    }
  } catch {
    // cae al error de abajo
  }
  throw new Error(`«${id}» no es un identificador de correo válido`);
}

export interface SearchParams {
  folder?: string;
  query?: string;
  from?: string;
  to?: string;
  subject?: string;
  since?: string;
  before?: string;
  unread?: boolean;
  flagged?: boolean;
  limit?: number;
}

export interface MessageSummary {
  id: string;
  account: string;
  folder: string;
  date: string | null;
  from: string;
  to: string;
  cc: string;
  subject: string;
  messageId: string | null;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
}

export function buildCriteria(account: Account, p: SearchParams): SearchObject {
  const c: SearchObject = {};
  if (p.query) {
    // Gmail entiende su propia sintaxis de búsqueda («from:x has:attachment»); los demás, texto en cabeceras y cuerpo.
    if (account.gmail) c.gmraw = p.query;
    else c.text = p.query;
  }
  if (p.from) c.from = p.from;
  if (p.to) c.to = p.to;
  if (p.subject) c.subject = p.subject;
  if (p.since) c.since = new Date(p.since);
  if (p.before) c.before = new Date(p.before);
  if (p.unread !== undefined) c.seen = !p.unread;
  if (p.flagged !== undefined) c.flagged = p.flagged;
  return Object.keys(c).length ? c : { all: true };
}

export async function searchMessages(account: Account, secrets: SecretStore, p: SearchParams): Promise<MessageSummary[]> {
  const limit = Math.min(Math.max(p.limit ?? 20, 1), 100);
  return withImap(account, secrets, async (client) => {
    const folder = await resolveFolder(client, p.folder, account);
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const uids = (await client.search(buildCriteria(account, p), { uid: true })) || [];
      // Los UID crecen con la llegada: los más altos son los más recientes.
      const newest = [...uids].sort((a, b) => b - a).slice(0, limit);
      if (!newest.length) return [];
      const uidValidity = mailboxUidValidity(client);
      const msgs = await client.fetchAll(newest, SUMMARY_QUERY, { uid: true });
      return msgs.map((m) => summarize(account.id, folder, uidValidity, m)).sort(byDateDesc);
    } finally {
      lock.release();
    }
  });
}

const SUMMARY_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true } as const;

function mailboxUidValidity(client: ImapFlow): string {
  const mailbox = client.mailbox;
  if (!mailbox) throw new Error("No hay carpeta abierta");
  return String(mailbox.uidValidity);
}

export function byDateDesc(a: { date: string | null }, b: { date: string | null }): number {
  return (b.date ?? "").localeCompare(a.date ?? "");
}

function summarize(account: string, folder: string, uidValidity: string, m: FetchMessageObject): MessageSummary {
  const env = m.envelope;
  const flags = m.flags ?? new Set<string>();
  const date = m.internalDate ?? env?.date;
  return {
    id: encodeId({ account, folder, uidValidity, uid: m.uid }),
    account,
    folder,
    date: date ? new Date(date).toISOString() : null,
    from: formatEnvelopeAddresses(env?.from),
    to: formatEnvelopeAddresses(env?.to),
    cc: formatEnvelopeAddresses(env?.cc),
    subject: env?.subject ?? "",
    messageId: env?.messageId ?? null,
    unread: !flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    answered: flags.has("\\Answered"),
    hasAttachments: hasAttachment(m.bodyStructure),
  };
}

function formatEnvelopeAddresses(list: MessageAddressObject[] | undefined): string {
  return (list ?? []).map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? ""))).join(", ");
}

function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.disposition === "attachment") return true;
  return (node.childNodes ?? []).some(hasAttachment);
}

/** Abre la carpeta del correo, comprueba que el identificador sigue valiendo y devuelve el correo analizado. */
export async function fetchParsed(account: Account, secrets: SecretStore, ref: MessageRef): Promise<{ parsed: ParsedMail; flags: Set<string> }> {
  return withImap(account, secrets, async (client) => {
    const lock = await client.getMailboxLock(ref.folder, { readOnly: true });
    try {
      if (mailboxUidValidity(client) !== ref.uidValidity) {
        throw new Error("La carpeta ha cambiado desde la búsqueda (UIDVALIDITY distinto): vuelve a buscar el correo");
      }
      const msg = await client.fetchOne(String(ref.uid), { uid: true, source: true, flags: true }, { uid: true });
      if (!msg || !msg.source) throw new Error("El correo ya no existe en esa carpeta");
      return { parsed: await simpleParser(msg.source), flags: msg.flags ?? new Set<string>() };
    } finally {
      lock.release();
    }
  });
}

/** Busca un correo por su cabecera Message-ID en la bandeja de entrada, Enviados, Archivo y (en Gmail) Todos. */
export async function findByMessageId(account: Account, secrets: SecretStore, messageId: string): Promise<MessageRef | null> {
  const mid = messageId.trim().startsWith("<") ? messageId.trim() : `<${messageId.trim()}>`;
  return withImap(account, secrets, async (client) => {
    const candidates = account.gmail ? ["all"] : ["inbox", "sent", "archive"];
    for (const name of candidates) {
      let folder: string;
      try {
        folder = await resolveFolder(client, name, account);
      } catch {
        continue; // la cuenta no tiene esa carpeta
      }
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const uids = (await client.search({ header: { "message-id": mid } }, { uid: true })) || [];
        const uid = uids.at(-1);
        if (uid !== undefined) return { account: account.id, folder, uidValidity: mailboxUidValidity(client), uid };
      } finally {
        lock.release();
      }
    }
    return null;
  });
}

const MAX_TEXT = 40_000;

export function formatAddresses(a: AddressObject | AddressObject[] | undefined): string {
  if (!a) return "";
  return (Array.isArray(a) ? a : [a]).map((x) => x.text).join(", ");
}

/** Texto del correo para leerlo: el text/plain si lo hay; si no, el HTML pasado a texto. */
export function bodyText(parsed: ParsedMail): string {
  if (parsed.text?.trim()) return parsed.text;
  if (parsed.html) return convert(parsed.html, { wordwrap: false, selectors: [{ selector: "img", format: "skip" }] });
  return "";
}

export function attachmentsOf(parsed: ParsedMail) {
  return parsed.attachments
    .filter((a) => a.contentDisposition === "attachment" || !a.related)
    .map((a) => ({ filename: a.filename ?? "(sin nombre)", contentType: a.contentType, size: a.size }));
}

export function formatMessage(id: string, ref: MessageRef, parsed: ParsedMail, flags: Set<string>) {
  const text = bodyText(parsed);
  return {
    id,
    account: ref.account,
    folder: ref.folder,
    date: parsed.date?.toISOString() ?? null,
    from: formatAddresses(parsed.from),
    replyTo: formatAddresses(parsed.replyTo),
    to: formatAddresses(parsed.to),
    cc: formatAddresses(parsed.cc),
    subject: parsed.subject ?? "",
    messageId: parsed.messageId ?? null,
    inReplyTo: parsed.inReplyTo ?? null,
    unread: !flags.has("\\Seen"),
    answered: flags.has("\\Answered"),
    attachments: attachmentsOf(parsed),
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n[… recortado: ${text.length} caracteres en total]` : text,
  };
}

export function referencesOf(parsed: ParsedMail): string[] {
  const refs = parsed.references;
  return Array.isArray(refs) ? refs : refs ? refs.split(/\s+/).filter(Boolean) : [];
}

/**
 * Los correos del hilo de un correo: los que cita en References/In-Reply-To y las respuestas que lo citan,
 * buscados en la carpeta del correo y en Enviados (en Gmail, en Todos). Del más antiguo al más reciente.
 */
export async function threadOf(account: Account, secrets: SecretStore, ref: MessageRef, parsed: ParsedMail): Promise<MessageSummary[]> {
  const ids = [...new Set([...referencesOf(parsed), parsed.inReplyTo, parsed.messageId].filter((x): x is string => !!x))].slice(-15);
  if (!ids.length) return [];
  const root = ids[0]!;
  const criteria: SearchObject = {
    or: [...ids.map((mid) => ({ header: { "message-id": mid } })), { header: { references: root } }],
  };
  return withImap(account, secrets, async (client) => {
    const folders = new Set<string>();
    for (const name of account.gmail ? ["all"] : [ref.folder, "inbox", "sent"]) {
      try {
        folders.add(await resolveFolder(client, name));
      } catch {
        // la cuenta no tiene esa carpeta
      }
    }
    const found = new Map<string, MessageSummary>();
    for (const folder of folders) {
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const uids = (await client.search(criteria, { uid: true })) || [];
        if (!uids.length) continue;
        const uidValidity = mailboxUidValidity(client);
        for (const m of await client.fetchAll(uids.slice(-50), SUMMARY_QUERY, { uid: true })) {
          const s = summarize(account.id, folder, uidValidity, m);
          // El mismo correo puede estar en dos carpetas (Gmail, o una copia en Enviados): uno por Message-ID.
          found.set(s.messageId ?? s.id, s);
        }
      } finally {
        lock.release();
      }
    }
    return [...found.values()].sort((a, b) => -byDateDesc(a, b));
  });
}
