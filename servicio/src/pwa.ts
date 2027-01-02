// API de la PWA sobre la copia local (con sesión o con el token de administración):
//
//   GET    /api/mailboxes                    cuentas (con su color), carpetas, etiquetas, sin leer y sincronización
//   GET    /api/messages?view=&account=&folder=&label=&q=&unread=&flagged=&attachments=&tome=&mentions=
//                       &threads=&sort=date|from|subject&asc=&offset=&limit=
//                                            conversaciones (o correos sueltos con threads=0), fijadas primero, y si puede
//                                            haber más antiguos en el servidor (older)
//   GET    /api/messages/:id                 el correo y su conversación entera, con cuerpos, adjuntos y las reacciones a cada uno
//   POST   /api/messages/:id/seen            {seen, thread?}  marca leído o no (con thread, toda la conversación)
//   POST   /api/messages/:id/flagged         {flagged}
//   POST   /api/messages/:id/pinned          {pinned}         fija la conversación arriba del todo
//   POST   /api/messages/:id/snoozed         {at}             pospone la conversación hasta esa fecha ISO (ver snooze.ts); con null, ya no
//   POST   /api/messages/:id/trash           {thread?}        a la papelera de su cuenta (con thread, la conversación)
//   POST   /api/messages/:id/archive         {thread?}        al archivo (en Gmail, quita la etiqueta de la bandeja)
//   POST   /api/messages/:id/junk            {thread?, remember?}  a Correo no deseado y apunta la regla del remitente
//   POST   /api/messages/:id/not-junk        {thread?, remember?}  de Correo no deseado a la bandeja de entrada y apunta la regla
//                                            las cuatro, y move, devuelven {undo}: con POST /api/undo {…undo} vuelve todo a su sitio
//   POST   /api/messages/:id/move            {to, thread?, label?}  a otra carpeta de su cuenta (en Gmail, a una etiqueta: la pone
//                                            y quita la bandeja de entrada y, si se da, `label`, desde la que se mueve)
//   POST   /api/batch                        {ids, action, thread?, to?, label?}  lo mismo sobre varias conversaciones, de una o de varias
//                                            cuentas (action: trash, archive, move, seen, unseen, flag o unflag) → {done, failed, undo}
//   POST   /api/folders                      {account, name, parent?}  crea una carpeta (en Gmail, una etiqueta) → {path}
//   DELETE /api/folders                      {account, path, toInbox?}  la borra: sus correos van a la papelera (en Gmail, solo pierden la
//                                            etiqueta; con toInbox, los que no tengan otra vuelven a la bandeja) → {moved}
//   POST   /api/older                        {view|folder|label, account?}  trae del servidor la siguiente tanda de correos
//                                            más antiguos que la copia → {loaded, more, failed}
//   DELETE /api/messages/:id                 borra un borrador (solo borradores)
//   POST   /api/messages/:id/send            envía un borrador tal cual (solo borradores)
//   GET    /api/messages/:id/parts/:part     un adjunto o una imagen incrustada, del servidor (?download=1 para bajarlo)
//   GET    /api/messages/:id/eml             el correo original en formato .eml (RFC 5322), del servidor
//   GET    /api/remote-images                remitentes de los que se muestran siempre las imágenes
//   PUT    /api/remote-images                {address, allowed|blocked}, o {all} para mostrar siempre las de todos, menos en Correo no deseado
//   GET    /api/spam-rules                   remitentes/dominios deseados y no deseados
//   PUT    /api/spam-rules                   {address, kind: trusted|junk|none}
//   GET    /api/sync, POST /api/sync         estado de la sincronización, y pedir una vuelta ya
//   GET    /api/compose?mode=new|reply|replyall|forward|draft&id=&account=
//                                            con qué se abre el editor: destinatarios, asunto, cuerpo con firma y cita
//   POST   /api/compose/draft                {…lo del editor}  guarda el borrador en el servidor (sustituye al anterior)
//   POST   /api/compose/send                 {…lo del editor}  envía por SMTP (ver outgoing.ts)
//   POST   /api/compose/discard              {account, replaces}  descarta: borra el borrador guardado
//   GET    /api/tracking                     lo enviado (cuándo y si se ha respondido) y los correos con seguimiento y sus aperturas
//   PUT    /api/tracking                     {byDefault}  si los correos nuevos llevan seguimiento
//   POST   /api/tracking/test                una imagen de prueba → {id, url}; GET /api/tracking/test/:id dice si ha llegado → {seen}
//   GET    /api/scheduled                    los correos programados, por hora → {items}
//   POST   /api/scheduled                    {…lo del editor, at}  lo programa y quita su borrador (at: fecha ISO; ver scheduled.ts)
//   PUT    /api/scheduled/:id                {at}  le cambia la hora
//   POST   /api/scheduled/:id/send           lo envía ya
//   POST   /api/scheduled/:id/draft          lo desprograma y lo devuelve a Borradores → {draftId}
//   DELETE /api/scheduled/:id                lo desprograma y lo borra
//   POST   /api/uploads?filename=            el fichero en el cuerpo: un adjunto para el editor → {id, filename, size}
//   GET    /api/uploads/:id                  ese adjunto, para verlo desde el editor (?download=1 para bajarlo)
//   POST   /api/view-keys                    {paths}  firma esas rutas de adjuntos para abrirlas sin la cookie (?key=) → {keys}
//   GET    /api/contacts?q=&limit=           direcciones para autocompletar, de la copia local
//   GET    /api/avatars/:address             la foto o el logotipo de esa dirección (ver avatars.ts), con X-Avatar-Kind: photo|logo; 204 si no
//                                            tiene, 503 si no se ha podido saber y 404 si están desactivadas
//   PUT    /api/avatars                      {enabled}  si se buscan fuera las imágenes de los remitentes
//   GET    /api/twb                          si hay token de twb y qué permite (lo prueba contra twb; ?check=0, sin probarlo)
//   PUT    /api/twb/browser-url              {url}  la dirección con la que el navegador abre twb, para enseñar su diálogo ("", la del servidor)
//   PUT    /api/twb/token, DELETE …          {token}  guarda el token de twb (de lectura y escritura) o lo quita
//   GET    /api/twb/targets                  las máquinas de twb, sus carpetas, su agente y su carga, para «Abrir en twb»
//   GET    /api/twb/branches?host&folder&sub las ramas de origin de esa carpeta, para la rama base de un worktree
//   POST   /api/twb/tasks                    {id, request}  lanza lo que pide el diálogo de twb sobre ese correo (ver twb.ts)
//   GET    /api/twb/actions, PUT …           {actions}  los botones de twb de la barra del lector (Ajustes › twb)
//   POST   /api/twb/actions/:action/run      {id, context?}  lanza el botón sobre ese correo (con contexto adicional opcional)
//   GET    /api/events                       avisos (Server-Sent Events): «changed» si cambian los correos, «sync» si
//                                            una cuenta empieza o acaba una vuelta; la PWA se refresca con ellos

import type { ImapFlow } from "imapflow";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { findAccount, type Account } from "./config.js";
import { warmSession, withImap } from "./imap.js";
import { inlinePart } from "./inline.js";
import { decodeId, encodeId, type MessageRef } from "./messages.js";
import type { Context } from "./mcp.js";
import type { Avatars } from "./avatars.js";
import { normalizeExactEmail, type Prefs } from "./prefs.js";
import { foldReactions } from "./reactions.js";
import { refOf, summary, VIEWS, type Sort, type Store, type StoredMessage, type View } from "./store.js";
import { hasOlder, loadOlder, olderTargets, type OlderQuery } from "./older.js";
import { specialUseOf, windowStart, type Syncer } from "./sync.js";
import { composeStart, deleteDraftOnServer, discardDraft, resolveReplacedDraftId, saveDraftFromPwa, sendDraftFromPwa, sendFromPwa, smtpTransport, type ComposeMode, type Outgoing } from "./outgoing.js";
import { Pgp } from "./pgp.js";
import type { Contact } from "./store.js";
import { createFolder, deleteFolder, isDestination } from "./folders.js";
import { viewKey } from "./viewkeys.js";
import type { Scheduled } from "./scheduled.js";
import type { Snoozer } from "./snooze.js";
import type { Tracking } from "./tracking.js";
import { attachmentHeaders, boolField, field, HttpError, readJson, send } from "./web.js";
import { actionTask, browserUrl, mailOrigin, parseActions, parseBrowserUrl, TaskBody, Twb, type TwbStatus } from "./twb.js";
import { z } from "zod";

