// Carpetas de una cuenta: crearlas, decidir a cuáles se puede mover un correo y juntar las repetidas (las que dejan los
// distintos clientes en un mismo buzón: «enviados» y «Elementos enviados», «Archive» y «Archivo»…), que pasa todos los
// correos de una a otra y borra la que queda vacía. Juntar, solo por la API de administración.

import type { ListResponse } from "imapflow";
import type { Account } from "./config.js";
import { withConnection, withImap } from "./imap.js";
import type { SecretStore } from "./secrets.js";
import { looseWithout } from "./store.js";
import { NON_MAIL, specialUseOf, uidRange } from "./sync.js";
import { HttpError } from "./web.js";

// A la papelera y al correo no deseado se va con sus botones, que hacen algo más que mover; en las otras no se dejan correos.
const NOT_A_DESTINATION = new Set(["\\Trash", "\\Junk", "\\Drafts", "\\Sent", "\\All", "\\Flagged", "\\Important"]);

/** Se puede mover un correo a esa carpeta (en Gmail, a esa etiqueta). */
export function isDestination(f: ListResponse, account: Account): boolean {
  if (f.flags.has("\\Noselect") || f.flags.has("\\NonExistent") || NON_MAIL.test(f.path)) return false;
  return !NOT_A_DESTINATION.has(specialUseOf(f, account) ?? "");
}

/** Crea una carpeta (en Gmail, una etiqueta), dentro de `parent` si se da, y devuelve su ruta. */
export async function createFolder(account: Account, secrets: SecretStore, rawName: string, parent?: string): Promise<{ path: string }> {
  const name = rawName.normalize("NFC").trim();
  if (!name) throw new HttpError(400, "Falta el nombre de la carpeta");
  if (name.length > 100) throw new HttpError(400, "El nombre de la carpeta es demasiado largo");
  if (/[\u0000-\u001f\u007f]/.test(name) || name.startsWith("\\")) throw new HttpError(400, "Ese nombre no vale para una carpeta");
  return withImap(account, secrets, async (client) => {
    const list = await client.list();
    const delimiter = list.find((f) => f.delimiter)?.delimiter || "/";
    if (name.includes(delimiter)) throw new HttpError(400, `El nombre no puede llevar «${delimiter}»: elige dentro de qué carpeta va`);
    if (parent !== undefined) {
      const up = list.find((f) => f.path === parent);
      if (!up) throw new HttpError(404, `No existe la carpeta «${parent}»`);
      if (up.flags.has("\\Noinferiors")) throw new HttpError(400, `«${parent}» no admite subcarpetas`);
    }
    const path = parent === undefined ? name : `${parent}${delimiter}${name}`;
    const exists = (p: string) => list.some((f) => f.path.toLowerCase() === p.toLowerCase());
    if (exists(path)) throw new HttpError(409, `Ya existe la carpeta «${name}»`);
    try {
      const made = await client.mailboxCreate(path);
      if (!made) throw new Error("sin conexión con el servidor");
      if (!made.created) throw new HttpError(409, `Ya existe la carpeta «${name}»`);
      return { path: made.path };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const e = err as { responseText?: string; message?: string };
      throw new HttpError(502, `El servidor no ha creado la carpeta: ${e.responseText ?? e.message}`);
    }
  });
}

/**
 * Borra una carpeta creada por el usuario. En Gmail es una etiqueta: los correos se quedan, sin ella, y con `toInbox`
 * vuelven a la bandeja de entrada los que se quedarían sueltos (ver looseWithout). En las demás, sus correos van antes a
 * la papelera de la cuenta. `moved` es cuántos correos han cambiado de sitio.
 */
