// Escribir desde la PWA: preparar el cuerpo con el que se abre el editor (firma y cita), guardar el borrador en el
// servidor mientras se escribe y enviar por SMTP. Solo lo usa la PWA, con su sesión: el MCP no envía (Claude nunca
// envía).
//
// El editor de la PWA manda el cuerpo entero en HTML, con la firma y la cita dentro, como Outlook. Aquí se limpia, se
// cambian sus imágenes por partes cid: (las pegadas en data:, las de la firma y las del correo citado, que el editor
// enseña con la dirección /api/messages/…/parts/… de este servidor) y se compone el MIME.
//
// Después de enviar: la marca de respondido o reenviado en el original, el borrador fuera y la copia en Enviados.
// Gmail guarda solo la copia de lo que sale por su SMTP. De los demás, la primera vez se mira si la ha guardado el
// servidor y, si no aparece, se deja con APPEND; lo aprendido queda en las preferencias para las siguientes.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import addressparser from "nodemailer/lib/addressparser/index.js";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type Mail from "nodemailer/lib/mailer/index.js";
import { accessToken } from "./auth/microsoft.js";
import { escapeHtml, replySubject, textToHtml } from "./compose.js";
import { findAccount, type Account } from "./config.js";
import { cutElements, cutTags, innerBody, toText } from "./html.js";
import { resolveFolder, withImap } from "./imap.js";
import { fontStyle } from "./markdown.js";
import { decodeId, encodeId, type MessageRef } from "./messages.js";
import { assembleProtectedMime, Pgp, protectMime } from "./pgp.js";
import type { PwaContext } from "./pwa.js";
import { requireSecret } from "./secrets.js";
import { loadSignature, signatureImageUrls } from "./signatures.js";
import type { Address, StoredMessage } from "./store.js";
import { downloadMessages } from "./sync.js";
import { HttpError } from "./web.js";

// Cuando un borrador se sustituye al guardar una revisión nueva, su id antiguo cambia (nuevo UID en IMAP).
// Recordar el salto un rato evita 404 al volver atrás con el navegador o abrir un enlace recién quedado viejo.
const MAX_REPLACED = 200;
const replacedDrafts = new Map<string, string>();

function rememberReplacedDraft(oldId: string, newId: string): void {
  if (!oldId || !newId || oldId === newId) return;
  replacedDrafts.delete(oldId);
  replacedDrafts.set(oldId, newId);
  if (replacedDrafts.size > MAX_REPLACED) {
    const first = replacedDrafts.keys().next().value;
    if (first !== undefined) replacedDrafts.delete(first);
  }
}

export function resolveReplacedDraftId(id: string): string {
  let cur = id;
  const seen = new Set<string>([cur]);
  while (replacedDrafts.has(cur)) {
    const next = replacedDrafts.get(cur)!;
    if (seen.has(next)) break;
    seen.add(next);
    cur = next;
  }
  return cur;
}

export type AttachmentRef = { upload: string } | { message: string; part: string };

export interface Outgoing {
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  /** Correo al que se responde (su id): da las cabeceras del hilo y recibe la marca de respondido. */
  replyTo?: string;
  /** Correo que se reenvía: recibe la marca de reenviado. */
  forwardOf?: string;
  /** Cabeceras del hilo de un borrador que se abre (las de un borrador de Claude, por ejemplo). */
  thread?: { inReplyTo: string | null; references: string | null };
  attachments: AttachmentRef[];
  /** El borrador que este sustituye: se borra al guardar el siguiente o al enviar. */
  replaces?: { id?: string | null; messageId?: string | null; account?: string };
  /** Firma y/o cifrado OpenPGP (PGP/MIME) al enviar. */
  pgp?: { sign?: boolean; encrypt?: boolean };
  /** Con seguimiento de aperturas, si está configurado (tracking.ts). */
  track?: boolean;
}

export interface ComposeStart {
  account: string;
  /** La fuente de la cuenta: la del editor al escribir. */
  font: { family: string; size: string };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: { ref: AttachmentRef; filename: string; size: number; contentType: string }[];
  replyTo?: string;
  forwardOf?: string;
  thread?: { inReplyTo: string | null; references: string | null };
  replaces?: { id: string; messageId: string | null };
  /** Estado PGP de la cuenta con la que se abre el editor. */
  pgp?: { available: boolean; signByDefault: boolean; fingerprint?: string };
}

export type ComposeMode = "new" | "reply" | "replyall" | "forward" | "draft";

function stored(ctx: PwaContext, id: string): { ref: MessageRef; msg: StoredMessage } {
  let ref: MessageRef;
  try {
    ref = decodeId(id);
  } catch (err) {
    throw new HttpError(404, (err as Error).message);
  }
  const msg = ctx.store.get(ref);
  if (!msg) throw new HttpError(404, "Ese correo no está en la copia local (es antiguo, o se borró o movió)");
  return { ref, msg };
}

function accountOf(ctx: PwaContext, id: string): Account {
  try {
    return findAccount(ctx.settings, id);
  } catch (err) {
    throw new HttpError(404, (err as Error).message);
  }
}

function fmt(a: Address): string {
  return a.name ? `"${a.name.replace(/"/g, "'")}" <${a.address}>` : a.address;
}

function dataUri(contentType: string, content: Buffer): string {
  return `data:${contentType};base64,${content.toString("base64")}`;
}

/** La firma, con sus imágenes dentro (data:), para el editor: al enviar vuelven a ser partes cid:. */
function signatureHtml(ctx: PwaContext, account: Account, kind: "new" | "reply"): string {
  const sig = loadSignature(ctx.dataDir, account.id, kind);
  if (!sig) return "";
  let html = sig.html;
  for (const img of sig.images) {
    const content = img.content ?? readFileSync(img.path!);
    html = html.split(`cid:${img.cid}`).join(dataUri(img.contentType, content));
  }
  return `<div class="signature">${html}</div>`;
}

function blank(account: Account): string {
  return `<div style="${fontStyle(account.font)}"><br></div>`;
}

function dateEs(ms: number): string {
  return new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Madrid" }).format(new Date(ms));
}

function people(list: Address[]): string {
  return list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join("; ");
}

