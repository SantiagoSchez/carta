// Juntar carpetas repetidas de una cuenta (las que dejan los distintos clientes en un mismo buzón: «enviados» y
// «Elementos enviados», «Archive» y «Archivo»…): pasa todos los correos de una a otra y borra la que queda vacía.
// Solo por la API de administración.

import type { Account } from "./config.js";
import { withConnection } from "./imap.js";
import type { SecretStore } from "./secrets.js";
import { NON_MAIL, specialUseOf } from "./sync.js";
import { HttpError } from "./web.js";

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
      const said = (err as { responseText?: string }).responseText;
      throw new HttpError(502, `El servidor no deja borrar «${src.path}»${said ? `: ${said}` : ""}`);
    }
    return { from: src.path, into: target, moved, left: 0, deleted: true };
  });
}
