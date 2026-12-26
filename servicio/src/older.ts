// Correos más antiguos que la ventana de la copia local: se bajan cuando se piden, por tandas y solo para lo que se está
// viendo (una bandeja, una carpeta o una etiqueta). Se apunta desde qué día se ha pedido cada cosa («alcance»), y la
// sincronización lo respeta: ni los borra por antiguos ni deja un hueco cuando los de la ventana van cumpliendo días.

import type { ImapFlow, SearchObject } from "imapflow";
import type { Account } from "./config.js";
import { withConnection } from "./imap.js";
import type { SecretStore } from "./secrets.js";
import { VIEWS, type Store, type View } from "./store.js";
import { downloadMessages, uidRange, windowStart } from "./sync.js";
import { HttpError } from "./web.js";

const PAGE = 50;
const BATCH = 10;
const DAY = 86_400_000;

/** Qué parte de una carpeta: entera (""), lo marcado («\\Flagged») o, en el \All de Gmail, una etiqueta. */
export interface OlderTarget {
  account: string;
  folder: string;
  scope: string;
}

export interface OlderQuery {
  account?: string;
  view?: View;
  folder?: string;
  label?: string;
}

const GMAIL_VIEWS: Record<string, string> = { "\\Inbox": "in:inbox", "\\Sent": "in:sent", "\\Draft": "in:drafts" };

/** La búsqueda de IMAP de ese alcance, sin fechas. */
export function scopeCriteria(scope: string): SearchObject {
  if (!scope) return {};
  if (scope === "\\Flagged") return { flagged: true };
  if (GMAIL_VIEWS[scope]) return { gmraw: GMAIL_VIEWS[scope] };
  // Gmail busca las etiquetas por su nombre o por su forma con guiones (la que usa su web): vale cualquiera de las dos.
  return { gmraw: `{label:"${scope.replace(/"/g, " ")}" label:${scope.toLowerCase().replace(/[\s/&()"{}|]/g, "-")}}` };
}

/** Con `since` a 0, todo lo que haya. */
export function scopeSearch(scope: string, since: number): SearchObject {
  const criteria = scopeCriteria(scope);
  if (since) return { ...criteria, since: new Date(since) };
  return Object.keys(criteria).length ? criteria : { all: true };
}

/** Las carpetas de la copia, y qué parte de ellas, que enseña esa bandeja, carpeta o etiqueta. */
export function olderTargets(store: Store, accounts: Account[], q: OlderQuery): OlderTarget[] {
  const out: OlderTarget[] = [];
  // Lo pospuesto está siempre en la copia.
  if (q.view === "snoozed") return out;
  for (const a of accounts) {
    if (q.account && a.id !== q.account) continue;
    const folders = store.folders(a.id);
    const all = a.gmail ? folders.find((f) => f.specialUse === "\\All") : undefined;
    const add = (folder: string | undefined, scope = "") => folder !== undefined && out.push({ account: a.id, folder, scope });
    if (q.label) add(all?.path, q.label);
    else if (q.folder) add(folders.find((f) => f.path === q.folder)?.path);
    else if (q.view === "flagged") for (const f of folders) add(f.path, "\\Flagged");
    else {
      const { special, label } = VIEWS[q.view ?? "inbox"];
      if (all && label) add(all.path, label);
      else for (const f of folders) if (f.specialUse === special) add(f.path);
    }
  }
  // De las carpetas de borradores ya se bajan todos.
  return out.filter((t) => store.folder(t.account, t.folder)?.specialUse !== "\\Drafts");
}

/** Queda algo por pedir (o aún no se sabe). */
export function hasOlder(store: Store, targets: OlderTarget[]): boolean {
  return targets.some((t) => store.olderSince(t.account, t.folder, t.scope) !== 0);
}

const midnight = (ms: number) => Math.floor(ms / DAY) * DAY;

