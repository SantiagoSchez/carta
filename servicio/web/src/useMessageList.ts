import { useCallback, useEffect, useRef, useState } from "react";
import { api, messagesQuery, type ConversationSummary } from "./api";
import { HeldConversations, type Hold } from "./held";
import type { Route } from "./route";

const PAGE = 60;
const MAX = 200; // lo más que da el servidor de una vez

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

interface Page {
  messages: ConversationSummary[];
  older?: boolean;
}

export interface OlderResult {
  loaded: number;
  more: boolean;
  failed: { account: string; error: string }[];
}

/** Lista de conversaciones de la ruta. Se recarga al cambiar la ruta o los filtros, y al terminar una vuelta de
 *  sincronización (version). */
export function useMessageList(route: Route, version: number, filters: Filters) {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  /** Puede haber correos más antiguos en el servidor de correo, fuera de la copia. */
  const [older, setOlder] = useState(false);
  const extra = useRef(0);
  const [held] = useState(() => new HeldConversations());
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const params = query(route, filters);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Al recargar se pide lo mismo que ya se veía, para no perder la página al terminar una sincronización.
    const size = Math.max(PAGE, Math.ceil(items.length / PAGE) * PAGE + extra.current);
    extra.current = 0;
    const pages = Array.from({ length: Math.ceil(size / MAX) }, (_, i) => ({ offset: i * MAX, limit: Math.min(MAX, size - i * MAX) }));
    const requestedAt = held.request();
    Promise.all(pages.map((page) => api<Page>(messagesQuery({ ...params, ...page }))))
      .then((rs) => {
        if (cancelled) return;
        const seen = new Set<string>();
        setItems(held.filter(rs.flatMap((r) => r.messages), requestedAt).filter((m) => !seen.has(m.id) && seen.add(m.id)));
        setHasMore(rs.at(-1)!.messages.length === pages.at(-1)!.limit);
        setOlder(!!rs[0]!.older);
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
    const requestedAt = held.request();
    const r = await api<Page>(messagesQuery({ ...JSON.parse(key), limit: PAGE, offset: items.length }));
    const fresh = held.filter(r.messages, requestedAt);
    setItems((prev) => [...prev, ...fresh.filter((m) => !prev.some((p) => p.id === m.id))]);
    setHasMore(r.messages.length === PAGE);
  }, [items.length, key, held]);

  /** Trae del servidor de correo la siguiente tanda de antiguos de esta bandeja, carpeta o etiqueta. */
  const { view, account, folder, label } = route;
  const loadOlder = useCallback(async () => {
    const r = await api<OlderResult>("/api/older", { method: "POST", body: { view, account, folder, label } });
    extra.current = PAGE;
    setReloads((n) => n + 1);
    return r;
  }, [view, account, folder, label]);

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
  /** La quita ya, y no deja que una recarga la devuelva mientras el servidor termina (ver held.ts). */
  const hold = useCallback(
    (id: string): Hold => {
      const item = items.find((m) => matchesConversation(m, id));
      remove(id);
      return held.hold([id, ...(item ? [item.id, ...(item.messages ?? []).map((m) => m.id)] : [])]);
    },
    [items, remove, held],
  );
  /** Vuelve a poner en su sitio una conversación quitada (al deshacer), hasta que la recarga traiga la buena. */
  const restore = useCallback(
    (item: ConversationSummary, index: number) =>
      setItems((prev) => (prev.some((m) => m.id === item.id) ? prev : [...prev.slice(0, index), item, ...prev.slice(index)])),
    [],
  );
  const reload = useCallback(() => setReloads((n) => n + 1), []);

  return { items, loading, hasMore, older, error, loadMore, loadOlder, patch, remove, hold, restore, reload };
}