/** El cuerpo HTML de un correo guardado, sin html/head/body pero con sus estilos, y sus cid: como direcciones de este servidor. */
function bodyForEditor(id: string, msg: StoredMessage, font: Account["font"]): string {
  if (msg.pgp === "encrypted" && !msg.bodyHtml && !msg.bodyText) return textToHtml("[Mensaje cifrado con PGP]", font);
  if (!msg.bodyHtml) return textToHtml(msg.bodyText, font);
  const styles = cutElements(msg.bodyHtml, "style").cut.join("\n");
  let html = cutElements(cutElements(innerBody(msg.bodyHtml), "head").rest, "style|script").rest;
  for (const p of msg.inline) {
    if (p.cid) html = html.replace(new RegExp(`cid:${p.cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi"), `/api/messages/${id}/parts/${encodeURIComponent(p.part)}`);
  }
  return `${styles}${html}`;
}

/** La cita de una respuesta o un reenvío, como la pone Outlook en español: una raya, la cabecera y el original. */
function quote(id: string, msg: StoredMessage, account: Account): string {
  const rows: [string, string][] = [
    ["De", msg.from ? people([msg.from]) : ""],
    ["Enviado", dateEs(msg.date)],
    ["Para", people(msg.to)],
    ...(msg.cc.length ? ([["CC", people(msg.cc)]] as [string, string][]) : []),
    ["Asunto", msg.subject],
  ];
  const head = `<div style="${fontStyle(account.font)}">${rows.map(([k, v]) => `<b>${k}:</b> ${escapeHtml(v)}`).join("<br>")}</div>`;
  return `${blank(account)}<hr style="display:inline-block;width:98%">${head}${blank(account)}<div class="quoted">${bodyForEditor(id, msg, account.font)}</div>`;
}

async function downloadPart(client: ImapFlow, uid: number, part: string): Promise<Buffer> {
  const dl = await client.download(String(uid), part, { uid: true });
  if (!("content" in dl) || !dl.content) throw new HttpError(404, "El servidor no tiene esa parte del correo");
  const chunks: Buffer[] = [];
  for await (const c of dl.content) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

interface FetchedPart {
  content: Buffer;
  filename: string;
  contentType: string;
}

/** Baja partes de correos guardados, con una conexión por cuenta. */
async function fetchParts(ctx: PwaContext, wanted: { message: string; part: string }[]): Promise<Map<string, FetchedPart>> {
  const out = new Map<string, FetchedPart>();
  const byAccount = new Map<string, { message: string; part: string; ref: MessageRef; msg: StoredMessage }[]>();
  for (const w of wanted) {
    const key = `${w.message}/${w.part}`;
    if (out.has(key)) continue;
    const { ref, msg } = stored(ctx, w.message);
    byAccount.set(ref.account, [...(byAccount.get(ref.account) ?? []), { ...w, ref, msg }]);
  }
  for (const [accountId, items] of byAccount) {
    await withImap(accountOf(ctx, accountId), ctx.secrets, async (client) => {
      for (const it of items) {
        const known = [...it.msg.attachments, ...it.msg.inline].find((p) => p.part === it.part);
        if (!known) throw new HttpError(404, "Ese correo no tiene esa parte");
        const lock = await client.getMailboxLock(it.ref.folder, { readOnly: true });
        try {
          if (String(client.mailbox && client.mailbox.uidValidity) !== it.ref.uidValidity) throw new HttpError(409, "La carpeta del original ha cambiado: vuelve a abrirlo");
          out.set(`${it.message}/${it.part}`, { content: await downloadPart(client, it.ref.uid, it.part), filename: known.filename, contentType: known.contentType });
        } finally {
          lock.release();
        }
      }
    });
  }
  return out;
}

/** Lo que hay que preguntar al servidor y no está en la copia: Reply-To y CCO. */
async function envelope(ctx: PwaContext, ref: MessageRef): Promise<{ replyTo: Address[]; bcc: Address[] } | null> {
  try {
    return await withImap(accountOf(ctx, ref.account), ctx.secrets, async (client) => {
      const lock = await client.getMailboxLock(ref.folder, { readOnly: true });
      try {
        const m = await client.fetchOne(String(ref.uid), { envelope: true }, { uid: true });
        const list = (x: { name?: string; address?: string }[] | undefined) => (x ?? []).filter((a) => a.address).map((a) => ({ name: a.name ?? "", address: a.address! }));
        return m ? { replyTo: list(m.envelope?.replyTo), bcc: list(m.envelope?.bcc) } : null;
      } finally {
        lock.release();
      }
    });
  } catch (err) {
    console.warn(`No se ha podido leer el sobre del original: ${(err as Error).message}`);
    return null;
  }
}

/** Para y CC de una respuesta: Reply-To o el remitente; con «a todos», también Para y CC, sin las direcciones propias. */
export function replyRecipients(msg: Pick<StoredMessage, "from" | "to" | "cc">, replyTo: Address[], own: string[], all: boolean): { to: string[]; cc: string[] } {
  const mine = new Set(own.map((a) => a.toLowerCase()));
  const seen = new Set<string>();
  const take = (list: Address[], keepMine = false) =>
    list.filter((a) => {
      const k = a.address.toLowerCase();
      if (seen.has(k) || (!keepMine && mine.has(k))) return false;
      seen.add(k);
      return true;
    });
  const primary = replyTo.length ? replyTo : msg.from ? [msg.from] : [];
  // Responder a uno propio (de Enviados) es volver a escribir a sus destinatarios.
  const fromMe = primary.length > 0 && primary.every((a) => mine.has(a.address.toLowerCase()));
  const to = take(fromMe ? msg.to : primary, !fromMe);
  const cc = all ? take([...(fromMe ? [] : msg.to), ...msg.cc]) : [];
  return { to: to.map(fmt), cc: cc.map(fmt) };
}

/** «RV: » delante, como Outlook en español, salvo que ya lo lleve. */
export function forwardSubject(original: string): string {
  const s = original.trim();
  return /^(rv|fw|fwd)\s*:/i.test(s) ? s : `RV: ${s}`;
}

/** Con qué se abre el editor. */
export async function composeStart(ctx: PwaContext, mode: ComposeMode, id?: string, accountId?: string): Promise<ComposeStart & { signatureImages: string[] }> {
  const start = await startFor(ctx, mode, id, accountId);
  const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
  const own = await pgp.ownKeyInfo(start.account);
  // Las de todas las cuentas: al cambiar de cuenta, la firma nueva entra en el mismo editor.
  return {
    ...start,
    pgp: own ? { available: true, signByDefault: own.signByDefault, fingerprint: own.fingerprint } : { available: false, signByDefault: false },
    signatureImages: signatureImageUrls(ctx.dataDir, ctx.settings.accounts.map((a) => a.id)),
  };
}

async function startFor(ctx: PwaContext, mode: ComposeMode, id?: string, accountId?: string): Promise<ComposeStart> {
  if (mode === "new") {
    const account = accountId ? accountOf(ctx, accountId) : ctx.settings.accounts[0];
    if (!account) throw new HttpError(409, "Añade una cuenta en Ajustes para escribir");
    const sig = signatureHtml(ctx, account, "new");
    return { account: account.id, font: account.font, to: [], cc: [], bcc: [], subject: "", html: `${blank(account)}${blank(account)}${sig}`, attachments: [] };
  }
  if (!id) throw new HttpError(400, "Falta el correo");
  const effectiveId = mode === "draft" ? resolveReplacedDraftId(id) : id;
  const { ref, msg } = stored(ctx, effectiveId);
  const account = accountOf(ctx, ref.account);
  const own = [account.address, ...ctx.settings.accounts.map((a) => a.address)];

  if (mode === "draft") {
    const env = await envelope(ctx, ref);
    // Las imágenes y adjuntos del borrador se copian: al guardar el siguiente, este se borra y sus partes con él.
    const parts = await fetchParts(ctx, [...msg.inline, ...msg.attachments].map((p) => ({ message: effectiveId, part: p.part })));
    let html = bodyForEditor(effectiveId, msg, account.font);
    for (const p of msg.inline) {
      const got = parts.get(`${effectiveId}/${p.part}`);
      if (got) html = html.split(`/api/messages/${effectiveId}/parts/${encodeURIComponent(p.part)}`).join(dataUri(got.contentType, got.content));
    }
    const attachments = msg.attachments.map((p) => {
      const got = parts.get(`${effectiveId}/${p.part}`)!;
      const up = ctx.uploads.put(p.filename || "adjunto", got.content);
      return { ref: { upload: up.id } as AttachmentRef, filename: up.filename, size: up.size, contentType: p.contentType };
    });
    const original = msg.inReplyTo ? ctx.store.byMessageId(account.id, msg.inReplyTo) : null;
    return {
      account: account.id,
      font: account.font,
      to: msg.to.map(fmt),
      cc: msg.cc.map(fmt),
      bcc: (env?.bcc ?? []).map(fmt),
      subject: msg.subject,
      html,
      attachments,
      ...(original ? { replyTo: original } : {}),
      thread: { inReplyTo: msg.inReplyTo, references: msg.references },
      replaces: { id: effectiveId, messageId: msg.messageId },
    };
  }

  const sig = signatureHtml(ctx, account, "reply");
  const html = `${blank(account)}${blank(account)}${sig}${quote(id, msg, account)}`;
  if (mode === "forward") {
    return {
      account: account.id,
      font: account.font,
      to: [],
      cc: [],
      bcc: [],
      subject: forwardSubject(msg.subject),
      html,
      attachments: msg.attachments.map((p) => ({ ref: { message: id, part: p.part }, filename: p.filename, size: p.size, contentType: p.contentType })),
      forwardOf: id,
    };
  }
  const env = await envelope(ctx, ref);
  const { to, cc } = replyRecipients(msg, env?.replyTo ?? [], own, mode === "replyall");
  return {
    account: account.id,
    font: account.font,
    to,
    cc,
    bcc: [],
    subject: replySubject(msg.subject),
    html,
    attachments: [],
    replyTo: id,
    ...(msg.messageId ? { thread: { inReplyTo: msg.messageId, references: [msg.references, msg.messageId].filter(Boolean).join(" ") } } : {}),
  };
}

/** Quita del HTML lo que no puede ir en un correo: scripts, marcos, formularios y manejadores de eventos. */
export function cleanHtml(html: string): string {
  const { rest } = cutElements(html, "script|iframe|frame|frameset|object|embed|applet|form");
  // (?<!\s): los espacios seguidos se miran una vez, y no desde cada uno.
  return cutTags(rest, "script|iframe|frame|object|embed|applet|base|meta|link")
    .replace(/(?<!\s)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2')
    .replace(/(?<!\s)\s+contenteditable\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

const DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i;
const PART_URL = /^(?:https?:\/\/[^/]+)?\/api\/messages\/([A-Za-z0-9_-]+)\/parts\/([^?#]+)/;

/** Cambia las imágenes del cuerpo por partes cid: y devuelve las partes que hay que adjuntar. */
export async function embedBodyImages(html: string, domain: string, fetch: (wanted: { message: string; part: string }[]) => Promise<Map<string, FetchedPart>>): Promise<{ html: string; inline: Mail.Attachment[] }> {
  const ATTR = /(\s(?:src|background)\s*=\s*)(["'])(.*?)\2/gi;
  const wanted = [...html.matchAll(ATTR)].map((m) => PART_URL.exec(m[3]!.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ message: m[1]!, part: decodeURIComponent(m[2]!) }));
  const parts = wanted.length ? await fetch(wanted) : new Map<string, FetchedPart>();
  const inline: Mail.Attachment[] = [];
  const bySource = new Map<string, string>();
  const cidFor = (key: string, make: () => Omit<Mail.Attachment, "cid">) => {
    let cid = bySource.get(key);
    if (!cid) {
      cid = `img${inline.length + 1}.${randomUUID().slice(0, 8)}@${domain}`;
      bySource.set(key, cid);
      inline.push({ ...make(), cid, contentDisposition: "inline" });
    }
    return cid;
  };
  const out = html.replace(ATTR, (whole, pre: string, q: string, src: string) => {
    const v = src.trim();
    const data = DATA_IMAGE.exec(v);
    if (data) {
      const type = data[1]!.toLowerCase();
      const cid = cidFor(v, () => ({ filename: `imagen${inline.length + 1}.${type.split("/")[1]!.replace(/\W.*$/, "")}`, contentType: type, content: Buffer.from(data[2]!, "base64") }));
      return `${pre}${q}cid:${cid}${q}`;
    }
    const part = PART_URL.exec(v);
    if (part) {
      const got = parts.get(`${part[1]}/${decodeURIComponent(part[2]!)}`);
      if (!got) return whole;
      const cid = cidFor(`${part[1]}/${part[2]}`, () => ({ filename: got.filename, contentType: got.contentType, content: got.content }));
      return `${pre}${q}cid:${cid}${q}`;
    }
    return whole;
  });
  return { html: out, inline };
}

/** Direcciones de un campo: acepta «Nombre <a@b>», «a@b» y listas separadas por comas o punto y coma. */
export function parseAddresses(list: string[], field: string, strict = true): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const item of list) {
    for (const a of addressparser(item.replace(/;/g, ","), { flatten: true })) {
      if (!a.address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.address)) {
        if (strict) throw new HttpError(400, `${field}: «${a.address || a.name || item}» no es una dirección de correo`);
        continue;
      }
      out.push({ name: a.name, address: a.address });
    }
  }
  return out;
}

/** Las cabeceras del hilo: las del correo al que se responde, si está en la copia, o las que trae el editor. */
function threadOf(ctx: PwaContext, input: Outgoing): { inReplyTo?: string; references?: string } {
  let orig: StoredMessage | null = null;
  try {
    orig = input.replyTo ? ctx.store.get(decodeId(input.replyTo)) : null;
  } catch {
    // Un id que no vale: quedan las del editor.
  }
  if (orig?.messageId) return { inReplyTo: orig.messageId, references: [orig.references, orig.messageId].filter(Boolean).join(" ") };
  if (input.thread?.inReplyTo) return { inReplyTo: input.thread.inReplyTo, references: input.thread.references ?? input.thread.inReplyTo };
  return {};
}

const MAX_ATTACHMENTS = 25 * 1024 * 1024;

export interface Frozen {
  html: string;
  thread?: Outgoing["thread"];
  files: { filename: string; content: Buffer }[];
}

/** Lo que se está escribiendo, sin depender de nada más: sus adjuntos y las imágenes del cuerpo, ya bajados, y las
 *  cabeceras del hilo. Para guardarlo y enviarlo otro día, cuando el original o las subidas pueden no estar. */
export async function freeze(ctx: PwaContext, input: Outgoing): Promise<Frozen> {
  const account = accountOf(ctx, input.account);
  if (!account.smtp) throw new HttpError(409, `La cuenta ${account.address} no tiene servidor SMTP: añádelo en Ajustes`);
  if (![...parseAddresses(input.to, "Para"), ...parseAddresses(input.cc, "CC"), ...parseAddresses(input.bcc, "CCO")].length) throw new HttpError(400, "Falta a quién enviarlo");
  const SRC = /(\s(?:src|background)\s*=\s*)(["'])(.*?)\2/gi;
  const clean = cleanHtml(input.html);
  const images = [...clean.matchAll(SRC)].flatMap((m) => {
    const part = PART_URL.exec(m[3]!.trim());
    return part ? [{ message: part[1]!, part: decodeURIComponent(part[2]!) }] : [];
  });
  const attached = input.attachments.filter((a): a is { message: string; part: string } => "message" in a);
  const parts = images.length || attached.length ? await fetchParts(ctx, [...images, ...attached]) : new Map<string, FetchedPart>();
  const html = clean.replace(SRC, (whole, pre: string, q: string, src: string) => {
    const part = PART_URL.exec(src.trim());
    const got = part && parts.get(`${part[1]}/${decodeURIComponent(part[2]!)}`);
    return got ? `${pre}${q}${dataUri(got.contentType, got.content)}${q}` : whole;
  });
  const files = input.attachments.map((a) => {
    if ("message" in a) {
      const got = parts.get(`${a.message}/${a.part}`)!;
      return { filename: got.filename || "adjunto", content: got.content };
    }
    const up = ctx.uploads.get(a.upload);
    return { filename: up.filename, content: readFileSync(up.path) };
  });
  if (files.reduce((n, f) => n + f.content.length, 0) > MAX_ATTACHMENTS) throw new HttpError(413, "Los adjuntos pasan de 25 MB, el máximo de un correo");
  const thread = threadOf(ctx, input);
  return { html, files, ...(thread.inReplyTo ? { thread: { inReplyTo: thread.inReplyTo, references: thread.references ?? null } } : {}) };
}

interface Built {
  raw: Buffer;
  messageId: string;
  envelope: { from: string; to: string[] };
  to: { name: string; address: string }[];
  cc: { name: string; address: string }[];
  bcc: { name: string; address: string }[];
}

async function build(ctx: PwaContext, account: Account, input: Outgoing, keepBcc: boolean, needRecipients = true, quotedPrintable = false, pixel = ""): Promise<Built> {
  const to = parseAddresses(input.to, "Para", needRecipients);
  const cc = parseAddresses(input.cc, "CC", needRecipients);
  const bcc = parseAddresses(input.bcc, "CCO", needRecipients);
  const domain = account.address.split("@")[1] ?? "localhost";
  const messageId = `<${randomUUID()}@${domain}>`;

  // Lo citado puede llevar la imagen de seguimiento de un correo propio anterior.
  const own = ctx.tracking ? ctx.tracking.strip(input.html) : input.html;
  const { html, inline } = await embedBodyImages(cleanHtml(own), domain, (w) => fetchParts(ctx, w));
  const attachments: Mail.Attachment[] = [...inline];
  const fromMessages = input.attachments.filter((a): a is { message: string; part: string } => "message" in a);
  const fetched = fromMessages.length ? await fetchParts(ctx, fromMessages) : new Map<string, FetchedPart>();
  let total = 0;
  for (const a of input.attachments) {
    if ("upload" in a) {
      const up = ctx.uploads.get(a.upload);
      total += up.size;
      attachments.push({ filename: up.filename, path: up.path });
    } else {
      const got = fetched.get(`${a.message}/${a.part}`)!;
      total += got.content.length;
      attachments.push({ filename: got.filename, content: got.content, contentType: got.contentType });
    }
  }
  if (total > MAX_ATTACHMENTS) throw new HttpError(413, "Los adjuntos pasan de 25 MB, el máximo de un correo");

  const thread = threadOf(ctx, input);

  const node = new MailComposer({
    from: { name: account.fromName, address: account.address },
    to,
    cc,
    bcc,
    subject: input.subject,
    messageId,
    date: new Date(),
    html: `<html><head><meta charset="utf-8"></head><body>${html}${pixel}</body></html>`,
    text: toText(html, { wordwrap: 78, selectors: [{ selector: "img", format: "skip" }] }),
    ...(quotedPrintable ? { textEncoding: "quoted-printable" as const } : {}),
    attachments,
    ...thread,
  }).compile();
  // En el borrador y en la copia de Enviados el CCO se tiene que ver; en lo que sale por SMTP, no.
  (node as unknown as { keepBcc: boolean }).keepBcc = keepBcc;
  const raw = await new Promise<Buffer>((resolve, reject) => node.build((err, buf) => (err ? reject(err) : resolve(buf))));
  const recipients = [...to, ...cc, ...bcc].map((a) => a.address);
  if (needRecipients && !recipients.length) throw new HttpError(400, "Falta a quién enviarlo");
  return { raw, messageId, envelope: { from: account.address, to: recipients }, to, cc, bcc };
}

function normMsgId(id: string | null | undefined): string {
  return (id ?? "").trim().replace(/^<|>$/g, "").toLowerCase();
}

/** Los UID de la carpeta con este Message-ID (sin SEARCH HEADER, que Exchange no siempre admite). */
async function findByMessageId(client: ImapFlow, messageId: string, days: number | null = 3): Promise<number[]> {
  const target = normMsgId(messageId);
  if (!target) return [];
  const criteria = days === null ? { all: true } : { since: new Date(Date.now() - days * 24 * 60 * 60_000) };
  const uids = (await client.search(criteria, { uid: true })) || [];
  if (!uids.length) return [];
  const found: number[] = [];
  for await (const m of client.fetch(uids.slice(-200).join(","), { envelope: true }, { uid: true })) {
    if (normMsgId(m.envelope?.messageId) === target) found.push(m.uid);
  }
  return found;
}

/** La cuenta en la que está ese borrador: no es la del correo si se ha cambiado «De» después de guardarlo. */
export function draftOwner(ctx: Pick<PwaContext, "settings">, account: Account, replaces: Outgoing["replaces"]): Account {
  let id = replaces?.account;
  try {
    if (replaces?.id) id = decodeId(replaces.id).account;
  } catch {
    // Un id que no vale: queda la que diga el editor.
  }
  return ctx.settings.accounts.find((a) => a.id === id) ?? account;
}

/**
 * Borra un borrador del servidor IMAP y de la copia local.
 * En Gmail, expungar en [Gmail]/Todos (\All) no borra nada: hay que borrar el mismo correo (por X-GM-MSGID /
 * emailId o Message-ID) dentro de [Gmail]/Borradores (\Drafts) o moverlo a la papelera.
 */
export async function deleteDraftOnServer(ctx: PwaContext, from: Account, replaces: Outgoing["replaces"]): Promise<boolean> {
  if (!replaces?.id && !replaces?.messageId) return false;
  const account = draftOwner(ctx, from, replaces);
  if (account.id !== from.id) ctx.syncer.syncSoon(account.id, 2_000);
  let deleted = false;
  await withImap(account, ctx.secrets, async (client) => {
    let draftsFolder: string | null = null;
    const getDraftsFolder = async () => {
      if (draftsFolder !== null) return draftsFolder;
      try {
        draftsFolder = await resolveFolder(client, "drafts", account);
      } catch {
        draftsFolder = "";
      }
      return draftsFolder;
    };

    let gmailEmailId: string | null = null;
    let fallbackMessageId = replaces.messageId ?? null;

    if (replaces.id) {
      const ref = decodeId(replaces.id);
      if (ref.account === account.id) {
        const drafts = await getDraftsFolder();
        const inDraftsFolder = ref.folder === drafts || ctx.store.folder(account.id, ref.folder)?.specialUse === "\\Drafts";
        const isGmailAll = account.gmail && !inDraftsFolder;

        const lock = await client.getMailboxLock(ref.folder, { readOnly: isGmailAll });
        try {
          if (String(client.mailbox && client.mailbox.uidValidity) === ref.uidValidity) {
            const m = await client.fetchOne(
              String(ref.uid),
              { flags: true, labels: account.gmail, emailId: account.gmail, envelope: true },
              { uid: true },
            );
            const isDraft = !!m && (inDraftsFolder || m.flags?.has("\\Draft") || m.labels?.has("\\Draft"));
            if (isDraft) {
              fallbackMessageId ??= m.envelope?.messageId ?? null;
              if (isGmailAll) {
                gmailEmailId = m.emailId ?? null;
              } else {
                await client.messageDelete(String(ref.uid), { uid: true });
                ctx.store.delete(account.id, ref.folder, [ref.uid]);
                if (fallbackMessageId) ctx.store.deleteDraftByMessageId(account.id, fallbackMessageId);
                deleted = true;
                return;
              }
            }
          }
        } finally {
          lock.release();
        }

        // Gmail desde [Gmail]/Todos: borrar dentro de [Gmail]/Borradores por emailId (o Message-ID) para descartarlo de verdad.
        if (isGmailAll && drafts && (gmailEmailId || fallbackMessageId)) {
          const lockDrafts = await client.getMailboxLock(drafts);
          try {
            let uids: number[] = [];
            if (gmailEmailId) uids = (await client.search({ emailId: gmailEmailId }, { uid: true })) || [];
            if (!uids.length && fallbackMessageId) uids = await findByMessageId(client, fallbackMessageId, null);
            if (uids.length) {
              await client.messageDelete(uids.join(","), { uid: true });
              ctx.store.delete(account.id, ref.folder, [ref.uid]);
              deleted = true;
              return;
            }
          } finally {
            lockDrafts.release();
          }
          // Respaldo en Gmail si no apareció en \Drafts: mover a \Trash desde \All.
          try {
            const trash = await resolveFolder(client, "trash", account);
            const lockAll = await client.getMailboxLock(ref.folder);
            try {
              if (String(client.mailbox && client.mailbox.uidValidity) === ref.uidValidity) {
                await client.messageMove(String(ref.uid), trash, { uid: true });
                ctx.store.delete(account.id, ref.folder, [ref.uid]);
                deleted = true;
                return;
              }
            } finally {
              lockAll.release();
            }
          } catch {
            // Sigue al respaldo por Message-ID si falla.
          }
        }
      }
    }

    if (!fallbackMessageId) return;
    const drafts = await getDraftsFolder();
    if (!drafts) return;
    const lock = await client.getMailboxLock(drafts);
    try {
      const uids = await findByMessageId(client, fallbackMessageId, null);
      if (uids.length) {
        await client.messageDelete(uids.join(","), { uid: true });
        ctx.store.delete(account.id, drafts, uids);
        ctx.store.deleteDraftByMessageId(account.id, fallbackMessageId);
        deleted = true;
      }
    } finally {
      lock.release();
    }
  });
  return deleted;
}

/** Borra el borrador que se sustituye: por su id si se sabe, o por su Message-ID en la carpeta de borradores. */
async function deleteReplaced(ctx: PwaContext, account: Account, replaces: Outgoing["replaces"]): Promise<boolean> {
  return deleteDraftOnServer(ctx, account, replaces);
}

export type ImapRunner = <T>(account: Account, secrets: PwaContext["secrets"], fn: (c: ImapFlow) => Promise<T>) => Promise<T>;

/** Guarda el borrador en el servidor (también se ve en Outlook), lo mete ya en la copia local y borra el sustituido. */
export async function saveDraftFromPwa(
  ctx: PwaContext,
  input: Outgoing,
  runImap: ImapRunner = withImap,
  removeOld: (ctx: PwaContext, account: Account, replaces: Outgoing["replaces"]) => Promise<boolean> = deleteReplaced,
): Promise<{ draftId: string | null; messageId: string }> {
  if (input.pgp?.encrypt) throw new HttpError(400, "Los correos marcados para cifrar no se guardan en Borradores");
  const account = accountOf(ctx, input.account);
  // Un borrador a medias puede no tener destinatarios todavía.
  const draft = await build(ctx, account, input, true, false);
  const saved = await runImap(account, ctx.secrets, async (client) => {
    const drafts = await resolveFolder(client, "drafts", account);
    const r = await client.append(drafts, draft.raw, ["\\Draft", "\\Seen"], new Date());
    if (!r) throw new HttpError(502, `El servidor no ha aceptado el borrador en ${drafts}`);

    // Meter el borrador recién guardado ya en la copia local: así no desaparece entre sincronizaciones ni al salir y volver.
    let targetFolder = drafts;
    let uid: number | undefined = r.uid;
    let uidValidity: string | undefined = r.uidValidity !== undefined ? String(r.uidValidity) : undefined;
    let indexed = false;

    if (account.gmail) {
      try {
        const allFolder = await resolveFolder(client, "all", account);
        const lock = await client.getMailboxLock(allFolder, { readOnly: true });
        try {
          const uv = String(client.mailbox && client.mailbox.uidValidity);
          const found = await findByMessageId(client, draft.messageId, 1);
          const hit = found.at(-1);
          if (hit !== undefined) {
            const downloaded = await downloadMessages(client, account, allFolder, uv, [hit], false);
            if (downloaded.length) {
              if (!ctx.store.folder(account.id, allFolder)) {
                ctx.store.setFolder({ account: account.id, path: allFolder, specialUse: "\\All", uidValidity: uv, lastSync: null });
              }
              ctx.store.insert(downloaded.map((m) => ({ ...m, draft: true })));
              targetFolder = allFolder;
              uid = hit;
              uidValidity = uv;
              indexed = true;
            }
          }
        } finally {
          lock.release();
        }
      } catch (err) {
        console.warn(`No se ha podido indexar el borrador de Gmail al vuelo: ${(err as Error).message}`);
      }
    } else {
      try {
        const lock = await client.getMailboxLock(drafts, { readOnly: true });
        try {
          const uv = String(client.mailbox && client.mailbox.uidValidity);
          uidValidity ??= uv;
          if (uid === undefined) {
            const found = await findByMessageId(client, draft.messageId, null);
            uid = found.at(-1);
          }
          if (uid !== undefined) {
            const downloaded = await downloadMessages(client, account, drafts, uv, [uid], true);
            if (downloaded.length) {
              const existingFolder = ctx.store.folder(account.id, drafts);
              if (!existingFolder || existingFolder.specialUse !== "\\Drafts" || existingFolder.uidValidity !== uv) {
                ctx.store.setFolder({ account: account.id, path: drafts, specialUse: "\\Drafts", uidValidity: uv, lastSync: existingFolder?.lastSync ?? null });
              }
              ctx.store.insert(downloaded);
              uidValidity = uv;
              indexed = true;
            }
          }
        } finally {
          lock.release();
        }
      } catch (err) {
        console.warn(`No se ha podido indexar el borrador en la copia local al vuelo: ${(err as Error).message}`);
      }
    }

    const draftId =
      uid !== undefined && uidValidity !== undefined
        ? encodeId({ account: account.id, folder: targetFolder, uidValidity, uid })
        : null;
    return { draftId, indexed };
  });

  const prevId = input.replaces?.id ? resolveReplacedDraftId(input.replaces.id) : null;
  if (input.replaces?.id && saved.draftId) rememberReplacedDraft(input.replaces.id, saved.draftId);
  if (prevId && saved.draftId) rememberReplacedDraft(prevId, saved.draftId);

  try {
    const replaces =
      input.replaces &&
      ((prevId && prevId !== saved.draftId) || (input.replaces.messageId && normMsgId(input.replaces.messageId) !== normMsgId(draft.messageId)))
        ? {
            id: prevId && prevId !== saved.draftId ? prevId : null,
            messageId: input.replaces.messageId && normMsgId(input.replaces.messageId) !== normMsgId(draft.messageId) ? input.replaces.messageId : null,
            ...(input.replaces.account ? { account: input.replaces.account } : {}),
          }
        : undefined;
    await removeOld(ctx, account, replaces);
  } catch (err) {
    console.warn(`Borrador guardado, pero no se ha podido borrar el anterior: ${(err as Error).message}`);
  }
  // syncSoon no queda frenado por los 30 s de enfriamiento de requestSync.
  ctx.syncer.syncSoon(account.id, saved.indexed ? 2_000 : 0);
  return { draftId: saved.draftId, messageId: draft.messageId };
}

/** Descartar lo que se estaba escribiendo: fuera su borrador del servidor. */
export async function discardDraft(ctx: PwaContext, accountId: string, replaces: Outgoing["replaces"]): Promise<{ ok: true }> {
  const resolved = replaces?.id ? { ...replaces, id: resolveReplacedDraftId(replaces.id) } : replaces;
  await deleteReplaced(ctx, accountOf(ctx, accountId), resolved);
  ctx.syncer.syncSoon(accountId, 0);
  return { ok: true };
}

export type Transport = (account: Account) => Promise<{ sendMail: (m: { envelope: Built["envelope"]; raw: Buffer }) => Promise<unknown> }>;

/** SMTP de la cuenta: con la contraseña o, en Microsoft 365, con el mismo token OAuth que IMAP. */
export function smtpTransport(ctx: PwaContext): Transport {
  return async (account) => {
    if (!account.smtp) throw new HttpError(409, `La cuenta ${account.address} no tiene servidor SMTP: añádelo en Ajustes`);
    const user = account.auth.type === "password" ? (account.auth.user ?? account.address) : account.address;
    const auth =
      account.auth.type === "password"
        ? { user, pass: requireSecret(ctx.secrets, `${account.id}.password`, "Ajustes, Cuentas") }
        : { type: "OAuth2" as const, user, accessToken: await accessToken(account, ctx.secrets) };
    return nodemailer.createTransport({
      host: account.smtp.host,
      port: account.smtp.port,
      secure: account.smtp.secure,
      requireTLS: !account.smtp.secure,
      auth,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 60_000,
    });
  };
}

/** Envía. Lo de después (marcas, borrador, copia en Enviados) sigue en segundo plano y se apunta en el registro. */
export async function sendFromPwa(ctx: PwaContext, input: Outgoing, transport: Transport, after = afterSend): Promise<{ ok: true; messageId: string; done: Promise<void> }> {
  const account = accountOf(ctx, input.account);
  const wantSign = !!input.pgp?.sign;
  const wantEncrypt = !!input.pgp?.encrypt;
  const wantPgp = wantSign || wantEncrypt;

  // Cifrado no lleva seguimiento: quien cifra no quiere que nadie más sepa del correo.
  const pixel = input.track && !wantEncrypt ? ctx.tracking?.pixel() : undefined;
  const built = await build(ctx, account, input, false, true, wantPgp, pixel?.html);
  let smtpRaw = built.raw;
  let copyRaw: Buffer | null = null;

  if (wantPgp) {
    if (wantEncrypt && built.bcc.length > 0) {
      throw new HttpError(400, "No se puede cifrar un correo con CCO: delataría al destinatario oculto");
    }
    const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
    const signKey = wantSign ? await pgp.unlockedOwnKey(account.id) : undefined;
    if (wantSign && !signKey) {
      throw new HttpError(409, "Esta cuenta no tiene clave PGP para firmar: configúrala en Ajustes › PGP");
    }
    let encryptKeys: Awaited<ReturnType<Pgp["resolveRecipientKeys"]>>["keys"] | undefined;
    if (wantEncrypt) {
      const targetAddrs = [...built.to, ...built.cc].map((a) => a.address);
      const { check, keys } = await pgp.resolveRecipientKeys(targetAddrs, true);
      if (check.missing.length) {
        throw new HttpError(400, `Falta la clave pública PGP de: ${check.missing.join(", ")}`);
      }
      // Añadir la clave pública propia para poder leer el correo en Enviados.
      const ownPub = signKey?.toPublic() ?? (await pgp.ownKeyInfo(account.id).then(async (info) => (info ? (await import("openpgp")).readKey({ armoredKey: info.publicKey }) : null)));
      const byFp = new Map(keys.map((k) => [k.getFingerprint().toUpperCase(), k]));
      if (ownPub) byFp.set(ownPub.getFingerprint().toUpperCase(), ownPub);
      encryptKeys = [...byFp.values()];
    }
    const protectedMime = await protectMime(built.raw, { ...(signKey ? { signKey } : {}), ...(encryptKeys ? { encryptKeys } : {}) });
    smtpRaw = assembleProtectedMime(protectedMime);
    if (!account.gmail) {
      const bccHeader = built.bcc.length ? [`Bcc: ${built.bcc.map(fmt).join(", ")}`] : [];
      copyRaw = assembleProtectedMime(protectedMime, bccHeader);
    }
  } else if (!account.gmail) {
    copyRaw = await build(ctx, account, input, true).then((c) => withMessageId(c.raw, built.messageId));
  }

  // Apuntado antes de enviar: puede abrirse antes de que el servidor SMTP conteste.
  if (pixel) ctx.tracking!.register({ code: pixel.code, account: account.id, messageId: built.messageId, subject: input.subject, to: [...built.to, ...built.cc, ...built.bcc].map(fmt) });
  try {
    await (await transport(account)).sendMail({ envelope: built.envelope, raw: smtpRaw });
    if (pixel) ctx.tracking!.sent(pixel.code);
  } catch (err) {
    if (pixel) ctx.tracking!.forget(pixel.code);
    const e = err as { response?: string; message?: string };
    throw new HttpError(502, `No se ha enviado: ${e.response ?? e.message ?? String(err)}`);
  }
  console.log(`Enviado desde «${account.id}» a ${built.envelope.to.length} destinatarios (${built.messageId})${wantPgp ? ` [PGP${wantSign ? "+firma" : ""}${wantEncrypt ? "+cifrado" : ""}]` : ""}`);
  if (input.replaces?.id) {
    try {
      const rep = decodeId(resolveReplacedDraftId(input.replaces.id));
      ctx.store.delete(rep.account, rep.folder, [rep.uid]);
    } catch {
      // Si el id no es válido, se intenta por Message-ID abajo y en afterSend.
    }
  }
  if (input.replaces?.messageId) ctx.store.deleteDraftByMessageId(draftOwner(ctx, account, input.replaces).id, input.replaces.messageId);
  const done = after(ctx, account, input, built.messageId, copyRaw).catch((err: unknown) => console.error(`Tras enviar ${built.messageId}: ${(err as Error).message}`));
  return { ok: true, messageId: built.messageId, done };
}

/** Envía un borrador ya guardado tal cual está, sin abrirlo antes en el editor. */
export async function sendDraftFromPwa(
  ctx: PwaContext,
  id: string,
  transport: Transport,
  after = afterSend,
  getEnvelope: typeof envelope = envelope,
): Promise<{ ok: true; messageId: string; done: Promise<void> }> {
  const effectiveId = resolveReplacedDraftId(id);
  const { ref, msg } = stored(ctx, effectiveId);
  const folder = ctx.store.folder(ref.account, ref.folder);
  const isDraft = msg.draft || folder?.specialUse === "\\Drafts" || msg.labels.includes("\\Draft");
  if (!isDraft) throw new HttpError(400, "Desde aquí solo se pueden enviar borradores");
  if (msg.pgp === "encrypted") throw new HttpError(400, "No se puede enviar directamente un borrador cifrado");

  const account = accountOf(ctx, ref.account);
  const env = await getEnvelope(ctx, ref);
  const original = msg.inReplyTo ? ctx.store.byMessageId(account.id, msg.inReplyTo) : null;
  const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
  const own = await pgp.ownKeyInfo(account.id);

  const input: Outgoing = {
    account: account.id,
    to: msg.to.map(fmt),
    cc: msg.cc.map(fmt),
    bcc: (env?.bcc ?? []).map(fmt),
    subject: msg.subject,
    html: bodyForEditor(effectiveId, msg, account.font),
    attachments: msg.attachments.map((p) => ({ message: effectiveId, part: p.part })),
    ...(original ? { replyTo: original } : {}),
    thread: { inReplyTo: msg.inReplyTo, references: msg.references },
    replaces: { id: effectiveId, messageId: msg.messageId },
    ...(own?.signByDefault ? { pgp: { sign: true } } : {}),
    track: ctx.prefs.trackByDefault(),
  };

  return sendFromPwa(ctx, input, transport, after);
}

/** La copia lleva el mismo Message-ID que lo enviado, para reconocerla y para que se hile igual. */
function withMessageId(raw: Buffer, messageId: string): Buffer {
  return Buffer.from(raw.toString("latin1").replace(/^Message-ID: .*$/im, `Message-ID: ${messageId}`), "latin1");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function afterSend(ctx: PwaContext, account: Account, input: Outgoing, messageId: string, copy: Buffer | null): Promise<void> {
  const original = input.replyTo ?? input.forwardOf;
  if (original) {
    try {
      const { ref } = stored(ctx, original);
      await withImap(account, ctx.secrets, async (client) => {
        const lock = await client.getMailboxLock(ref.folder);
        try {
          if (String(client.mailbox && client.mailbox.uidValidity) === ref.uidValidity) {
            await client.messageFlagsAdd(String(ref.uid), [input.replyTo ? "\\Answered" : "$Forwarded"], { uid: true });
          }
        } finally {
          lock.release();
        }
      });
    } catch (err) {
      console.warn(`No se ha podido marcar el original: ${(err as Error).message}`);
    }
  }
  try {
    const resolved = input.replaces?.id ? { ...input.replaces, id: resolveReplacedDraftId(input.replaces.id) } : input.replaces;
    const removed = await deleteReplaced(ctx, account, resolved);
    if ((input.replaces?.id || input.replaces?.messageId) && !removed) {
      console.warn(`No se ha encontrado en el servidor el borrador sustituido de ${messageId}`);
    }
  } catch (err) {
    console.warn(`No se ha podido borrar el borrador enviado: ${(err as Error).message}`);
  }
  // Una vuelta ya (el original respondido, el borrador fuera y, en Gmail, la copia en Enviados) y otra cuando la
  // copia esté en Enviados: la deja el servidor unos segundos después o se acaba de dejar con APPEND.
  ctx.syncer.syncSoon(account.id, 500);
  if (copy) await ensureSentCopy(ctx, account, messageId, copy);
  ctx.syncer.syncSoon(account.id, 4_000);
}

/** La copia en Enviados: la deja el servidor (y se aprende) o se deja con APPEND. */
async function ensureSentCopy(ctx: PwaContext, account: Account, messageId: string, copy: Buffer, waits = [4_000, 8_000, 12_000]): Promise<void> {
  const mode = ctx.prefs.sentCopy(account.id);
  if (mode === "server") return;
  if (mode !== "append") {
    for (const wait of waits) {
      await sleep(wait);
      const there = await withImap(account, ctx.secrets, async (client) => {
        const sent = await resolveFolder(client, "sent");
        const lock = await client.getMailboxLock(sent, { readOnly: true });
        try {
          return (await findByMessageId(client, messageId)).length > 0;
        } finally {
          lock.release();
        }
      });
      if (there) {
        ctx.prefs.setSentCopy(account.id, "server");
        console.log(`«${account.id}» guarda sola la copia en Enviados: no se hará APPEND`);
        return;
      }
    }
  }
  await withImap(account, ctx.secrets, async (client) => {
    const sent = await resolveFolder(client, "sent");
    await client.append(sent, copy, ["\\Seen"]);
  });
  if (mode !== "append") {
    ctx.prefs.setSentCopy(account.id, "append");
    console.log(`«${account.id}» no guarda la copia en Enviados: se deja con APPEND a partir de ahora`);
  }
}

export const testing = { ensureSentCopy, rememberReplacedDraft, resolveReplacedDraftId };
