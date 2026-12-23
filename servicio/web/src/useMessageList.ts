import { useCallback, useEffect, useState } from "react";
import { api, messagesQuery, type ConversationSummary } from "./api";
import type { Route } from "./route";

const PAGE = 60;

export interface Filters {
  unread: boolean;
  flagged: boolean;
  attachments: boolean;
  toMe: boolean;
  mentions: boolean;
  sort: "date" | "from" | "subject";
  /** Más antiguo arriba (en fecha) o Z-A (en remitente y asunto) se piden con este valor invertido. */
  ascending: boolean;
}

export const NO_FILTERS: Filters = { unread: false, flagged: false, attachments: false, toMe: false, mentions: false, sort: "date", ascending: false };

export function matchesConversation(c: ConversationSummary, id: string | undefined): boolean {
  return !!id && (c.id === id || !!c.messages?.some((m) => m.id === id));
}

export function activeFilters(f: Filters): number {
  return [f.unread, f.flagged, f.attachments, f.toMe, f.mentions].filter(Boolean).length;
}

function query(route: Route, f: Filters) {
  const scope = route.q && route.scope !== "carpeta" ? { q: route.q } : { q: route.q, view: route.view, account: route.account, folder: route.folder, label: route.label };
  return {
    ...scope,
    unread: f.unread,
    flagged: f.flagged,
    attachments: f.attachments,
    tome: f.toMe,
    mentions: f.mentions,
    threads: route.view === "drafts" && !route.q ? "0" : undefined,
    sort: f.sort === "date" ? undefined : f.sort,
    asc: f.sort === "date" ? (f.ascending ? "1" : undefined) : f.ascending ? "0" : undefined,
  };
}

/** Lista de conversaciones de la ruta. Se recarga al cambiar la ruta o los filtros, y al terminar una vuelta de
 *  sincronización (version). */
export function useMessageList(route: Route, version: number, filters: Filters) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const params = query(route, filters);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Al recargar se pide lo mismo que ya se veía, para no perder la página al terminar una sincronización.
    const size = Math.max(PAGE, Math.ceil(items.length / PAGE) * PAGE);
    api<{ messages: ConversationSummary[] }>(messagesQuery({ ...params, limit: Math.min(size, 200) }))
      .then((r) => {
        if (cancelled) return;
        setItems(r.messages);
        setHasMore(r.messages.length === Math.min(size, 200));
        setError(null);
      })
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version, reloads]);

  // Al cambiar de buzón, se empieza por arriba.
  useEffect(() => setItems([]), [key]);

  const loadMore = useCallback(async () => {
    const r = await api<{ messages: ConversationSummary[] }>(messagesQuery({ ...JSON.parse(key), limit: PAGE, offset: items.length }));
    setItems((prev) => [...prev, ...r.messages.filter((m) => !prev.some((p) => p.id === m.id))]);
    setHasMore(r.messages.length === PAGE);
  }, [items.length, key]);

  const patch = useCallback((id: string, change: Partial<ConversationSummary>) => {
    setItems((prev) =>
      prev.map((m) => {
        if (!matchesConversation(m, id)) return m;
        let messages = m.messages;
        if (messages) {
          messages = messages.map((child) => {
            const next = { ...child };
            if (change.unread === false) next.unread = false;
            else if (change.unread === true && child.id === id) next.unread = true;
            if (change.flagged !== undefined && child.id === id) next.flagged = change.flagged;
            return next;
          });
        }
        return { ...m, ...change, ...(messages ? { messages } : {}) };
      }),
    );
  }, []);

  const remove = useCallback((id: string) => setItems((prev) => prev.filter((m) => !matchesConversation(m, id))), []);
  /** Vuelve a poner en su sitio una conversación quitada (al deshacer), hasta que la recarga traiga la buena. */
  const restore = useCallback(
    (item: ConversationSummary, index: number) =>
      setItems((prev) => (prev.some((m) => m.id === item.id) ? prev : [...prev.slice(0, index), item, ...prev.slice(index)])),
    [],
  );
  const reload = useCallback(() => setReloads((n) => n + 1), []);

  return { items, loading, hasMore, error, loadMore, patch, remove, restore, reload };
}
