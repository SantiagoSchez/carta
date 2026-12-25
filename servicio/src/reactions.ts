// Reacciones con emojis que llegan por correo: reconocerlas y ponerlas bajo el correo al que responden.
//
// Gmail manda una parte text/vnd.google.email-reaction+json, {"version":1,"emoji":"👍"}
// (https://developers.google.com/workspace/gmail/reactions/format). Outlook no documenta la suya: a quien no está en
// Exchange Online le manda un correo que empieza por la imagen de la reacción (…/assets/reaction/like.png), el nombre y
// una frase acabada en dos puntos, con el original citado debajo. Entre buzones de Exchange Online no llega nada por IMAP.

import type { Address } from "./store.js";

export interface Reaction {
  /** null: ha quitado la que tenía (solo Outlook). */
  emoji: string | null;
  via: "gmail" | "outlook";
}

export const GMAIL_REACTION = "text/vnd.google.email-reaction+json";

const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");
const OUTLOOK: Record<string, string | null> = { like: "👍", heart: "❤️", celebrate: "🎉", laugh: "😄", surprised: "😮", sad: "😢", "0": null };
const OUTLOOK_IMAGE = /^<img\b[^>]*\bsrc\s*=\s*["']?https:\/\/[a-z0-9.-]+\.(?:office\.net|office\.com|static\.microsoft)\/assets\/reaction\/[^"'\s>]*[^>]*>/i;

export function gmailReaction(content: Buffer | string): Reaction | null {
  try {
    const data = JSON.parse(content.toString()) as { version?: unknown; emoji?: unknown } | null;
    if (data?.version !== 1 || typeof data.emoji !== "string" || !ONE_EMOJI.test(data.emoji)) return null;
    return { emoji: data.emoji, via: "gmail" };
  } catch {
    return null;
  }
}

/** La imagen tiene que ser lo primero del correo: citada en una respuesta normal, no cuenta. */
export function outlookReaction(html: string | null | undefined, toText: (html: string) => string): Reaction | null {
  // Se mira en todo lo que llega: solo la etiqueta de la primera imagen de reacción, y no más de lo que mide una.
  const at = html ? html.search(/\/assets\/reaction\//i) : -1;
  if (!html || at < 0) return null;
  const from = Math.max(at - 2048, 0);
  const start = from + html.slice(from, at).lastIndexOf("<");
  if (start < from) return null;
  const image = OUTLOOK_IMAGE.exec(html.slice(start, at + 2048));
  if (!image) return null;
  const alt = /\balt\s*=\s*["']?([a-z0]+)/i.exec(image[0])?.[1]?.toLowerCase();
  const type = alt !== undefined && alt in OUTLOOK ? alt : /\/reaction\/([a-z0]+)\./i.exec(image[0])?.[1]?.toLowerCase();
  if (type === undefined || !(type in OUTLOOK)) return null;
  if (toText(html.slice(0, start)).trim()) return null;
  const line = toText(html.slice(start + image[0].length)).trim().split("\n")[0]!.trim();
  if (!/^[^:：]{1,200}[:：]$/.test(line)) return null;
  return { emoji: OUTLOOK[type]!, via: "outlook" };
}

export function reactionText(r: Reaction): string {
  return r.emoji ? `Ha reaccionado con ${r.emoji}` : "Ha quitado su reacción";
}

export interface Reactable {
  messageId: string | null;
  inReplyTo: string | null;
  from: Address | null;
  to: Address[];
  cc: Address[];
  reaction?: Reaction | null;
}

/**
 * Separa de un hilo (del más antiguo al más reciente) las reacciones cuyo correo está en él. Solo cuentan las de quien
 * participa en ese correo: las demás se quedan como correos normales, para que nadie esconda uno haciéndolo pasar por
 * reacción.
 */
export function foldReactions<T extends Reactable>(thread: T[]): { messages: T[]; reactions: Map<T, T[]> } {
  const targets = new Map(thread.filter((m) => m.messageId && !m.reaction).map((m) => [m.messageId!.trim(), m]));
  const reactions = new Map<T, T[]>();
  const messages = thread.filter((m) => {
    const target = m.reaction && m.inReplyTo ? targets.get(m.inReplyTo.trim()) : undefined;
    const who = m.from?.address.toLowerCase();
    if (!target || !who || ![target.from, ...target.to, ...target.cc].some((a) => a?.address.toLowerCase() === who)) return true;
    // En Outlook cada persona tiene una sola reacción: la nueva sustituye a la anterior. En Gmail puede poner varias.
    const others = (reactions.get(target) ?? []).filter(
      (x) => x.from!.address.toLowerCase() !== who || (m.reaction!.via === "gmail" && x.reaction!.emoji !== m.reaction!.emoji),
    );
    reactions.set(target, m.reaction!.emoji ? [...others, m] : others);
    return false;
  });
  return { messages, reactions };
}