export interface PwaContext extends Context {
  store: Store;
  syncer: Syncer;
  prefs: Prefs;
  avatars: Avatars;
  scheduled: Scheduled;
  snoozer: Snoozer;
  /** Solo si está configurado (MAIL_TRACKING_URL). */
  tracking?: Tracking;
}

export const PALETTE = ["red", "purple", "yellow", "blue", "green", "teal"] as const;

function account(ctx: PwaContext, id: string) {
  try {
    return findAccount(ctx.settings, id);
  } catch (err) {
    throw new HttpError(404, (err as Error).message);
  }
}

function stored(ctx: PwaContext, id: string): { ref: MessageRef; msg: StoredMessage } {
  let ref: MessageRef;
  try {
    ref = decodeId(id);
  } catch (err) {
    throw new HttpError(404, (err as Error).message);
  }
  let msg = ctx.store.get(ref);
  if (!msg) {
    const replaced = resolveReplacedDraftId(id);
    if (replaced !== id) {
      ref = decodeId(replaced);
      msg = ctx.store.get(ref);
    }
  }
  if (!msg) throw new HttpError(404, "Ese correo no está en la copia local (es antiguo, o se borró o movió)");
  return { ref, msg };
}

function full(ctx: PwaContext, msg: StoredMessage) {
  const special = ctx.store.folder(msg.account, msg.folder)?.specialUse;
  const remote = ctx.prefs.remoteStatusFor(msg.from?.address, special === "\\Junk");
  const draft = msg.draft || msg.labels.includes("\\Draft") || special === "\\Drafts";
  return {
    ...summary(msg),
    draft,
    cc: msg.cc,
    messageId: msg.messageId,
    text: msg.bodyText,
    // Sin las imágenes de seguimiento propias: ver lo que envié, o a quien me cita, no es que lo hayan abierto.
    html: msg.bodyHtml && ctx.tracking ? ctx.tracking.strip(msg.bodyHtml) : msg.bodyHtml,
    attachments: msg.attachments,
    inline: msg.inline,
    remoteImages: remote.allowed,
    remoteImagesRule: remote.allowed ? remote.rule : null,
    remoteImagesBlocked: remote.blocked,
  };
}

function detail(ctx: PwaContext, msg: StoredMessage) {
  const conversation = ctx.store.conversation(msg);
  const { messages, reactions } = foldReactions(conversation.length ? conversation : [msg]);
  return {
    ...full(ctx, msg),
    pinned: ctx.store.pinned(msg),
    snoozedUntil: ctx.store.snoozedUntil(msg),
    conversation: messages.map((m) => ({
      ...full(ctx, m),
      reactions: (reactions.get(m) ?? []).map((r) => ({ id: encodeId(refOf(r)), emoji: r.reaction!.emoji!, from: r.from, date: new Date(r.date).toISOString() })),
    })),
  };
}

/** Pone o quita una marca a varios correos: una conexión por cuenta y un bloqueo por carpeta. */
export async function setFlags(ctx: PwaContext, msgs: StoredMessage[], flag: "\\Seen" | "\\Flagged", on: boolean) {
  const byAccount = new Map<string, StoredMessage[]>();
  for (const m of msgs) byAccount.set(m.account, [...(byAccount.get(m.account) ?? []), m]);
  for (const [accountId, list] of byAccount) {
    await withImap(account(ctx, accountId), ctx.secrets, async (client) => {
      const byFolder = new Map<string, StoredMessage[]>();
      for (const m of list) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m]);
      for (const [folder, items] of byFolder) {
        const lock = await client.getMailboxLock(folder);
        try {
          const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
          const valid = items.filter((m) => m.uidValidity === uidValidity);
          if (!valid.length) throw new HttpError(409, "La carpeta ha cambiado: vuelve a cargar");
          const uids = valid.map((m) => m.uid).join(",");
          if (on) await client.messageFlagsAdd(uids, [flag], { uid: true });
          else await client.messageFlagsRemove(uids, [flag], { uid: true });
          ctx.store.updateFlags(
            accountId,
            folder,
            valid.map((m) => ({
              uid: m.uid,
              seen: flag === "\\Seen" ? on : m.seen,
              flagged: flag === "\\Flagged" ? on : m.flagged,
              answered: m.answered,
              draft: m.draft,
              labels: m.labels,
            })),
          );
        } finally {
          lock.release();
        }
      }
    });
  }
  return { ok: true, changed: msgs.length };
}

const OlderBody = z.object({
  account: z.string().optional(),
  view: z.enum(Object.keys(VIEWS) as [View, ...View[]]).optional(),
  folder: z.string().optional(),
  label: z.string().optional(),
});

/** Cómo deshacer una papelera o un archivo: volver a llevar a `to` lo que se movió a `from` (por los UID que dio el
 *  servidor o, si no los da, por su Message-ID) o, en Gmail, volver a poner y quitar las etiquetas que cambiaron (por
 *  defecto, devolver la de la bandeja de entrada). */
