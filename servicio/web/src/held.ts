// Conversaciones que ya se han quitado de la lista (al eliminar, archivar, mover…) pero que el servidor de correo aún no
// ha terminado de cambiar de sitio. Si mientras tanto se recarga la lista, siguen viniendo: hay que apartarlas, o
// vuelven a salir unos segundos.
import type { ConversationSummary } from "./api";

interface Entry {
  ids: Set<string>;
  /** Cuándo ha terminado el servidor; hasta entonces, null. */
  doneAt: number | null;
}

export interface Hold {
  /** El servidor ha terminado: se aparta solo de las respuestas pedidas antes de ahora. */
  done: () => void;
  /** Ha fallado o se ha deshecho: puede volver a salir ya. */
  cancel: () => void;
}

export class HeldConversations {
  private entries = new Set<Entry>();
  private clock = 0;

  hold(ids: string[]): Hold {
    const entry: Entry = { ids: new Set(ids), doneAt: null };
    this.entries.add(entry);
    return {
      done: () => {
        entry.doneAt = ++this.clock;
      },
      cancel: () => {
        this.entries.delete(entry);
      },
    };
  }

  /** Se llama al pedir la lista; lo que devuelve se pasa a `filter` con la respuesta. */
  request(): number {
    return ++this.clock;
  }

  /** Quita de una respuesta lo apartado, y olvida lo que ya había terminado cuando se pidió. */
  filter(items: ConversationSummary[], requestedAt: number): ConversationSummary[] {
    for (const e of this.entries) if (e.doneAt !== null && e.doneAt < requestedAt) this.entries.delete(e);
    if (!this.entries.size) return items;
    const held = (id: string) => [...this.entries].some((e) => e.ids.has(id));
    return items.filter((c) => !held(c.id) && !c.messages?.some((m) => held(m.id)));
  }
}
