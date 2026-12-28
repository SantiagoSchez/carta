// Las imágenes incrustadas (cid:) de un correo, todas en una sola petición IMAP. El navegador las pide a la vez, pero la
// conexión de la cuenta las atiende por turnos: de una en una, irían saliendo en fila.

import { findAccount } from "./config.js";
import { withImap } from "./imap.js";
import type { Context } from "./mcp.js";
import type { MessageRef } from "./messages.js";
import type { PartRef, StoredMessage } from "./store.js";
import { HttpError } from "./web.js";

// Lo grande va aparte y en streaming: ni ocupa memoria ni hace esperar a las demás.
const MAX_PART = 2 * 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
// No es una caché: cada imagen se entrega una vez. Es el margen para las que el navegador pide un poco después (con
// HTTP/1.1 no hace más de seis peticiones a la vez).
const HANDOVER = 15_000;

interface Batch {
  /** Las que aún no ha pedido nadie. */
  waiting: Set<string>;
  parts: Promise<Map<string, Buffer>>;
}
const batches = new Map<string, Batch>();

/** Las partes que se piden juntas: las imágenes que salen en el cuerpo, sin las grandes. */
export function inlineBatch(msg: Pick<StoredMessage, "bodyHtml" | "inline">): PartRef[] {
  const html = msg.bodyHtml?.toLowerCase() ?? "";
  let total = 0;
  return msg.inline.filter((p) => {
    if (!p.cid || p.size > MAX_PART || total + p.size > MAX_TOTAL) return false;
    const cid = p.cid.toLowerCase();
    if (!html.includes(`cid:${cid}`) && !html.includes(`cid:${encodeURIComponent(cid).toLowerCase()}`)) return false;
    total += p.size;
    return true;
  });
}

/** El contenido de una imagen incrustada, traída con las demás del correo; null si esa va aparte. */
export async function inlinePart(ctx: Pick<Context, "settings" | "secrets">, ref: MessageRef, msg: StoredMessage, part: string): Promise<Buffer | null> {
  const wanted = inlineBatch(msg).map((p) => p.part);
  if (!wanted.includes(part)) return null;
  const key = JSON.stringify([ref.account, ref.folder, ref.uidValidity, ref.uid]);
  let batch = batches.get(key);
  if (!batch?.waiting.has(part)) {
    const created: Batch = { waiting: new Set(wanted), parts: download(ctx, ref, wanted) };
    batch = created;
    batches.set(key, created);
    const forget = () => {
      if (batches.get(key) === created) batches.delete(key);
    };
    created.parts.then(() => setTimeout(forget, HANDOVER).unref(), forget);
  }
  batch.waiting.delete(part);
  if (!batch.waiting.size) batches.delete(key);
  const content = (await batch.parts).get(part);
  if (!content) throw new HttpError(404, "El servidor no tiene esa parte");
  return content;
}

function download(ctx: Pick<Context, "settings" | "secrets">, ref: MessageRef, parts: string[]): Promise<Map<string, Buffer>> {
  return withImap(findAccount(ctx.settings, ref.account), ctx.secrets, async (client) => {
    const lock = await client.getMailboxLock(ref.folder, { readOnly: true });
    try {
      if (String(client.mailbox && client.mailbox.uidValidity) !== ref.uidValidity) throw new HttpError(409, "La carpeta del correo ha cambiado: vuelve a abrirlo");
      const got = await client.downloadMany(String(ref.uid), parts, { uid: true });
      return new Map(parts.flatMap((p) => (got[p]?.content ? [[p, got[p].content] as const] : [])));
    } finally {
      lock.release();
    }
  });
}