const UndoBody = z.object({
  moves: z
    .array(
      z.object({
        account: z.string(),
        from: z.string(),
        to: z.string(),
        uidValidity: z.string().nullable(),
        uids: z.array(z.number().int().positive()),
        messageIds: z.array(z.string()),
      }),
    )
    .default([]),
  labels: z
    .array(
      z.object({
        account: z.string(),
        folder: z.string(),
        uidValidity: z.string(),
        uids: z.array(z.number().int().positive()),
        add: z.array(z.string()).default(["\\Inbox"]),
        remove: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  spamRule: z.object({ rule: z.string(), prev: z.enum(["trusted", "junk", "none"]) }).optional(),
});
type Undo = z.infer<typeof UndoBody>;
type UndoMove = Undo["moves"][number];

/** Los que son más antiguos que la ventana de la copia: al cambiarlos de sitio hay que apuntarlos para no perderlos de vista. */
const old = (items: StoredMessage[]) => items.filter((m) => m.date < windowStart());

/** Mueve y apunta cómo deshacerlo. `to` dice adónde vuelve cada correo (en Gmail, a la bandeja si estaba en ella). */
async function moveWithUndo(ctx: PwaContext, client: ImapFlow, accountId: string, folder: string, items: StoredMessage[], dest: string, to: (m: StoredMessage) => string): Promise<UndoMove[]> {
  const res = await client.messageMove(items.map((m) => m.uid).join(","), dest, { uid: true });
  const map = res ? res.uidMap : undefined;
  ctx.store.keep(accountId, dest, old(items).map((m) => map?.get(m.uid)).filter((u): u is number => !!u));
  const groups = new Map<string, StoredMessage[]>();
  for (const m of items) groups.set(to(m), [...(groups.get(to(m)) ?? []), m]);
  return [...groups].map(([target, list]) => ({
    account: accountId,
    from: dest,
    to: target,
    uidValidity: map && res && res.uidValidity !== undefined ? String(res.uidValidity) : null,
    uids: map ? list.map((m) => map.get(m.uid)).filter((u): u is number => !!u) : [],
    messageIds: list.map((m) => m.messageId).filter((x): x is string => !!x),
  }));
}

/** Deshace una papelera o un archivo. */
async function undoMove(ctx: PwaContext, undo: Undo) {
  let restored = 0;
  const touched = new Set<string>();
  for (const step of undo.moves) {
    touched.add(step.account);
    await withImap(account(ctx, step.account), ctx.secrets, async (client) => {
      const lock = await client.getMailboxLock(step.from);
      try {
        let uids = step.uidValidity === String(client.mailbox && client.mailbox.uidValidity) ? step.uids : [];
        if (!uids.length && step.messageIds.length) {
          // Sin los UID del servidor: se buscan entre los últimos que han entrado en la carpeta.
          const exists = client.mailbox ? client.mailbox.exists : 0;
          const wanted = new Set(step.messageIds);
          if (exists) {
            for await (const m of client.fetch(`${Math.max(1, exists - 199 - wanted.size)}:*`, { uid: true, envelope: true })) {
              if (m.envelope?.messageId && wanted.has(m.envelope.messageId)) uids.push(m.uid);
            }
          }
        }
        if (!uids.length) throw new HttpError(409, "Ya no está donde se movió: búscalo en la papelera o en el archivo");
        const back = await client.messageMove(uids.join(","), step.to, { uid: true });
        // No se sabe si eran antiguos: se apuntan todos, por si lo eran.
        if (back && back.uidMap) ctx.store.keep(step.account, step.to, [...back.uidMap.values()]);
        restored += uids.length;
      } finally {
        lock.release();
      }
    });
  }
  for (const step of undo.labels) {
    touched.add(step.account);
    await withImap(account(ctx, step.account), ctx.secrets, async (client) => {
      const lock = await client.getMailboxLock(step.folder);
      try {
        if (String(client.mailbox && client.mailbox.uidValidity) !== step.uidValidity) throw new HttpError(409, "La carpeta ha cambiado: vuelve a cargar");
        const uids = step.uids.join(",");
        if (step.add.length) await client.messageFlagsAdd(uids, step.add, { uid: true, useLabels: true });
        if (step.remove.length) await client.messageFlagsRemove(uids, step.remove, { uid: true, useLabels: true });
        restored += step.uids.length;
      } finally {
        lock.release();
      }
    });
  }
  if (undo.spamRule) {
    ctx.prefs.setSpamRule(undo.spamRule.rule, undo.spamRule.prev);
  }
  for (const id of touched) ctx.syncer.syncSoon(id, 0);
  return { ok: true, restored };
}

/** Los correos sobre los que actúa una orden: cada uno de `msgs` y, con `wholeThread`, los de su hilo que cumplan `wanted`. Sin repetir. */
function targetsOf(ctx: PwaContext, msgs: StoredMessage[], wholeThread: boolean, wanted: (copy: StoredMessage, msg: StoredMessage) => boolean): StoredMessage[] {
  const out = new Map<string, StoredMessage>();
  for (const msg of msgs) {
    const copies = wholeThread ? ctx.store.threadCopies(msg) : [msg];
    for (const m of copies) if (wanted(m, msg)) out.set(`${m.uid} ${m.folder}`, m);
  }
  return [...out.values()];
}

/** Ejecuta `fn` una vez por carpeta, con ella abierta y los correos que siguen siendo los mismos. Si no queda ninguno, lo dice. */
async function eachFolder(client: ImapFlow, targets: StoredMessage[], fn: (folder: string, valid: StoredMessage[], uidValidity: string) => Promise<void>): Promise<void> {
  const byFolder = new Map<string, StoredMessage[]>();
  for (const m of targets) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m]);
  let any = false;
  for (const [folder, items] of byFolder) {
    const lock = await client.getMailboxLock(folder);
    try {
      const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
      const valid = items.filter((m) => m.uidValidity === uidValidity);
      if (!valid.length) continue;
      any = true;
      await fn(folder, valid, uidValidity);
    } finally {
      lock.release();
    }
  }
  if (!any) throw new HttpError(409, "La carpeta ha cambiado: vuelve a cargar");
}

// Estas tres reciben uno o varios correos de la misma cuenta: con varios, todo va en una sola orden por carpeta.

/**
 * Lleva a la papelera unos correos o sus conversaciones. En Gmail, la conversación entera (como en su web); en las
 * demás, las copias que están en la misma carpeta que el correo, para no tirar también lo enviado. La papelera
 * es la que marca el servidor y, si no marca ninguna, la que lo parece por el nombre.
 */
async function trash(ctx: PwaContext, acc: Account, msgs: StoredMessage[], wholeThread: boolean) {
  const isTrash = (folder: string) => ctx.store.folder(acc.id, folder)?.specialUse === "\\Trash";
  const from = msgs.filter((m) => !isTrash(m.folder));
  if (!from.length) throw new HttpError(400, "Ya está en la papelera");
  const targets = targetsOf(ctx, from, wholeThread, (m, msg) => !isTrash(m.folder) && (acc.gmail || m.folder === msg.folder));

  const undo: Undo = { moves: [], labels: [] };
  await withImap(acc, ctx.secrets, async (client) => {
    const folders = await client.list();
    const dest = folders.find((f) => f.specialUse === "\\Trash") ?? folders.find((f) => specialUseOf(f, acc) === "\\Trash");
    if (!dest) throw new HttpError(409, "Esta cuenta no tiene papelera");
    await eachFolder(client, targets, async (folder, valid) => {
      // En Gmail se vuelve a la bandeja de entrada (lo que estaba en ella) o a Todos; en las demás, a su carpeta.
      undo.moves.push(...(await moveWithUndo(ctx, client, acc.id, folder, valid, dest.path, (m) => (acc.gmail && m.labels.includes("\\Inbox") ? "INBOX" : folder))));
      ctx.store.delete(acc.id, folder, valid.map((m) => m.uid));
    });
  });
  // La papelera se pone al día en la siguiente vuelta, que se pide ya.
  ctx.syncer.requestSync();
  return { ok: true, moved: targets.length, undo };
}

/**
 * Archiva unos correos o sus conversaciones. En Gmail, archivar es quitar la etiqueta de la bandeja de entrada a todo
 * el hilo; en las demás, mover a la carpeta de archivo que marca el servidor las copias de la carpeta actual.
 */
async function archive(ctx: PwaContext, acc: Account, msgs: StoredMessage[], wholeThread: boolean) {
  const undo: Undo = { moves: [], labels: [] };
  if (acc.gmail) {
    const targets = targetsOf(ctx, msgs, wholeThread, (m) => m.labels.includes("\\Inbox"));
    if (!targets.length) throw new HttpError(400, "Ya está archivada");
    await withImap(acc, ctx.secrets, (client) =>
      eachFolder(client, targets, async (folder, valid, uidValidity) => {
        await client.messageFlagsRemove(valid.map((m) => m.uid).join(","), ["\\Inbox"], { uid: true, useLabels: true });
        ctx.store.keep(acc.id, folder, old(valid).map((m) => m.uid));
        undo.labels.push({ account: acc.id, folder, uidValidity, uids: valid.map((m) => m.uid), add: ["\\Inbox"], remove: [] });
        ctx.store.updateFlags(
          acc.id,
          folder,
          valid.map((m) => ({ uid: m.uid, seen: m.seen, flagged: m.flagged, answered: m.answered, draft: m.draft, labels: m.labels.filter((l) => l !== "\\Inbox") })),
        );
      }),
    );
    return { ok: true, moved: targets.length, undo };
  }

  const from = msgs.filter((m) => ctx.store.folder(acc.id, m.folder)?.specialUse !== "\\Archive");
  if (!from.length) throw new HttpError(400, "Ya está archivada");
  const targets = targetsOf(ctx, from, wholeThread, (m, msg) => m.folder === msg.folder);
  await withImap(acc, ctx.secrets, async (client) => {
    const dest = (await client.list()).find((f) => specialUseOf(f, acc) === "\\Archive");
    if (!dest) throw new HttpError(409, "Esta cuenta no tiene carpeta de archivo");
    await eachFolder(client, targets, async (folder, valid) => {
      undo.moves.push(...(await moveWithUndo(ctx, client, acc.id, folder, valid, dest.path, () => folder)));
      ctx.store.delete(acc.id, folder, valid.map((m) => m.uid));
    });
  });
  ctx.syncer.requestSync();
  return { ok: true, moved: targets.length, undo };
}

/** Remitente ajeno al que aplicar la regla de correo deseado / no deseado. */
function externalSenderOf(ctx: PwaContext, msg: StoredMessage, copies: StoredMessage[]): string | null {
  const own = new Set(ctx.settings.accounts.map((a) => a.address.toLowerCase()));
  for (const m of [msg, ...copies]) {
    const addr = m.from?.address.trim().toLowerCase();
    if (addr && !own.has(addr)) return addr;
  }
  return null;
}

/**
 * Marca un correo (o su conversación) como correo no deseado: lo mueve a la carpeta \Junk del servidor y guarda el
 * remitente para que futuros correos suyos vayan solos a Correo no deseado.
 */
async function markJunk(ctx: PwaContext, id: string, wholeThread: boolean, remember: boolean) {
  const { msg } = stored(ctx, id);
  const acc = account(ctx, msg.account);
  const isJunk = (folder: string) => ctx.store.folder(msg.account, folder)?.specialUse === "\\Junk";
  if (isJunk(msg.folder)) throw new HttpError(400, "Ya está en Correo no deseado");
  const copies = wholeThread ? ctx.store.threadCopies(msg) : [msg];
  const targets = copies.filter((m) => !isJunk(m.folder) && (acc.gmail || m.folder === msg.folder));
  if (!targets.some((m) => m.uid === msg.uid && m.folder === msg.folder)) targets.push(msg);

  const undo: Undo = { moves: [], labels: [] };
  await withImap(acc, ctx.secrets, async (client) => {
    const folders = await client.list();
    const dest = folders.find((f) => f.specialUse === "\\Junk") ?? folders.find((f) => specialUseOf(f, acc) === "\\Junk");
    if (!dest) throw new HttpError(409, "Esta cuenta no tiene carpeta de Correo no deseado");
    const byFolder = new Map<string, StoredMessage[]>();
    for (const m of targets) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m]);
    for (const [folder, items] of byFolder) {
      const lock = await client.getMailboxLock(folder);
      try {
        const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
        const valid = items.filter((m) => m.uidValidity === uidValidity);
        if (!valid.length) continue;
        undo.moves.push(...(await moveWithUndo(ctx, client, msg.account, folder, valid, dest.path, (m) => (acc.gmail && m.labels.includes("\\Inbox") ? "INBOX" : folder))));
        ctx.store.delete(msg.account, folder, valid.map((m) => m.uid));
      } finally {
        lock.release();
      }
    }
  });
  let sender: string | null = null;
  if (remember) {
    const addr = externalSenderOf(ctx, msg, copies);
    if (addr) {
      undo.spamRule = ctx.prefs.setSpamRule(addr, "junk");
      sender = undo.spamRule.rule;
    }
  }
  ctx.syncer.syncSoon(acc.id, 0);
  return { ok: true, moved: targets.length, sender, undo };
}

