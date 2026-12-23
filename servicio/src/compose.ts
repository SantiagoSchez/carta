// Componer un correo en MIME: cuerpo, firma, cita del original en las respuestas y cabeceras del hilo.
// No habla con ningún servidor: lo usan los borradores y, más adelante, el envío.

import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type Mail from "nodemailer/lib/mailer/index.js";
import type { ParsedMail } from "mailparser";
import type { Account } from "./config.js";
import { bodyText, formatAddresses, referencesOf } from "./messages.js";
import type { Signature } from "./signatures.js";

export interface DraftInput {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  /** Texto plano: los párrafos se separan con una línea en blanco. */
  body: string;
  /** Adjuntos ya resueltos (contenido o ruta de fichero). */
  attachments?: Mail.Attachment[];
}

export interface Composed {
  raw: Buffer;
  to: string;
  cc: string;
  subject: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function fontStyle(font: Account["font"]): string {
  return `font-family: ${font.family.replace(/["<>]/g, "")}; font-size: ${font.size.replace(/["<>;]/g, "")}; color: rgb(0, 0, 0);`;
}

/**
 * Texto plano a HTML como lo escribe el Outlook nuevo: un <div> con la fuente por línea y un <div><br></div> por
 * cada línea en blanco. Así el borrador se ve en Outlook con su fuente y se puede seguir editando igual.
 */
export function textToHtml(text: string, font: Account["font"]): string {
  const style = fontStyle(font);
  return text
    .replace(/\r\n/g, "\n")
    .trim()
    .split("\n")
    .map((line) => `<div style="${style}">${line.trim() ? escapeHtml(line) : "<br>"}</div>`)
    .join("\n");
}

/** «RE: » delante, como Outlook, salvo que ya lo lleve (un «RV:» se queda: «RE: RV: …»). */
export function replySubject(original: string | undefined): string {
  const s = (original ?? "").trim();
  return /^re\s*:/i.test(s) ? s : `RE: ${s}`;
}

function addressesOf(a: ParsedMail["to"]): { name: string; address: string }[] {
  if (!a) return [];
  return (Array.isArray(a) ? a : [a]).flatMap((x) => x.value).filter((v) => !!v.address).map((v) => ({ name: v.name, address: v.address! }));
}

function fmt(v: { name: string; address: string }): string {
  return v.name ? `"${v.name.replace(/"/g, "'")}" <${v.address}>` : v.address;
}

/** Destinatarios por defecto de una respuesta: Reply-To o From; con replyAll, también To y Cc, sin uno mismo. */
export function replyRecipients(original: ParsedMail, own: string, replyAll: boolean): { to: string[]; cc: string[] } {
  const me = own.toLowerCase();
  const seen = new Set<string>([me]);
  const take = (list: { name: string; address: string }[]) =>
    list.filter((v) => {
      const k = v.address.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const primary = addressesOf(original.replyTo).length ? addressesOf(original.replyTo) : addressesOf(original.from);
  // Responder a un correo propio (de Enviados) es escribir de nuevo a sus destinatarios.
  const fromMe = primary.every((v) => v.address.toLowerCase() === me);
  const to = take(fromMe ? addressesOf(original.to) : primary);
  const cc = replyAll ? take([...(fromMe ? [] : addressesOf(original.to)), ...addressesOf(original.cc)]) : [];
  return { to: to.map(fmt), cc: cc.map(fmt) };
}

function dateEs(d: Date | undefined): string {
  if (!d) return "";
  return new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short", timeZone: "Europe/Madrid" }).format(d);
}

/** La cabecera de la cita, como la pone Outlook en español. */
function quoteHeader(o: ParsedMail, font: Account["font"]): { html: string; text: string } {
  const rows: [string, string][] = [
    ["De", formatAddresses(o.from)],
    ["Enviado", dateEs(o.date)],
    ["Para", formatAddresses(o.to)],
    ...(o.cc ? ([["CC", formatAddresses(o.cc)]] as [string, string][]) : []),
    ["Asunto", o.subject ?? ""],
  ];
  return {
    html: `<div style="${fontStyle(font)}">${rows.map(([k, v]) => `<b>${k}:</b> ${escapeHtml(v)}`).join("<br>")}</div>`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join("\n"),
  };
}

/** HTML del original sin <html>/<head>/<body>, para meterlo en la cita. */
function innerHtml(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
  return (body ? body[1]! : html).replace(/<head\b[\s\S]*?<\/head>/i, "");
}

export async function composeDraft(account: Account, input: DraftInput, signature: Signature | null, original?: ParsedMail, replyAll = false): Promise<Composed> {
  const defaults = original ? replyRecipients(original, account.address, replyAll) : { to: [], cc: [] };
  const to = input.to?.length ? input.to : defaults.to;
  const cc = input.cc ?? defaults.cc;
  const subject = input.subject ?? (original ? replySubject(original.subject) : "");

  const attachments: Mail.Attachment[] = (signature?.images ?? []).map((img) => ({
    cid: img.cid,
    filename: img.filename,
    ...(img.content ? { content: img.content } : { path: img.path }),
    contentType: img.contentType,
    contentDisposition: "inline",
  }));

  attachments.push(...(input.attachments ?? []));

  let html = textToHtml(input.body, account.font);
  let text = input.body.trim();
  if (signature) {
    // La fuente de la cuenta, de respaldo: los estilos que traiga la firma mandan.
    html += `\n<div style="${fontStyle(account.font)}"><br></div>\n<div class="signature" style="${fontStyle(account.font)}">${signature.html}</div>`;
    text += `\n\n${signature.text.trim()}`;
  }

  let headers: Pick<Mail.Options, "inReplyTo" | "references"> = {};
  if (original) {
    const q = quoteHeader(original, account.font);
    const quotedHtml = original.html ? innerHtml(original.html) : textToHtml(bodyText(original), account.font);
    html += `\n<div style="${fontStyle(account.font)}"><br></div>\n<hr style="display:inline-block;width:98%">\n${q.html}\n<div>${quotedHtml}</div>`;
    text += `\n\n${q.text}\n\n${bodyText(original).replace(/^/gm, "> ")}`;
    // Las imágenes incrustadas del original (cid:) tienen que viajar con la cita o salen rotas.
    for (const a of original.attachments) {
      if (a.related && a.cid && typeof original.html === "string" && original.html.includes(`cid:${a.cid}`)) {
        attachments.push({ cid: a.cid, filename: a.filename, content: a.content, contentType: a.contentType, contentDisposition: "inline" });
      }
    }
    const mid = original.messageId;
    if (mid) headers = { inReplyTo: mid, references: [...referencesOf(original), mid].join(" ") };
  }

  const mail = new MailComposer({
    from: { name: account.fromName, address: account.address },
    to,
    cc,
    bcc: input.bcc,
    subject,
    text,
    html: `<html><head><meta charset="utf-8"></head><body>${html}</body></html>`,
    attachments,
    date: new Date(),
    ...headers,
  });
  // keepBcc: en un borrador, el CCO se tiene que ver; al enviar se quita de las cabeceras.
  const node = mail.compile();
  (node as unknown as { keepBcc: boolean }).keepBcc = true;
  return { raw: await build(node), to: to.join(", "), cc: cc.join(", "), subject };
}

function build(node: ReturnType<MailComposer["compile"]>): Promise<Buffer> {
  return new Promise((resolve, reject) => node.build((err, buf) => (err ? reject(err) : resolve(buf))));
}
