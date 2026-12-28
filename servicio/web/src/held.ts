// Cambios que ya se ven en la lista pero que el servidor aún no ha terminado de hacer: conversaciones quitadas (al
// eliminar, archivar, mover…) y marcas cambiadas (leída, marcada, fijada). Si mientras tanto se recarga la lista, la
// respuesta trae lo de antes: hay que volver a aplicarlos encima, o se deshacen a la vista unos segundos.
import type { ConversationSummary } from "./api";

export type ConversationChange = Partial<Pick<ConversationSummary, "unread" | "unreadCount" | "flagged" | "pinned">>;

interface Entry {
  ids: Set<string>;
  /** Lo que cambia, sobre el correo `id`; sin él, la conversación se ha quitado. */
  change?: { id: string; values: ConversationChange };
  /** Cuándo ha terminado el servidor; hasta entonces, null. */
  doneAt: number | null;
}

export interface Hold {
  /** El servidor ha terminado: se aplica solo a las respuestas pedidas antes de ahora. */
  done: () => void;
  /** Ha fallado o se ha deshecho: deja de aplicarse ya. Devuelve lo que seguía en pie (no lo que cambió otro después). */
  cancel: () => ConversationChange;
}

export function matchesConversation(c: ConversationSummary, id: string | undefined): boolean {
  return !!id && (c.id === id || !!c.messages?.some((m) => m.id === id));
}

/** La conversación con el cambio hecho, también en los correos del hilo. */
export function withChange(c: ConversationSummary, id: string, change: ConversationChange): ConversationSummary {
  const messages = c.messages?.map((child) => {
    const next = { ...child };
    if (change.unread === false) next.unread = false;
    else if (change.unread === true && child.id === id) next.unread = true;
    if (change.flagged !== undefined && child.id === id) next.flagged = change.flagged;
    return next;
  });
  return { ...c, ...change, ...(messages ? { messages } : {}) };
}

/** Ordena como el servidor (store.ts): las fijadas arriba y, dentro, por fecha, remitente o asunto. */
export function sortConversations(items: ConversationSummary[], sort: "date" | "from" | "subject", descending: boolean): ConversationSummary[] {
  const date = (c: ConversationSummary) => Date.parse(c.returnedAt ?? c.date);
  // SQLite solo pasa a minúsculas las letras sin acento.
  const text = (c: ConversationSummary) => (sort === "from" ? c.from?.name || c.from?.address || "" : c.subject).replace(/[A-Z]/g, (l) => l.toLowerCase());
  const dir = descending ? -1 : 1;
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (sort === "date") return dir * (date(a) - date(b));
    const [x, y] = [text(a), text(b)];
    return x === y ? Date.parse(b.date) - Date.parse(a.date) : x < y ? -dir : dir;
  });
}

export class PendingChanges {
  private entries = new Set<Entry>();
  private clock = 0;

  /** Una conversación que se quita de la lista. */
  hold(ids: string[]): Hold {
    return this.add({ ids: new Set(ids), doneAt: null });
  }

  /** Unas marcas que cambian. Mandan sobre lo que otro cambio anterior dijera de ellas. */
  change(ids: string[], id: string, values: ConversationChange): Hold {
    for (const e of this.entries) {
      if (!e.change || !ids.some((x) => e.ids.has(x))) continue;
      const left = Object.entries(e.change.values).filter(([k]) => !(k in values));
      if (left.length) e.change.values = Object.fromEntries(left);
      else this.entries.delete(e);
    }
    return this.add({ ids: new Set(ids), change: { id, values }, doneAt: null });
  }

  private add(entry: Entry): Hold {
    this.entries.add(entry);
    return {
      done: () => {
        entry.doneAt = ++this.clock;
      },
      cancel: () => (this.entries.delete(entry) ? (entry.change?.values ?? {}) : {}),
    };
  }

  /** Se llama al pedir la lista; lo que devuelve se pasa a `apply` con la respuesta. */
  request(): number {
    return ++this.clock;
  }

  /** Aplica los cambios a una respuesta, y olvida los que ya habían terminado cuando se pidió. */
  apply(items: ConversationSummary[], requestedAt: number): ConversationSummary[] {
    for (const e of this.entries) if (e.doneAt !== null && e.doneAt < requestedAt) this.entries.delete(e);
    if (!this.entries.size) return items;
    const out: ConversationSummary[] = [];
    for (const item of items) {
      let c = item;
      let removed = false;
      for (const e of this.entries) {
        if (![...e.ids].some((id) => matchesConversation(item, id))) continue;
        if (e.change) c = withChange(c, e.change.id, e.change.values);
        else removed = true;
      }
      if (!removed) out.push(c);
    }
    return out;
  }

  /** Hay alguna que se está fijando o soltando: el orden de las respuestas puede ser el de antes. */
  get moving(): boolean {
    return [...this.entries].some((e) => e.change?.values.pinned !== undefined);
  }
}