/**
 * Saca un correo (o su conversación) de Correo no deseado hacia la bandeja de entrada y guarda el remitente como
 * deseado para que futuros correos suyos entren en la bandeja de entrada.
 */
async function markNotJunk(ctx: PwaContext, id: string, wholeThread: boolean, remember: boolean) {
  const { msg } = stored(ctx, id);
  const acc = account(ctx, msg.account);
  const isJunk = (folder: string) => ctx.store.folder(msg.account, folder)?.specialUse === "\\Junk";
  if (!isJunk(msg.folder)) throw new HttpError(400, "Ese correo no está en Correo no deseado");
  const copies = wholeThread ? ctx.store.threadCopies(msg) : [msg];
  const targets = copies.filter((m) => isJunk(m.folder));
  if (!targets.some((m) => m.uid === msg.uid && m.folder === msg.folder)) targets.push(msg);

  const undo: Undo = { moves: [], labels: [] };
  await withImap(acc, ctx.secrets, async (client) => {
    const folders = await client.list();
    const dest =
      folders.find((f) => f.specialUse === "\\Inbox") ??
      folders.find((f) => specialUseOf(f, acc) === "\\Inbox") ??
      folders.find((f) => f.path.toUpperCase() === "INBOX");
    const destPath = dest?.path ?? "INBOX";
    const byFolder = new Map<string, StoredMessage[]>();
    for (const m of targets) byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m]);
    for (const [folder, items] of byFolder) {
      const lock = await client.getMailboxLock(folder);
      try {
        const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
        const valid = items.filter((m) => m.uidValidity === uidValidity);
        if (!valid.length) continue;
        undo.moves.push(...(await moveWithUndo(ctx, client, msg.account, folder, valid, destPath, () => folder)));
        ctx.store.delete(msg.account, folder, valid.map((m) => m.uid));
      } finally {
        lock.release();
      }
    }
  });
  let sender: string | null = null;
  if (remember) {
    const addr = externalSenderOf(ctx, msg, copies);
    if (addr) {
      undo.spamRule = ctx.prefs.setSpamRule(addr, "trusted");
      sender = undo.spamRule.rule;
    }
  }
  ctx.syncer.syncSoon(acc.id, 0);
  return { ok: true, moved: targets.length, sender, undo };
}

/**
 * Mueve unos correos o sus conversaciones a otra carpeta de su cuenta: las copias que están en la misma carpeta que el correo.
 * En Gmail, mover es ponerle la etiqueta y quitarlo de la bandeja de entrada (y de `fromLabel`, la etiqueta desde la que
 * se mueve), como en su web; desde su papelera o su spam sí se mueve de carpeta.
 */
async function moveToFolder(ctx: PwaContext, acc: Account, msgs: StoredMessage[], to: string, wholeThread: boolean, fromLabel?: string) {
  const isDraft = (m: StoredMessage) => m.draft || m.labels.includes("\\Draft") || ctx.store.folder(m.account, m.folder)?.specialUse === "\\Drafts";
  const mails = msgs.filter((m) => !isDraft(m));
  if (!mails.length) throw new HttpError(400, "Los borradores no se pueden mover de carpeta");
  const byLabels = (folder: string) => acc.gmail && ctx.store.folder(acc.id, folder)?.specialUse === "\\All";
  const from = mails.filter((m) => byLabels(m.folder) || m.folder !== to);
  if (!from.length) throw new HttpError(400, "Ya está en esa carpeta");
  const targets = targetsOf(ctx, from, wholeThread, (m, msg) => m.folder === msg.folder && !isDraft(m));

  const undo: Undo = { moves: [], labels: [] };
  await withImap(acc, ctx.secrets, async (client) => {
    const dest = (await client.list()).find((f) => f.path === to);
    if (!dest) throw new HttpError(404, `No existe la carpeta «${to}»`);
    if (!isDestination(dest, acc)) throw new HttpError(400, `No se pueden mover correos a «${to}»`);
    await eachFolder(client, targets, async (folder, valid, uidValidity) => {
      if (!byLabels(folder)) {
        undo.moves.push(...(await moveWithUndo(ctx, client, acc.id, folder, valid, dest.path, () => folder)));
        ctx.store.delete(acc.id, folder, valid.map((m) => m.uid));
        return;
      }
      const label = dest.path.toUpperCase() === "INBOX" ? "\\Inbox" : dest.path;
      const drop = ["\\Inbox", ...(fromLabel ? [fromLabel] : [])].filter((l) => l !== label);
      const uidsOf = (list: StoredMessage[]) => list.map((m) => m.uid);
      const step = (list: StoredMessage[], add: string[], remove: string[]) => undo.labels.push({ account: acc.id, folder, uidValidity, uids: uidsOf(list), add, remove });
      const lacking = valid.filter((m) => !m.labels.includes(label));
      const dropping = drop.map((l) => ({ label: l, from: valid.filter((m) => m.labels.includes(l)) })).filter((d) => d.from.length);
      if (!lacking.length && !dropping.length) throw new HttpError(400, "Ya está en esa carpeta");
      // Primero se pone la nueva: si algo falla a medias, el correo no se queda sin ninguna.
      if (lacking.length) {
        if (!(await client.messageFlagsAdd(uidsOf(lacking).join(","), [label], { uid: true, useLabels: true }))) throw new HttpError(502, "Gmail no ha puesto la etiqueta");
        step(lacking, [], [label]);
      }
      for (const d of dropping) {
        if (!(await client.messageFlagsRemove(uidsOf(d.from).join(","), [d.label], { uid: true, useLabels: true }))) throw new HttpError(502, "Gmail no ha quitado la etiqueta anterior");
        step(d.from, [d.label], []);
      }
      ctx.store.keep(acc.id, folder, uidsOf(old(valid)));
      ctx.store.updateFlags(
        acc.id,
        folder,
        valid.map((m) => ({
          uid: m.uid,
          seen: m.seen,
          flagged: m.flagged,
          answered: m.answered,
          draft: m.draft,
          labels: [...new Set([...m.labels.filter((l) => !drop.includes(l)), label])].sort(),
        })),
      );
    });
  });
  ctx.syncer.syncSoon(acc.id, 0);
  return { ok: true, moved: targets.length, undo };
}

const BatchBody = z
  .object({
    ids: z.array(z.string()).min(1).max(1000),
    action: z.enum(["trash", "archive", "move", "seen", "unseen", "flag", "unflag"]),
    thread: z.boolean().default(false),
    to: z.string().min(1).optional(),
    label: z.string().optional(),
  })
  .refine((b) => b.action !== "move" || b.to, "Falta la carpeta");

