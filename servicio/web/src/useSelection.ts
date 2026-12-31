// Varias conversaciones elegidas en la lista, para hacer algo con todas a la vez. Se deja de elegir al cambiar de bandeja, de
// búsqueda o de filtros, con Escape y con «atrás».
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ConversationSummary } from "./api";
import { openModal } from "./modals";

const idsOf = (c: ConversationSummary) => [c.id, ...(c.messages ?? []).map((m) => m.id)];

/** Si llega otro correo a una conversación elegida, su identificador cambia: vale el de cualquiera de los suyos. */
export const isPicked = (ids: ReadonlySet<string>, c: ConversationSummary) => idsOf(c).some((id) => ids.has(id));

export function toggled(ids: ReadonlySet<string>, c: ConversationSummary): Set<string> {
  const next = new Set(ids);
  if (isPicked(ids, c)) for (const id of idsOf(c)) next.delete(id);
  else next.add(c.id);
  return next;
}

/** De una conversación a otra, las dos incluidas y en el orden de la lista. Si la primera ya no está, solo la segunda. */
export function rangeOf(list: ConversationSummary[], from: string | null, to: ConversationSummary): ConversationSummary[] {
  const a = list.findIndex((c) => !!from && idsOf(c).includes(from));
  const b = list.findIndex((c) => c.id === to.id);
  return a < 0 || b < 0 ? [to] : list.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** La que se abre cuando se quitan varias, entre ellas la abierta: la siguiente que queda o, si no hay, la anterior. */
export function nextAfter(list: ConversationSummary[], open: number, gone: ReadonlySet<string>): ConversationSummary | undefined {
  return list.slice(open + 1).find((c) => !gone.has(c.id)) ?? list.slice(0, open).findLast((c) => !gone.has(c.id));
}

export interface Selection {
  /** Las elegidas que siguen en la lista, en su orden. */
  items: ConversationSummary[];
  active: boolean;
  has: (c: ConversationSummary) => boolean;
  toggle: (c: ConversationSummary) => void;
  add: (list: ConversationSummary[]) => void;
  clear: () => void;
}

/** `scope` identifica lo que enseña la lista: al cambiar, no queda nada elegido. */
export function useSelection(list: ConversationSummary[], scope: string): Selection {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const clear = useCallback(() => setIds((prev) => (prev.size ? new Set() : prev)), []);
  useEffect(() => clear, [scope, clear]);
  const items = useMemo(() => (ids.size ? list.filter((c) => isPicked(ids, c)) : []), [ids, list]);
  const active = items.length > 0;
  useEffect(() => (active ? openModal(clear) : undefined), [active, clear]);
  return {
    items,
    active,
    has: (c) => isPicked(ids, c),
    toggle: (c) => setIds((prev) => toggled(prev, c)),
    add: (more) => setIds((prev) => new Set([...prev, ...more.map((c) => c.id)])),
    clear,
  };
}