export async function deleteFolder(account: Account, secrets: SecretStore, path: string, toInbox = false): Promise<{ moved: number }> {
  let returned = 0;
  const trash = await withImap(account, secrets, async (client) => {
    const list = await client.list();
    const f = list.find((x) => x.path === path);
    const what = account.gmail ? "etiqueta" : "carpeta";
    if (!f) throw new HttpError(404, `No existe la ${what} «${path}»`);
    if (specialUseOf(f, account) !== null || !isDestination(f, account) || /^\[(gmail|google mail)\]/i.test(path)) throw new HttpError(400, `«${path}» no se puede borrar`);
    if (list.some((x) => x.path.startsWith(`${path}${f.delimiter || "/"}`))) throw new HttpError(400, `«${path}» tiene otras ${what}s dentro: bórralas antes`);
    if (!account.gmail) {
      const dest = list.find((x) => x.specialUse === "\\Trash") ?? list.find((x) => specialUseOf(x, account) === "\\Trash");
      if (!dest) throw new HttpError(409, "Esta cuenta no tiene papelera a la que llevar sus correos");
      return dest.path;
    }
    // Antes de borrarla: después ya no se sabría cuáles la llevaban.
    if (toInbox) {
      const lock = await client.getMailboxLock(path);
      try {
        const loose: number[] = [];
        if (client.mailbox && client.mailbox.exists) {
          for await (const m of client.fetch("1:*", { uid: true, labels: true })) if (looseWithout([...(m.labels ?? [])], path)) loose.push(m.uid);
        }
        if (loose.length && !(await client.messageFlagsAdd(uidRange(loose), ["\\Inbox"], { uid: true, useLabels: true }))) {
          throw new HttpError(502, "Gmail no ha devuelto los correos a la bandeja de entrada: la etiqueta no se ha borrado");
        }
        returned = loose.length;
      } finally {
        lock.release();
      }
    }
    try {
      await client.mailboxDelete(path);
    } catch (err) {
      const e = err as { responseText?: string; message?: string };
      throw new HttpError(502, `Gmail no ha borrado la etiqueta: ${e.responseText ?? e.message}`);
    }
    return null;
  });
  if (trash === null) return { moved: returned };
  const r = await mergeFolder(account, secrets, path, trash);
  if (!r.deleted) throw new HttpError(409, `No se ha borrado «${path}»: le han quedado ${r.left} correos`);
  return { moved: r.moved };
}

export interface MergeResult {
  from: string;
  into: string | null;
  moved: number;
  /** Lo que sigue en la carpeta (si no es 0, no se ha borrado). */
  left: number;
  deleted: boolean;
}

/**
 * Pasa todos los correos de `from` a `into` (sin `into`, ninguno) y borra `from` si queda vacía. No toca la bandeja de
 * entrada, las carpetas que no son de correo (calendario, contactos…), las que el servidor marca como especiales
 * (salvo la de archivo que la cuenta sustituye con archiveFolder) ni una carpeta con subcarpetas.
 */
export async function mergeFolder(account: Account, secrets: SecretStore, from: string, into?: string): Promise<MergeResult> {
  return withConnection(account, secrets, async (client) => {
    const list = await client.list();
    const src = list.find((f) => f.path === from);
    if (!src) throw new HttpError(404, `No existe la carpeta «${from}»`);
    if (src.path.toUpperCase() === "INBOX") throw new HttpError(400, "La bandeja de entrada no se toca");
    if (NON_MAIL.test(src.path) || src.flags.has("\\Noselect")) throw new HttpError(400, `«${from}» no es una carpeta de correo`);
    if (src.specialUse && specialUseOf(src, account) !== null) throw new HttpError(400, `«${from}» es la carpeta ${src.specialUse} del servidor: no se borra`);
    const delimiter = src.delimiter || "/";
    if (list.some((f) => f.path.startsWith(`${src.path}${delimiter}`))) throw new HttpError(400, `«${from}» tiene subcarpetas`);

    let moved = 0;
    let target: string | null = null;
    if (into) {
      const dst = list.find((f) => f.path === into);
      if (!dst || dst.path === src.path) throw new HttpError(400, `No existe la carpeta de destino «${into}»`);
      if (NON_MAIL.test(dst.path) || dst.flags.has("\\Noselect")) throw new HttpError(400, `«${into}» no es una carpeta de correo`);
      target = dst.path;
      const lock = await client.getMailboxLock(src.path);
      try {
        const exists = client.mailbox ? client.mailbox.exists : 0;
        if (exists > 0) {
          await client.messageMove("1:*", dst.path);
          moved = exists;
        }
      } finally {
        lock.release();
      }
    }
    const status = await client.status(src.path, { messages: true });
    if (!status) throw new HttpError(502, `No se puede leer «${src.path}»`);
    const left = status.messages ?? 0;
    if (left > 0) return { from: src.path, into: target, moved, left, deleted: false };
    try {
      await client.mailboxDelete(src.path);
    } catch (err) {
      // Lo que dice el servidor (un Exchange no deja borrar sus carpetas propias, aunque estén vacías).
      const e = err as { responseText?: string; message?: string };
      throw new HttpError(502, `El servidor no ha borrado «${src.path}»: ${e.responseText ?? e.message}`);
    }
    return { from: src.path, into: target, moved, left: 0, deleted: true };
  });
}