/** Una acción sobre varias conversaciones. Las cuentas van a la vez y cada una por su lado: si una falla, las demás siguen. */
async function batch(ctx: PwaContext, body: z.infer<typeof BatchBody>) {
  const failed: { ids: string[]; error: string }[] = [];
  const byAccount = new Map<string, { ids: string[]; msgs: StoredMessage[] }>();
  for (const id of new Set(body.ids)) {
    try {
      const { msg } = stored(ctx, id);
      const group = byAccount.get(msg.account) ?? { ids: [], msgs: [] };
      byAccount.set(msg.account, group);
      group.ids.push(id);
      group.msgs.push(msg);
    } catch (err) {
      failed.push({ ids: [id], error: (err as Error).message });
    }
  }
  const run = async (acc: Account, msgs: StoredMessage[]): Promise<Undo | undefined> => {
    if (body.action === "trash") return (await trash(ctx, acc, msgs, body.thread)).undo;
    if (body.action === "archive") return (await archive(ctx, acc, msgs, body.thread)).undo;
    if (body.action === "move") return (await moveToFolder(ctx, acc, msgs, body.to!, body.thread, body.label)).undo;
    const flag = body.action === "seen" || body.action === "unseen" ? "\\Seen" : "\\Flagged";
    const on = body.action === "seen" || body.action === "flag";
    const all = new Map((flag === "\\Seen" && body.thread ? msgs.flatMap((m) => ctx.store.conversation(m)) : msgs).map((m) => [`${m.uid} ${m.folder}`, m]));
    const targets = [...all.values()].filter((m) => (flag === "\\Seen" ? m.seen : m.flagged) !== on);
    if (targets.length) await setFlags(ctx, targets, flag, on);
    return undefined;
  };
  const done: string[] = [];
  const undo: Undo = { moves: [], labels: [] };
  await Promise.all(
    [...byAccount].map(async ([accountId, { ids, msgs }]) => {
      try {
        const u = await run(account(ctx, accountId), msgs);
        done.push(...ids);
        undo.moves.push(...(u?.moves ?? []));
        undo.labels.push(...(u?.labels ?? []));
      } catch (err) {
        console.error(`No se ha podido hacer «${body.action}» con ${ids.length} conversaciones de «${accountId}»: ${(err as Error).message}`);
        failed.push({ ids, error: (err as Error).message });
      }
    }),
  );
  return { done, failed, undo: undo.moves.length || undo.labels.length ? undo : undefined };
}

async function newFolder(ctx: PwaContext, accountId: string, name: string, parent?: string) {
  const acc = account(ctx, accountId);
  const { path } = await createFolder(acc, ctx.secrets, name, parent);
  // Se apunta ya, para que salga en la barra lateral sin esperar a la siguiente vuelta.
  if (acc.gmail) ctx.store.addLabel(acc.id, path);
  else ctx.store.setFolder({ account: acc.id, path, specialUse: null, uidValidity: null, lastSync: null });
  console.log(`Carpeta «${path}» creada en «${acc.id}»`);
  ctx.syncer.syncSoon(acc.id, 0);
  return { ok: true, path };
}

async function removeFolder(ctx: PwaContext, accountId: string, path: string, toInbox: boolean) {
  const acc = account(ctx, accountId);
  // Aunque falle: puede haber movido los correos y no haber podido borrar la carpeta.
  const { moved } = await deleteFolder(acc, ctx.secrets, path, toInbox).catch((err: unknown) => {
    ctx.syncer.syncSoon(acc.id, 0);
    throw err;
  });
  if (acc.gmail) ctx.store.removeLabel(acc.id, path, toInbox);
  else ctx.store.dropFolder(acc.id, path);
  console.log(`Carpeta «${path}» borrada en «${acc.id}»${moved ? `: ${moved} correos a la ${acc.gmail ? "bandeja de entrada" : "papelera"}` : ""}`);
  ctx.syncer.syncSoon(acc.id, 0);
  return { ok: true, moved };
}

async function deleteDraft(ctx: PwaContext, id: string) {
  const { ref, msg } = stored(ctx, id);
  const folder = ctx.store.folder(ref.account, ref.folder);
  const isDraft = msg.draft || folder?.specialUse === "\\Drafts" || msg.labels.includes("\\Draft");
  if (!isDraft) throw new HttpError(400, "Desde aquí solo se pueden borrar borradores");
  const acc = account(ctx, ref.account);
  await deleteDraftOnServer(ctx, acc, { id, messageId: msg.messageId });
  ctx.store.delete(ref.account, ref.folder, [ref.uid]);
  ctx.syncer.syncSoon(acc.id, 500);
  return { ok: true };
}

async function streamPart(ctx: PwaContext, id: string, part: string, download: boolean, res: ServerResponse) {
  const { ref, msg } = stored(ctx, id);
  const known = [...msg.attachments, ...msg.inline].find((p) => p.part === part);
  if (!known) throw new HttpError(404, "Ese correo no tiene esa parte");
  const headers = { ...attachmentHeaders(known.filename, known.contentType, download), "Cache-Control": "private, max-age=86400" };
  const together = download ? null : await inlinePart(ctx, ref, msg, part);
  if (together) {
    res.writeHead(200, { ...headers, "Content-Length": String(together.length) });
    res.end(together);
    return;
  }
  await withImap(account(ctx, ref.account), ctx.secrets, async (client) => {
    const lock = await client.getMailboxLock(ref.folder, { readOnly: true });
    try {
      const dl = await client.download(String(ref.uid), part, { uid: true });
      if (!("content" in dl) || !dl.content) throw new HttpError(404, "El servidor no tiene esa parte");
      res.writeHead(200, headers);
      await pipeline(dl.content, res);
    } finally {
      lock.release();
    }
  });
}

export function accountColor(a: Account, index: number): string {
  return a.color ?? PALETTE[index % PALETTE.length]!;
}

function mailboxes(ctx: PwaContext) {
  const counts = ctx.store.counts();
  return {
    accounts: ctx.settings.accounts.map((a, i) => ({
      id: a.id,
      name: a.name,
      address: a.address,
      color: accountColor(a, i),
      gmail: a.gmail,
      folders: ctx.store.folders(a.id).map((f) => ({ path: f.path, specialUse: f.specialUse })),
      labels: a.gmail ? ctx.store.labels(a.id) : [],
      unread: counts[a.id]?.views ?? {},
      unreadFolders: counts[a.id]?.folders ?? {},
      unreadLabels: counts[a.id]?.labels ?? {},
      totals: counts[a.id]?.totals ?? {},
      totalFolders: counts[a.id]?.totalFolders ?? {},
      totalLabels: counts[a.id]?.totalLabels ?? {},
    })),
    sync: ctx.syncer.statuses(),
    scheduled: ctx.scheduled.counts(),
    tracking: { enabled: !!ctx.tracking, byDefault: ctx.prefs.trackByDefault() },
    senderImages: ctx.prefs.senderImages(),
  };
}