/** Baja la siguiente tanda de un alcance: unos `PAGE` correos, por días enteros. Devuelve cuántos han entrado. */
async function loadTarget(client: ImapFlow, store: Store, account: Account, t: OlderTarget): Promise<number> {
  const since = store.olderSince(t.account, t.folder, t.scope);
  if (since === 0) return 0;
  const lock = await client.getMailboxLock(t.folder, { readOnly: true });
  try {
    const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
    if (store.folder(t.account, t.folder)?.uidValidity !== uidValidity) throw new HttpError(409, "Esa carpeta aún se está sincronizando: prueba en un momento");
    const criteria = scopeCriteria(t.scope);
    const search = async (extra: SearchObject) => (await client.search({ ...criteria, ...extra }, { uid: true })) || [];
    const floor = midnight(since ?? windowStart());
    const before = new Date(floor);
    const all = await search({ before });
    let uids = all;
    let from = 0;
    if (all.length > PAGE) {
      // Los más recientes de los antiguos: se ensancha el plazo hasta juntar una tanda y se recorta por el día en que se llena.
      for (let days = 7; ; days *= 3) {
        from = Math.max(floor - days * DAY, 0);
        uids = from ? await search({ since: new Date(from), before }) : all;
        if (!from || uids.length >= PAGE) break;
      }
      if (uids.length > PAGE) {
        const dates: number[] = [];
        for await (const m of client.fetch(uidRange(uids), { uid: true, internalDate: true }, { uid: true })) dates.push(new Date(m.internalDate ?? 0).getTime());
        dates.sort((a, b) => b - a);
        // Al menos un día, para no quedarse en el mismo sitio.
        from = Math.max(Math.min(midnight(dates[PAGE - 1] ?? 0), floor - DAY), DAY);
        uids = await search({ since: new Date(from), before });
      }
      if (uids.length === all.length) from = 0;
    }
    // Antes de bajar nada: si se corta a medias, la siguiente vuelta de la sincronización trae lo que falte.
    store.setOlder(t.account, t.folder, t.scope, from);
    const known = new Set(store.uids(t.account, t.folder));
    const fresh = uids.filter((u) => !known.has(u)).sort((a, b) => b - a);
    for (let i = 0; i < fresh.length; i += BATCH) {
      const messages = await downloadMessages(client, account, t.folder, uidValidity, fresh.slice(i, i + BATCH));
      store.insertMissing(messages);
    }
    return fresh.length;
  } finally {
    lock.release();
  }
}

/** Baja la siguiente tanda de cada cuenta a la vez. Si falla alguna, las demás siguen y se dice cuál. */
export async function loadOlder(store: Store, secrets: SecretStore, accounts: Account[], q: OlderQuery): Promise<{ loaded: number; more: boolean; failed: { account: string; error: string }[] }> {
  const targets = olderTargets(store, accounts, q);
  const failed: { account: string; error: string }[] = [];
  let loaded = 0;
  await Promise.all(
    accounts.map(async (a) => {
      const mine = targets.filter((t) => t.account === a.id && store.olderSince(t.account, t.folder, t.scope) !== 0);
      if (!mine.length) return;
      try {
        // Con su propia conexión, para no hacer esperar a quien abra un correo mientras tanto.
        await withConnection(a, secrets, async (client) => {
          for (const t of mine) {
            // Una tanda en la que ya estaban todos (se pidieron desde otra etiqueta) no cuenta: se sigue con la siguiente.
            let n = 0;
            while (!n && store.olderSince(t.account, t.folder, t.scope) !== 0) n = await loadTarget(client, store, a, t);
            loaded += n;
          }
        });
      } catch (err) {
        console.error(`No se han podido traer correos antiguos de «${a.id}»: ${(err as Error).message}`);
        failed.push({ account: a.id, error: (err as Error).message });
      }
    }),
  );
  return { loaded, more: hasOlder(store, targets), failed };
}