async function sendAvatar(ctx: PwaContext, address: string, res: ServerResponse) {
  if (!ctx.prefs.senderImages()) throw new HttpError(404, "Las imágenes de los remitentes están desactivadas");
  let addr: string;
  try {
    addr = normalizeExactEmail(address);
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
  const image = await ctx.avatars.find(addr);
  const cache = { "Cache-Control": `private, max-age=${image?.provisional ? 300 : 86400}` };
  if (!image) {
    res.writeHead(204, cache);
    res.end();
    return;
  }
  res.writeHead(200, {
    ...cache,
    "Content-Type": image.type,
    "Content-Length": String(image.data.length),
    "X-Avatar-Kind": image.kind,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.end(image.data);
}

function trackingReport(ctx: PwaContext, tracking: Tracking) {
  const ids = new Set(ctx.settings.accounts.map((a) => a.id));
  const own = ctx.settings.accounts.map((a) => a.address);
  const sent = ctx.store.sent(own).filter((m) => ids.has(m.account));
  const replied = new Set(sent.filter((m) => m.replied).map((m) => m.messageId));
  return {
    enabled: true,
    url: tracking.url,
    byDefault: ctx.prefs.trackByDefault(),
    sent: sent.map(({ account, at, replied }) => ({ account, at, replied })),
    mails: tracking
      .list()
      .filter((m) => ids.has(m.account))
      .map(({ messageId, ...m }) => ({ ...m, id: ctx.store.byMessageId(m.account, messageId), replied: replied.has(messageId) })),
  };
}

const OutgoingBody = z.object({
  account: z.string(),
  to: z.array(z.string()).default([]),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).default([]),
  subject: z.string().default(""),
  html: z.string(),
  replyTo: z.string().optional(),
  forwardOf: z.string().optional(),
  thread: z.object({ inReplyTo: z.string().nullable(), references: z.string().nullable() }).optional(),
  attachments: z.array(z.union([z.object({ upload: z.string() }), z.object({ message: z.string(), part: z.string() })])).default([]),
  replaces: z.object({ id: z.string().nullish(), messageId: z.string().nullish(), account: z.string().optional() }).optional(),
  pgp: z.object({ sign: z.boolean().optional(), encrypt: z.boolean().optional() }).optional(),
  track: z.boolean().optional(),
});

function outgoing(body: unknown): Outgoing {
  const r = OutgoingBody.safeParse(body);
  if (!r.success) throw new HttpError(400, `Datos del correo no válidos: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data;
}

const MODES = new Set<ComposeMode>(["new", "reply", "replyall", "forward", "draft"]);

// Los contactos se recalculan como mucho cada minuto: salen de recorrer toda la copia.
let contactsCache: { at: number; list: Contact[] } | null = null;

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function contacts(ctx: PwaContext, q: string, limit: number): { name: string; address: string }[] {
  if (!contactsCache || Date.now() - contactsCache.at > 60_000) {
    contactsCache = { at: Date.now(), list: ctx.store.contacts(ctx.settings.accounts.map((a) => a.address)) };
  }
  const words = fold(q).split(/\s+/).filter(Boolean);
  const match = (c: Contact) => {
    const hay = fold(`${c.name} ${c.address}`);
    return words.every((w) => hay.includes(w));
  };
  // Primero los que empiezan por lo escrito (nombre, apellido o dirección); dentro, los de más trato y más recientes.
  const starts = (c: Contact) => (words[0] && fold(`${c.name} ${c.address}`).split(/[\s@.<>]+/).some((t) => t.startsWith(words[0]!)) ? 1 : 0);
  return contactsCache.list
    .filter(match)
    .sort((a, b) => starts(b) - starts(a) || b.score - a.score || b.last - a.last)
    .slice(0, limit)
    .map(({ name, address }) => ({ name, address }));
}

const VIEW_NAMES = new Set(Object.keys(VIEWS));
const SORTS = new Set(["date", "from", "subject"]);

/** Atiende la petición si es de la PWA; devuelve false si la ruta no es suya. */
// Avisos a las PWA abiertas. Los cambios llegan a ráfagas (una vuelta inserta por lotes): se juntan en uno cada 300 ms.
// Cada 25 s va un comentario para que ni Cloudflare ni el navegador den la conexión por muerta.
const streams = new Set<ServerResponse>();
const queued = new Map<string, NodeJS.Timeout>();
let wired = false;

function broadcast(event: string): void {
  if (queued.has(event)) return;
  const t = setTimeout(() => {
    queued.delete(event);
    for (const res of streams) res.write(`event: ${event}\ndata: {}\n\n`);
  }, 300);
  t.unref();
  queued.set(event, t);
}

function openEvents(ctx: PwaContext, req: IncomingMessage, res: ServerResponse): void {
  if (!wired) {
    wired = true;
    ctx.store.subscribe(() => broadcast("changed"));
    ctx.syncer.subscribe(() => broadcast("sync"));
    setInterval(() => {
      for (const r of streams) r.write(": ping\n\n");
    }, 25_000).unref();
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 5000\n\n");
  streams.add(res);
  req.on("close", () => streams.delete(res));
}

/** Nombre de fichero seguro acabado en .eml a partir del asunto del correo. */
export function emlFilename(subject: string): string {
  const cleaned = subject
    .slice(0, 1000)
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .replace(/\.eml$/i, "")
    .slice(0, 100)
    .trim()
    .replace(/\.+$/g, "");
  return `${cleaned || "correo"}.eml`;
}

function asciiFilename(name: string): string {
  const safe = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/["\\]/g, "")
    .trim();
  return safe && safe !== ".eml" ? safe : "correo.eml";
}

/** Descarga el RFC 5322 completo de un correo desde IMAP (para .eml, verificar firmas PGP o descifrar al vuelo). */
async function fetchRawMessage(ctx: PwaContext, ref: MessageRef): Promise<Buffer> {
  return withImap(account(ctx, ref.account), ctx.secrets, async (client) => {
    const lock = await client.getMailboxLock(ref.folder, { readOnly: true });
    try {
      if (String(client.mailbox && client.mailbox.uidValidity) !== ref.uidValidity) {
        throw new HttpError(409, "La carpeta ha cambiado: vuelve a cargar");
      }
      const m = await client.fetchOne(String(ref.uid), { uid: true, source: true }, { uid: true });
      if (!m || !m.source) throw new HttpError(404, "El correo ya no está en el servidor");
      return Buffer.from(m.source);
    } finally {
      lock.release();
    }
  });
}

export async function handlePwa(ctx: PwaContext, req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
  const method = req.method ?? "GET";
  const parts = path.split("/").filter(Boolean).slice(1).map(decodeURIComponent); // sin «api»
  const [resource, id, sub, arg, extra] = parts;
  const ok = (body: unknown) => {
    send(res, 200, body);
    return true;
  };

  if (resource === "mailboxes" && !id && method === "GET") return ok(mailboxes(ctx));
  if (resource === "undo" && !id && method === "POST") {
    const body = UndoBody.safeParse(await readJson(req, 1_000_000));
    if (!body.success) throw new HttpError(400, "No se sabe qué deshacer");
    return ok(await undoMove(ctx, body.data));
  }
  if (resource === "batch" && !id && method === "POST") {
    const body = BatchBody.safeParse(await readJson(req, 500_000));
    if (!body.success) throw new HttpError(400, "No se sabe qué hacer, o con qué correos");
    return ok(await batch(ctx, body.data));
  }
  if (resource === "events" && !id && method === "GET") {
    openEvents(ctx, req, res);
    return true;
  }
  if (resource === "sync" && !id) {
    if (method === "POST") ctx.syncer.requestSync();
    return ok({ accounts: ctx.syncer.statuses(), stats: ctx.store.stats() });
  }
  if (resource === "remote-images" && !id) {
    if (method === "PUT") {
      const body = (await readJson(req, 10_000)) as { address?: unknown; allowed?: unknown; blocked?: unknown; all?: unknown } | undefined;
      try {
        if (body?.all !== undefined) ctx.prefs.setAllRemoteImages(boolField(body, "all"));
        else {
          const addr = field(body, "address");
          if (typeof body?.blocked === "boolean") ctx.prefs.setBlockedRemoteImages(addr, body.blocked);
          else ctx.prefs.setRemoteImages(addr, boolField(body, "allowed"));
        }
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, (err as Error).message);
      }
    } else if (method !== "GET") return false;
    return ok({ addresses: ctx.prefs.remoteImages(), blocked: ctx.prefs.blockedRemoteImages(), all: ctx.prefs.allRemoteImages() });
  }
  if (resource === "avatars") {
    if (!id && method === "PUT") {
      const enabled = boolField(await readJson(req, 10_000), "enabled");
      ctx.prefs.setSenderImages(enabled);
      return ok({ enabled });
    }
    if (id && !sub && method === "GET") {
      await sendAvatar(ctx, id, res);
      return true;
    }
    return false;
  }
  if (resource === "spam-rules" && !id) {
    if (method === "PUT") {
      const body = (await readJson(req, 10_000)) as { address?: unknown; kind?: unknown } | undefined;
      const kind = body?.kind;
      if (kind !== "trusted" && kind !== "junk" && kind !== "none") throw new HttpError(400, "El tipo debe ser trusted, junk o none");
      try {
        ctx.prefs.setSpamRule(field(body, "address"), kind);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, (err as Error).message);
      }
    } else if (method !== "GET") return false;
    return ok({ trusted: ctx.prefs.trustedSenders(), junk: ctx.prefs.junkSenders() });
  }
  if (resource === "compose") {
    if (!id && method === "GET") {
      const p = url.searchParams;
      const mode = (p.get("mode") ?? "new") as ComposeMode;
      if (!MODES.has(mode)) throw new HttpError(400, `Modo desconocido: ${mode}`);
      return ok(await composeStart(ctx, mode, p.get("id") ?? undefined, p.get("account") ?? undefined));
    }
    if (id === "draft" && method === "POST") return ok(await saveDraftFromPwa(ctx, outgoing(await readJson(req))));
    if (id === "discard" && method === "POST") {
      const body = OutgoingBody.pick({ account: true, replaces: true }).safeParse(await readJson(req, 10_000));
      if (!body.success) throw new HttpError(400, "Faltan la cuenta o el borrador");
      return ok(await discardDraft(ctx, body.data.account, body.data.replaces));
    }
    if (id === "send" && method === "POST") {
      const r = await sendFromPwa(ctx, outgoing(await readJson(req)), smtpTransport(ctx));
      return ok({ ok: r.ok, messageId: r.messageId });
    }
    return false;
  }
  if (resource === "tracking") {
    if (!ctx.tracking) {
      if (!id && method === "GET") return ok({ enabled: false });
      throw new HttpError(409, "El seguimiento no está configurado: falta MAIL_TRACKING_URL");
    }
    if (!id && method === "GET") return ok(trackingReport(ctx, ctx.tracking));
    if (!id && method === "PUT") {
      ctx.prefs.setTrackByDefault(boolField(await readJson(req, 10_000), "byDefault"));
      return ok({ ok: true });
    }
    if (id === "test" && !sub && method === "POST") return ok(ctx.tracking.startTest());
    if (id === "test" && sub && method === "GET") return ok({ seen: ctx.tracking.tested(sub) });
    return false;
  }
  if (resource === "scheduled") {
    const when = (body: unknown) => Date.parse(field(body, "at"));
    if (!id && method === "GET") return ok({ items: ctx.scheduled.list() });
    if (!id && method === "POST") {
      const body = await readJson(req);
      return ok(await ctx.scheduled.schedule(outgoing(body), when(body)));
    }
    if (id && !sub && method === "PUT") {
      ctx.scheduled.reschedule(id, when(await readJson(req, 10_000)));
      return ok({ ok: true });
    }
    if (id && !sub && method === "DELETE") {
      ctx.scheduled.remove(id);
      return ok({ ok: true });
    }
    if (id && sub === "send" && !arg && method === "POST") {
      await ctx.scheduled.sendNow(id);
      return ok({ ok: true });
    }
    if (id && sub === "draft" && !arg && method === "POST") return ok(await ctx.scheduled.toDraft(id));
    return false;
  }
  if (resource === "view-keys" && !id && method === "POST") {
    const body = z.object({ paths: z.array(z.string().max(2000)).max(200) }).safeParse(await readJson(req, 500_000));
    if (!body.success) throw new HttpError(400, "Faltan las rutas");
    return ok({ keys: Object.fromEntries(body.data.paths.flatMap((p) => { const key = viewKey(p); return key ? [[p, key]] : []; })) });
  }
  if (resource === "uploads" && !id && method === "POST") {
    const filename = url.searchParams.get("filename") ?? "";
    const { id: uploadId } = ctx.uploads.create(filename);
    const up = await ctx.uploads.receive(uploadId, req);
    return ok({ id: up.id, filename: up.filename, size: up.size });
  }
  if (resource === "uploads" && id && !sub && method === "GET") {
    const up = ctx.uploads.get(id);
    res.writeHead(200, { ...attachmentHeaders(up.filename, null, url.searchParams.get("download") === "1"), "Content-Length": String(up.size), "Cache-Control": "no-store" });
    await pipeline(createReadStream(up.path), res);
    return true;
  }
  if (resource === "folders" && !id && method === "POST") {
    const body = await readJson(req, 10_000);
    const parent = (body as { parent?: unknown } | undefined)?.parent;
    return ok(await newFolder(ctx, field(body, "account"), field(body, "name"), typeof parent === "string" && parent ? parent : undefined));
  }
  if (resource === "folders" && !id && method === "DELETE") {
    const body = await readJson(req, 10_000);
    return ok(await removeFolder(ctx, field(body, "account"), field(body, "path"), (body as { toInbox?: unknown }).toInbox === true));
  }
  if (resource === "older" && !id && method === "POST") {
    const body = OlderBody.safeParse(await readJson(req, 10_000));
    if (!body.success) throw new HttpError(400, "No se sabe de dónde traer correos");
    if (body.data.account) account(ctx, body.data.account);
    return ok(await loadOlder(ctx.store, ctx.secrets, ctx.settings.accounts, body.data));
  }
  if (resource === "contacts" && !id && method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 8), 1), 50);
    return ok({ contacts: contacts(ctx, url.searchParams.get("q") ?? "", limit) });
  }
  if (resource === "pgp") {
    const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
    if (!id && method === "GET") {
      const ownEntries = await Promise.all(ctx.settings.accounts.map(async (a) => [a.id, await pgp.ownKeyInfo(a.id)] as const));
      return ok({ accounts: Object.fromEntries(ownEntries), contacts: await pgp.listContactKeys() });
    }
    if (id === "own" && sub) {
      const acc = account(ctx, sub);
      if (arg === "generate" && method === "POST") {
        const body = (await readJson(req, 10_000)) as { passphrase?: unknown } | undefined;
        const pass = typeof body?.passphrase === "string" ? body.passphrase : undefined;
        const info = await pgp.generateOwnKey(acc, pass);
        console.log(`Clave PGP generada para «${acc.id}» (${info.fingerprint.slice(-16)})`);
        return ok(info);
      }
      if (arg === "import" && method === "POST") {
        const body = (await readJson(req, 500_000)) as { armored?: unknown; passphrase?: unknown } | undefined;
        const armored = field(body, "armored");
        const pass = typeof body?.passphrase === "string" ? body.passphrase : undefined;
        const info = await pgp.importOwnKey(acc.id, armored, pass);
        console.log(`Clave PGP importada para «${acc.id}» (${info.fingerprint.slice(-16)})`);
        return ok(info);
      }
      if (arg === "prefs" && method === "PUT") {
        const signByDefault = boolField(await readJson(req, 10_000), "signByDefault");
        ctx.prefs.setPgpSignByDefault(acc.id, signByDefault);
        return ok({ ok: true, signByDefault });
      }
      if (arg === "export" && method === "GET") {
        const includePrivate = url.searchParams.get("private") === "1";
        const exp = await pgp.exportOwnKey(acc.id, includePrivate);
        if (url.searchParams.get("download") === "1") {
          res.writeHead(200, {
            "Content-Type": "application/pgp-keys; charset=utf-8",
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(exp.filename)}`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(exp.armored);
          return true;
        }
        return ok(exp);
      }
      if (arg === "publish" && method === "POST") {
        const r = await pgp.publishToKeyserver(acc);
        console.log(`Clave PGP de «${acc.id}» publicada en keys.openpgp.org (${r.verificationRequested.length} pendientes de verificar)`);
        return ok(r);
      }
      if (arg === "wkd" && method === "GET") {
        const { info, binary } = await pgp.wkdExport(acc);
        if (url.searchParams.get("download") === "1") {
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename="${info.hash}"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(binary);
          return true;
        }
        return ok(info);
      }
      if (arg === "wkd-check" && method === "POST") {
        return ok(await pgp.checkWkd(acc));
      }
      if (!arg && method === "DELETE") {
        pgp.deleteOwnKey(acc.id);
        console.log(`Clave PGP eliminada para «${acc.id}»`);
        return ok({ ok: true });
      }
      return false;
    }
    if (id === "contacts") {
      if (sub === "import" && method === "POST") {
        const armored = field(await readJson(req, 500_000), "armored");
        return ok({ imported: await pgp.importContactKeys(armored, "manual") });
      }
      if (sub === "lookup" && method === "POST") {
        const email = field(await readJson(req, 10_000), "email");
        return ok({ found: await pgp.lookupRemoteKey(email, true) });
      }
      if (sub && !arg && method === "DELETE") {
        if (!pgp.deleteContactKey(sub)) throw new HttpError(404, "Esa clave pública no está en el llavero");
        return ok({ ok: true });
      }
      return false;
    }
    if (id === "check" && method === "POST") {
      const body = (await readJson(req, 50_000)) as { recipients?: unknown; lookup?: unknown } | undefined;
      const recipients = Array.isArray(body?.recipients) ? body.recipients.filter((x): x is string => typeof x === "string") : [];
      const lookup = body?.lookup !== false;
      const { check } = await pgp.resolveRecipientKeys(recipients, lookup);
      return ok(check);
    }
    return false;
  }
  if (resource === "twb") {
    const twb = new Twb(ctx.secrets);
    const withUrl = (status: TwbStatus) => ok({ ...status, browserUrl: browserUrl(ctx.prefs.twbBrowserUrl()) });
    if (!id && method === "GET") return withUrl(url.searchParams.get("check") === "0" ? twb.configured() : await twb.status());
    if (id === "browser-url" && method === "PUT") {
      const raw = ((await readJson(req, 10_000)) as { url?: unknown } | undefined)?.url;
      if (typeof raw !== "string") throw new HttpError(400, "Falta «url»");
      ctx.prefs.setTwbBrowserUrl(parseBrowserUrl(raw));
      return withUrl(twb.configured());
    }
    if (id === "token" && method === "PUT") return withUrl(await twb.setToken(field(await readJson(req, 10_000), "token")));
    if (id === "token" && method === "DELETE") {
      twb.clearToken();
      return withUrl(await twb.status());
    }
    if (id === "targets" && method === "GET") return ok(await twb.targets());
    if (id === "actions" && !sub) {
      if (method === "PUT") ctx.prefs.setTwbActions(parseActions(((await readJson(req, 200_000)) as { actions?: unknown } | undefined)?.actions));
      else if (method !== "GET") return false;
      return ok({ actions: ctx.prefs.twbActions() });
    }
    if (id === "actions" && sub && arg === "run" && method === "POST") {
      const action = ctx.prefs.twbActions().find((a) => a.id === sub);
      if (!action) throw new HttpError(404, "Ese botón ya no existe: vuelve a cargar");
      const body = await readJson(req, 100_000);
      const messageId = field(body, "id");
      const rawContext = (body as { context?: unknown } | undefined)?.context;
      if (rawContext !== undefined && typeof rawContext !== "string") throw new HttpError(400, "El contexto tiene que ser texto");
      const { msg } = stored(ctx, messageId);
      return ok(await twb.addTask(mailOrigin(messageId, msg, account(ctx, msg.account).address), actionTask(action, rawContext)));
    }
    if (id === "branches" && method === "GET") {
      const q = url.searchParams;
      const host = q.get("host");
      const folder = q.get("folder");
      if (!host || !folder) throw new HttpError(400, "Faltan la máquina o la carpeta");
      return ok(await twb.branches(host, folder, q.get("sub") || undefined));
    }
    if (id === "tasks" && method === "POST") {
      const body = TaskBody.safeParse(await readJson(req, 100_000));
      if (!body.success) throw new HttpError(400, "Faltan el correo, la máquina, la carpeta o el prompt");
      const { msg } = stored(ctx, body.data.id);
      return ok(await twb.addTask(mailOrigin(body.data.id, msg, account(ctx, msg.account).address), body.data.request));
    }
    return false;
  }
  if (resource !== "messages") return false;

  if (!id && method === "GET") {
    const p = url.searchParams;
    const flag = (k: string) => p.get(k) === "1";
    const view = p.get("view") ?? undefined;
    if (view && !VIEW_NAMES.has(view)) throw new HttpError(400, `Vista desconocida: ${view}`);
    const sort = p.get("sort") ?? "date";
    if (!SORTS.has(sort)) throw new HttpError(400, `Orden desconocido: ${sort}`);
    const asc = p.get("asc");
    const where: OlderQuery = { view: view as View | undefined, account: p.get("account") ?? undefined, folder: p.get("folder") ?? undefined, label: p.get("label") ?? undefined };
    return ok({
      // En el servidor puede haber correos de aquí más antiguos (buscando, no se ofrecen).
      older: !p.get("q") && (!!view || !!where.folder || !!where.label) && hasOlder(ctx.store, olderTargets(ctx.store, ctx.settings.accounts, where)),
      messages: ctx.store.list({
        view: view as View | undefined,
        account: p.get("account") ?? undefined,
        folder: p.get("folder") ?? undefined,
        label: p.get("label") ?? undefined,
        q: p.get("q") ?? undefined,
        unread: flag("unread"),
        flagged: flag("flagged"),
        attachments: flag("attachments"),
        toMe: flag("tome"),
        mentions: flag("mentions"),
        me: Object.fromEntries(ctx.settings.accounts.map((a) => [a.id, a.address])),
        threads: p.get("threads") !== "0",
        sort: sort as Sort,
        ascending: asc === null ? undefined : asc === "1",
        offset: Number(p.get("offset") ?? 0),
        limit: Number(p.get("limit") ?? 50),
      }),
    });
  }
  if (!id) return false;
  if (!sub && method === "GET") {
    const { msg } = stored(ctx, id);
    // Quien abre un correo suele responderlo, marcarlo o moverlo: la conexión con su servidor, ya abierta.
    warmSession(account(ctx, msg.account), ctx.secrets);
    return ok(detail(ctx, msg));
  }
  if (!sub && method === "DELETE") return ok(await deleteDraft(ctx, id));
  if (sub === "send" && !arg && method === "POST") {
    const r = await sendDraftFromPwa(ctx, id, smtpTransport(ctx));
    return ok({ ok: r.ok, messageId: r.messageId });
  }
  if (sub === "trash" && method === "POST") {
    const body = await readJson(req);
    const { msg } = stored(ctx, id);
    return ok(await trash(ctx, account(ctx, msg.account), [msg], (body as { thread?: unknown }).thread === true));
  }
  if (sub === "archive" && method === "POST") {
    const body = await readJson(req);
    const { msg } = stored(ctx, id);
    return ok(await archive(ctx, account(ctx, msg.account), [msg], (body as { thread?: unknown }).thread === true));
  }
  if (sub === "move" && method === "POST") {
    const body = (await readJson(req, 10_000)) as { thread?: unknown; label?: unknown } | undefined;
    const { msg } = stored(ctx, id);
    return ok(await moveToFolder(ctx, account(ctx, msg.account), [msg], field(body, "to"), body?.thread === true, typeof body?.label === "string" ? body.label : undefined));
  }
  if (sub === "junk" && method === "POST") {
    const body = (await readJson(req)) as { thread?: unknown; remember?: unknown };
    return ok(await markJunk(ctx, id, body.thread === true, body.remember !== false));
  }
  if (sub === "not-junk" && method === "POST") {
    const body = (await readJson(req)) as { thread?: unknown; remember?: unknown };
    return ok(await markNotJunk(ctx, id, body.thread === true, body.remember !== false));
  }
  if (sub === "seen" && method === "POST") {
    const body = await readJson(req);
    const seen = boolField(body, "seen");
    const { msg } = stored(ctx, id);
    const all = (body as { thread?: unknown }).thread === true ? ctx.store.conversation(msg) : [msg];
    const targets = all.filter((m) => m.seen !== seen);
    return ok(targets.length ? await setFlags(ctx, targets, "\\Seen", seen) : { ok: true, changed: 0 });
  }
  if (sub === "flagged" && method === "POST") {
    const flagged = boolField(await readJson(req), "flagged");
    return ok(await setFlags(ctx, [stored(ctx, id).msg], "\\Flagged", flagged));
  }
  if (sub === "pinned" && method === "POST") {
    const pinned = boolField(await readJson(req), "pinned");
    const { msg } = stored(ctx, id);
    const ids = [msg.messageId, ...ctx.store.conversation(msg).map((m) => m.messageId)].filter((x): x is string => !!x);
    if (!ids.length) throw new HttpError(400, "Ese correo no tiene Message-ID: no se puede fijar");
    ctx.prefs.setPinned(msg.account, [...new Set(ids)], pinned);
    ctx.store.setPins(ctx.prefs.pins());
    return ok({ ok: true, pinned });
  }
  if (sub === "snoozed" && method === "POST") {
    const body = await readJson(req, 10_000);
    const { msg } = stored(ctx, id);
    if ((body as { at?: unknown } | undefined)?.at === null) ctx.snoozer.cancel(msg);
    else ctx.snoozer.snooze(msg, Date.parse(field(body, "at")));
    return ok({ ok: true, snoozedUntil: ctx.store.snoozedUntil(msg) });
  }
  if (sub === "parts" && arg && method === "GET") {
    await streamPart(ctx, id, arg, url.searchParams.get("download") === "1", res);
    return true;
  }
  if (sub === "eml" && !arg && method === "GET") {
    const { ref, msg } = stored(ctx, id);
    const raw = await fetchRawMessage(ctx, ref);
    const filename = emlFilename(msg.subject);
    res.writeHead(200, {
      "Content-Type": "message/rfc822",
      "Content-Length": String(raw.length),
      "Content-Disposition": `attachment; filename="${asciiFilename(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    res.end(raw);
    return true;
  }
  if (sub === "pgp" && !arg && method === "POST") {
    const body = (await readJson(req, 10_000).catch(() => ({}))) as { lookup?: unknown } | undefined;
    const { ref, msg } = stored(ctx, id);
    const raw = await fetchRawMessage(ctx, ref);
    const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
    const { result } = await pgp.inspectRawMessage(raw, { senderEmail: msg.from?.address, lookup: body?.lookup === true });
    return ok(result);
  }
  if (sub === "pgp" && arg === "attachments" && extra !== undefined && method === "GET") {
    const index = Number(extra);
    if (!Number.isInteger(index) || index < 0) throw new HttpError(400, "Índice de adjunto no válido");
    const { ref, msg } = stored(ctx, id);
    const raw = await fetchRawMessage(ctx, ref);
    const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
    const { attachments } = await pgp.inspectRawMessage(raw, { senderEmail: msg.from?.address });
    const att = attachments[index];
    if (!att) throw new HttpError(404, "Ese adjunto descifrado no existe");
    res.writeHead(200, {
      "Content-Type": att.contentType || "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(att.filename)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    });
    res.end(att.content);
    return true;
  }
  return false;
}
