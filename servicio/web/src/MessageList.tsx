import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Address, type ConversationSummary, type MailboxAccount, type ThreadMessageSummary } from "./api";
import { accountColor, avatarColor, dateGroup, initials, longDate, shortDate, who } from "./format";
import type { ConversationChange, Hold } from "./held";
import { Icon, type IconName } from "./Icon";
import { COLLAPSE_MS, collapse, LEAVE_MS, reducedMotion, RETURN_MS, useListMotion } from "./motion";
import { accountLabel, folderName, inInbox } from "./names";
import { href, type Route } from "./route";
import { activeFilters, matchesConversation, NO_FILTERS, type Filters } from "./useMessageList";
import { when } from "./schedule";
import type { BatchAction } from "./Shell";
import { swipeLook, useSwipe, type SwipeAction } from "./swipe";
import { rangeOf, type Selection } from "./useSelection";

interface Props {
  route: Route;
  go: (r: Route, replace?: boolean) => void;
  title: string;
  accounts: MailboxAccount[];
  items: ConversationSummary[];
  loading: boolean;
  hasMore: boolean;
  error: string | null;
  loadMore: () => Promise<void>;
  /** Puede haber más antiguos en el servidor, y cómo traerlos. */
  older: boolean;
  onLoadOlder: () => Promise<void>;
  change: (id: string, values: ConversationChange) => Hold;
  reload: () => void;
  beforeMove: React.RefObject<((lead?: string) => void) | null>;
  filters: Filters;
  setFilters: (f: Filters) => void;
  onMenu: () => void;
  /** Lleva la conversación a la papelera o al archivo (y la quita de la lista). */
  onRemove: (id: string, kind: "trash" | "archive") => Promise<void>;
  /** Abre «Mover a…» para la conversación. */
  onMove: (c: ConversationSummary) => void;
  /** Abre «Posponer» para la conversación. */
  onSnooze: (c: ConversationSummary) => void;
  /** Acciones que aquí no tienen sentido: eliminar en la papelera, archivar en el archivo. */
  unavailable: SwipeAction[];
  /** Las conversaciones elegidas para hacer algo con todas. */
  selection: Selection;
  onBatch: (action: BatchAction) => void;
  /** Sin él, las elegidas no se pueden mover juntas. */
  onMoveMany?: () => void;
  onCompose: () => void;
  /** Mensaje actualmente visible en el lector (se actualiza al hacer scroll dentro del hilo). */
  activeMessage?: string;
  /** Se llama al pulsar el hilo (explicit=false, enfoca el más reciente) o un hijo concreto (explicit=true). */
  onSelectMessage?: (id: string, explicit: boolean) => void;
}

const FILTERS: { key: keyof Filters; label: string; icon: IconName }[] = [
  { key: "unread", label: "No leídos", icon: "mailUnread" },
  { key: "flagged", label: "Marcados", icon: "flag" },
  { key: "toMe", label: "Para mí", icon: "user" },
  { key: "attachments", label: "Tiene archivos", icon: "clip" },
  { key: "mentions", label: "Me menciona", icon: "at" },
];

const SORTS: { key: Filters["sort"]; label: string }[] = [
  { key: "date", label: "Fecha" },
  { key: "from", label: "De" },
  { key: "subject", label: "Asunto" },
];

function FilterMenu({ filters, setFilters, onClose }: { filters: Filters; setFilters: (f: Filters) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest(".filter-button")) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const date = filters.sort === "date";

  return (
    <div className="menu" role="menu" ref={ref} aria-label="Filtrar y ordenar">
      <p className="menu-heading">Filtrar por</p>
      {FILTERS.map((f) => (
        <button key={f.key} role="menuitemcheckbox" aria-checked={!!filters[f.key]} className="menu-item" onClick={() => setFilters({ ...filters, [f.key]: !filters[f.key] })}>
          <span className="menu-check">{filters[f.key] && <Icon name="check" size={16} />}</span>
          <Icon name={f.icon} size={18} />
          <span>{f.label}</span>
        </button>
      ))}
      <hr />
      <p className="menu-heading">Ordenar por</p>
      {SORTS.map((s) => (
        <button key={s.key} role="menuitemradio" aria-checked={filters.sort === s.key} className="menu-item" onClick={() => setFilters({ ...filters, sort: s.key, ascending: false })}>
          <span className="menu-check">{filters.sort === s.key && <Icon name="check" size={16} />}</span>
          <span>{s.label}</span>
        </button>
      ))}
      <hr />
      {[false, true].map((asc) => (
        <button key={String(asc)} role="menuitemradio" aria-checked={filters.ascending === asc} className="menu-item" onClick={() => setFilters({ ...filters, ascending: asc })}>
          <span className="menu-check">{filters.ascending === asc && <Icon name="check" size={16} />}</span>
          <span>{date ? (asc ? "Más antiguo en la parte superior" : "Más reciente en la parte superior") : asc ? "De la Z a la A" : "De la A a la Z"}</span>
        </button>
      ))}
      {activeFilters(filters) > 0 && (
        <>
          <hr />
          <button className="menu-item" onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort, ascending: filters.ascending })}>
            <span className="menu-check" />
            <span>Quitar los filtros</span>
          </button>
        </>
      )}
      <hr />
      <p className="menu-note">
        En la búsqueda: <code>de:</code>, <code>para:</code>, <code>asunto:</code> y <code>tiene:adjuntos</code>.
      </p>
    </div>
  );
}

/** Con conversaciones elegidas, en el sitio del título y la búsqueda: cuántas son y qué hacer con ellas. */
function SelectionBar({ selection, where, visible, can, onBatch, onMove }: { selection: Selection; where: string; visible: ConversationSummary[]; can: (a: SwipeAction) => boolean; onBatch: (a: BatchAction) => void; onMove?: () => void }) {
  const { items } = selection;
  const unread = items.some((c) => c.unread);
  const unflagged = items.some((c) => !c.flagged);
  const button = (icon: IconName, label: string, run: (() => void) | undefined, look: { danger?: boolean; filled?: boolean; why?: string } = {}) => (
    <button className={`icon-button ${look.danger ? "danger" : ""}`} onClick={run} disabled={!run} aria-label={label} title={run ? label : look.why}>
      <Icon name={icon} filled={look.filled} />
    </button>
  );
  return (
    <>
      <div className="list-title-row">
        <button className="icon-button" onClick={selection.clear} aria-label="Dejar de seleccionar" title="Dejar de seleccionar">
          <Icon name="close" />
        </button>
        <div className="list-heading">
          <p className="list-title selection-count" role="status">
            {items.length === 1 ? "1 seleccionada" : `${items.length} seleccionadas`}
          </p>
          <p className="list-sub">{where}</p>
        </div>
        {items.length < visible.length && (
          <button className="ghost selection-all" onClick={() => selection.add(visible)} title={`Seleccionar las ${visible.length} de la lista`}>
            Todas
          </button>
        )}
      </div>
      <div className="selection-actions" role="toolbar" aria-label="Acciones con las seleccionadas">
        {can("trash") && button("trash", "Eliminar", () => onBatch("trash"), { danger: true })}
        {can("archive") && button("archive", "Archivar", () => onBatch("archive"))}
        {button("move", "Mover a…", onMove, { why: "Solo se pueden mover juntas las de una misma cuenta, y sin borradores" })}
        {button(unread ? "mail" : "mailUnread", unread ? "Marcar como leídas" : "Marcar como no leídas", () => onBatch(unread ? "seen" : "unseen"))}
        {button("flag", unflagged ? "Marcar" : "Quitar la marca", () => onBatch(unflagged ? "flag" : "unflag"), { filled: !unflagged })}
      </div>
    </>
  );
}

function people(c: ConversationSummary, sent: boolean, accounts: MailboxAccount[]): string {
  if (sent) {
    const to = c.to[0];
    return to ? `Para ${who(to)}${c.to.length > 1 ? ` y ${c.to.length - 1} más` : ""}` : "(sin destinatario)";
  }
  const mine = new Set(accounts.map((a) => a.address.toLowerCase()));
  const others = c.participants.filter((p) => !mine.has(p.address.toLowerCase()));
  const list = (others.length ? others : c.participants).map((p) => (c.participants.length > 2 ? (p.name || p.address).split(/[\s@]/)[0] : who(p)));
  return list.join(", ") || who(c.from);
}

/** Etiqueta de carpeta para un correo desplegado dentro de un hilo (p. ej. «Enviados» cuando se mira la bandeja),
 *  al estilo de Outlook: solo sale si el correo pertenece a otra carpeta distinta de la actual. */
function childFolderBadge(m: ThreadMessageSummary, route: Route, acc: MailboxAccount | undefined): string | null {
  const view = route.q && route.scope !== "carpeta" ? undefined : route.view;
  const activeFolder = route.q && route.scope !== "carpeta" ? undefined : route.folder;
  const activeLabel = route.q && route.scope !== "carpeta" ? undefined : route.label;

  if (m.draft || m.labels.includes("\\Draft")) {
    const inDraftsFolder = activeFolder ? acc?.folders.find((f) => f.path === activeFolder)?.specialUse === "\\Drafts" : false;
    return view === "drafts" || inDraftsFolder ? null : "Borradores";
  }

  if (acc?.gmail) {
    const f = acc.folders.find((x) => x.path === m.folder);
    if (f?.specialUse === "\\Trash") return view === "trash" ? null : "Elementos eliminados";
    if (f?.specialUse === "\\Junk") return view === "junk" ? null : "Correo no deseado";
    if (activeLabel) {
      if (m.labels.includes(activeLabel)) return null;
      if (m.labels.includes("\\Sent")) return "Enviados";
      if (m.labels.includes("\\Inbox")) return "Bandeja de entrada";
      return null;
    }
    if (view === "inbox") {
      if (m.labels.includes("\\Inbox")) return null;
      if (m.labels.includes("\\Sent")) return "Enviados";
      return "Archivar";
    }
    if (view === "sent") {
      if (m.labels.includes("\\Sent")) return null;
      if (m.labels.includes("\\Inbox")) return "Bandeja de entrada";
      return "Archivar";
    }
    if (view === "archive") {
      if (m.labels.includes("\\Sent") && !m.labels.includes("\\Inbox")) return "Enviados";
      if (m.labels.includes("\\Inbox")) return "Bandeja de entrada";
      return null;
    }
    if (m.labels.includes("\\Sent") && !m.labels.includes("\\Inbox")) return "Enviados";
    return null;
  }

  const folderInfo = acc?.folders.find((f) => f.path === m.folder);
  const special = folderInfo?.specialUse ?? null;
  if (activeFolder) return m.folder === activeFolder ? null : folderName(m.folder, special);
  if (view === "inbox") return special === "\\Inbox" || m.folder.toUpperCase() === "INBOX" ? null : folderName(m.folder, special);
  if (view === "sent") return special === "\\Sent" ? null : folderName(m.folder, special);
  if (view === "drafts") return special === "\\Drafts" ? null : folderName(m.folder, special);
  if (view === "archive") return special === "\\Archive" ? null : folderName(m.folder, special);
  if (view === "trash") return special === "\\Trash" ? null : folderName(m.folder, special);
  if (view === "junk") return special === "\\Junk" ? null : folderName(m.folder, special);
  if (special === "\\Sent" || special === "\\Archive" || special === "\\Trash" || special === "\\Junk") {
    return folderName(m.folder, special);
  }
  return null;
}

export function MessageList(p: Props) {
  const { route, go, filters } = p;
  const [query, setQuery] = useState(route.q ?? "");
  const [menu, setMenu] = useState(false);
  const [more, setMore] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const lastSyncedRouteM = useRef<string | undefined>(undefined);
  const paneRef = useRef<HTMLElement>(null);
  const move = useListMotion(paneRef, p.items);
  useEffect(() => {
    p.beforeMove.current = move;
  }, [p.beforeMove, move]);
  const activeId = p.activeMessage ?? route.m;
  const [swipe] = useSwipe();
  const can = (a: SwipeAction) => (p.unavailable.includes(a) ? "none" : a);
  const typing = useRef<number | undefined>(undefined);
  const byId = new Map(p.accounts.map((a) => [a.id, a]));
  const scope = route.account ? byId.get(route.account) : undefined;
  const sent = route.view === "sent" || route.view === "drafts";
  // Las pospuestas van por la hora a la que vuelven.
  const grouped = filters.sort === "date" && (route.view !== "snoozed" || !!route.q);
  const canSnooze = (c: ConversationSummary) => inInbox(p.accounts, c) || !!c.messages?.some((m) => inInbox(p.accounts, { ...m, account: c.account }));
  const nFilters = activeFilters(filters);

  useEffect(() => setQuery(route.q ?? ""), [route.q]);

  // Al seleccionar una conversación (clic, teclado j/k o enlace directo), se expande si es hilo y se cierra cualquier otro.
  useEffect(() => {
    if (!route.m) {
      if (lastSyncedRouteM.current !== undefined) {
        lastSyncedRouteM.current = undefined;
        setExpandedId(null);
      }
      return;
    }
    if (route.m === lastSyncedRouteM.current) return;
    const match = p.items.find((c) => matchesConversation(c, route.m));
    if (!match) return;
    lastSyncedRouteM.current = route.m;
    setExpandedId(match.messages && match.messages.length > 1 ? match.id : null);
  }, [route.m, p.items]);

  // Si lo que se está leyendo (un hijo del hilo al hacer scroll, o la conversación a la que se llega con el teclado) queda
  // fuera de vista en la lista, lo acerca suavemente.
  useEffect(() => {
    if (!activeId || !matchMedia("(min-width: 761px)").matches) return;
    const pane = paneRef.current;
    if (!pane) return;
    const el = pane.querySelector<HTMLElement>(".thread-child-item.selected") ?? pane.querySelector<HTMLElement>(".message-item.selected");
    if (!el) return;
    const paneRect = pane.getBoundingClientRect();
    const headBottom = pane.querySelector(".list-head")?.getBoundingClientRect().bottom ?? paneRect.top;
    const elRect = el.getBoundingClientRect();
    if (elRect.top < headBottom || elRect.bottom > paneRect.bottom) {
      el.style.scrollMarginTop = `${Math.max(headBottom - paneRect.top, 0)}px`;
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeId]);

  // Lo que ya está en la copia se va cargando solo al llegar al final; el botón queda por si falla.
  const moreRef = useRef<HTMLButtonElement>(null);
  const loadingMore = useRef(false);
  const loadMore = async () => {
    if (loadingMore.current) return;
    loadingMore.current = true;
    setMore(true);
    await p.loadMore().catch(() => undefined);
    loadingMore.current = false;
    setMore(false);
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    const button = moreRef.current;
    if (!button || !p.hasMore) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMoreRef.current());
    observer.observe(button);
    return () => observer.disconnect();
  }, [p.hasMore, p.items.length]);
  const [asking, setAsking] = useState(false);

  const groups = useMemo(() => {
    const out: { name: string; items: ConversationSummary[] }[] = [];
    for (const c of p.items) {
      const name = !grouped ? "" : c.pinned ? "Fijados" : dateGroup(c.returnedAt ?? c.date);
      const last = out[out.length - 1];
      if (last && last.name === name) last.items.push(c);
      else out.push({ name, items: [c] });
    }
    return out;
  }, [p.items, grouped]);

  // Las que se ven: lo que hay en un grupo plegado no se elige sin querer.
  const { selection } = p;
  const visible = groups.flatMap((g) => (folded.has(g.name) ? [] : g.items));
  const anchor = useRef<string | null>(null);
  /** Elige o deja de elegir una; con Mayús, todas desde la última. */
  function pick(c: ConversationSummary, range: boolean) {
    if (range) selection.add(rangeOf(visible, selection.active ? anchor.current : null, c));
    else selection.toggle(c);
    anchor.current = c.id;
  }

  function search(value: string) {
    setQuery(value);
    clearTimeout(typing.current);
    typing.current = window.setTimeout(() => {
      const q = value.trim();
      go({ ...route, q: q || undefined, scope: q ? route.scope : undefined, m: undefined }, !!route.q === !!q);
    }, 300);
  }

  function run(c: ConversationSummary, action: SwipeAction) {
    if (action === "pin") void quick(c, "pinned");
    else if (action === "flag") void quick(c, "flagged");
    else if (action === "trash" || action === "archive") void p.onRemove(c.id, action);
    else if (action === "snooze") p.onSnooze(c);
    else if (action === "read") {
      const unread = !c.unread;
      const pending = p.change(c.id, { unread, unreadCount: unread ? 1 : 0 });
      api(`/api/messages/${encodeURIComponent(c.id)}/seen`, { method: "POST", body: { seen: !unread, thread: true } }).then(pending.done, pending.cancel);
    }
  }

  async function quick(c: ConversationSummary, kind: "pinned" | "flagged") {
    const value = !c[kind];
    const pending = p.change(c.id, { [kind]: value });
    try {
      await api(`/api/messages/${encodeURIComponent(c.id)}/${kind}`, { method: "POST", body: { [kind]: value } });
      pending.done();
      if (kind === "pinned") p.reload();
    } catch {
      pending.cancel();
    }
  }

  return (
    <section className={`list-pane ${selection.active ? "selecting" : ""}`} ref={paneRef} aria-label={p.title}>
      <header className="list-head">
        {selection.active ? (
          <SelectionBar selection={selection} where={p.title} visible={visible} can={(a) => can(a) !== "none"} onBatch={p.onBatch} onMove={p.onMoveMany} />
        ) : (
          <>
            <div className="list-title-row">
              <button className="icon-button only-narrow-nav" onClick={p.onMenu} aria-label="Abrir el menú">
                <Icon name="menu" />
              </button>
              <div className="list-heading">
                <h1 className="list-title">{p.title}</h1>
                <p className="list-sub" style={scope ? ({ "--acc": accountColor(scope.color) } as React.CSSProperties) : undefined}>
                  {scope && <span className="account-dot" aria-hidden="true" />}
                  {scope ? accountLabel(scope) : "Todas las cuentas"}
                </p>
              </div>
              <div className="menu-anchor">
                <button className={`icon-button filter-button ${nFilters || filters.sort !== "date" || filters.ascending ? "on" : ""}`} aria-haspopup="menu" aria-expanded={menu} aria-label="Filtrar y ordenar" onClick={() => setMenu(!menu)}>
                  <Icon name="filter" />
                  {nFilters > 0 && <span className="badge">{nFilters}</span>}
                </button>
                {menu && <FilterMenu filters={filters} setFilters={p.setFilters} onClose={() => setMenu(false)} />}
              </div>
            </div>
            <div className="search">
              <Icon name="search" size={18} />
              <input type="search" placeholder="Buscar" aria-label="Buscar" value={query} onChange={(e) => search(e.target.value)} onKeyDown={(e) => e.key === "Escape" && search("")} />
            </div>
          </>
        )}
        {route.q && (
          <div className="scope" role="group" aria-label="Dónde buscar">
            <button className={route.scope !== "carpeta" ? "on" : ""} aria-pressed={route.scope !== "carpeta"} onClick={() => go({ ...route, scope: undefined, m: undefined }, true)}>
              Todas las carpetas
            </button>
            <button className={route.scope === "carpeta" ? "on" : ""} aria-pressed={route.scope === "carpeta"} onClick={() => go({ ...route, scope: "carpeta", m: undefined }, true)}>
              Esta carpeta
            </button>
          </div>
        )}
      </header>

      {p.error && <p className="list-note error">{p.error}</p>}
      {!p.loading && !p.error && p.items.length === 0 && (
        <p className="list-note">{route.q ? `Nada coincide con «${route.q}» en los correos que hay en Carta.` : nFilters ? "Ningún correo pasa los filtros." : route.view === "snoozed" ? "No hay nada pospuesto." : p.older ? "No hay correos recientes aquí." : "No hay correos aquí."}</p>
      )}

      {groups.map((g, gi) => {
        const isFolded = folded.has(g.name);
        return (
          <section key={`${g.name}-${gi}`} className="list-group">
            {g.name && (
              <button
                className="group-header"
                data-motion={`grupo:${g.name}`}
                aria-expanded={!isFolded}
                onClick={() =>
                  setFolded((prev) => {
                    const next = new Set(prev);
                    if (next.has(g.name)) next.delete(g.name);
                    else next.add(g.name);
                    return next;
                  })
                }
              >
                <Icon name={isFolded ? "chevron" : "down"} size={16} />
                {g.name}
              </button>
            )}
            {!isFolded && (
              <ol className="messages">
                {g.items.map((c) => (
                  <Row
                    key={c.id}
                    c={c}
                    route={route}
                    go={go}
                    activeId={activeId}
                    onSelect={p.onSelectMessage}
                    acc={byId.get(c.account)}
                    from={people(c, sent, p.accounts)}
                    lead={sent ? c.to[0] : c.from}
                    right={swipe.right === "snooze" && !canSnooze(c) ? "none" : can(swipe.right)}
                    left={swipe.left === "snooze" && !canSnooze(c) ? "none" : can(swipe.left)}
                    canSnooze={canSnooze(c)}
                    canTrash={can("trash") !== "none"}
                    onMove={c.draft || route.view === "drafts" ? undefined : () => p.onMove(c)}
                    picked={selection.has(c)}
                    picking={selection.active}
                    onPick={(range) => pick(c, range)}
                    expanded={expandedId === c.id}
                    onToggleExpand={() => setExpandedId((prev) => (prev === c.id ? null : c.id))}
                    onExpand={() => setExpandedId(c.messages && c.messages.length > 1 ? c.id : null)}
                    onRun={(a) => run(c, a)}
                  />
                ))}
              </ol>
            )}
          </section>
        );
      })}

      {p.hasMore && (
        <button ref={moreRef} className="load-more" disabled={more} onClick={() => void loadMore()}>
          {more ? "Cargando…" : "Más antiguos"}
        </button>
      )}
      {!p.hasMore && p.older && !p.error && (!p.loading || p.items.length > 0) && (
        <button
          className="load-more"
          disabled={asking}
          onClick={async () => {
            setAsking(true);
            await p.onLoadOlder().finally(() => setAsking(false));
          }}
        >
          {asking ? "Trayendo correos del servidor…" : "Cargar más correos del servidor"}
        </button>
      )}
      <button className="compose-fab" onClick={p.onCompose} aria-label="Correo nuevo" title="Correo nuevo">
        <Icon name="compose" size={22} />
      </button>
    </section>
  );
}

const ARM = 88; // a partir de aquí, al soltar se hace la acción
const PRESS_MS = 450; // con el dedo quieto este tiempo, se elige
const EDGE = 28; // desde el borde izquierdo se abre el menú: eso no es de la fila

interface RowProps {
  c: ConversationSummary;
  route: Route;
  go: (r: Route, replace?: boolean) => void;
  activeId: string | undefined;
  onSelect?: (id: string, explicit: boolean) => void;
  acc: MailboxAccount | undefined;
  from: string;
  lead: Address | null | undefined;
  right: SwipeAction;
  left: SwipeAction;
  canTrash: boolean;
  canSnooze: boolean;
  onMove?: () => void;
  /** Está elegida. */
  picked: boolean;
  /** Hay alguna elegida: pulsar una fila la elige, en lugar de abrirla. */
  picking: boolean;
  onPick: (range: boolean) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  onExpand: () => void;
  onRun: (action: SwipeAction) => void;
}

/**
 * Una conversación de la lista. Con ratón, los botones aparecen al pasar por encima; en pantallas táctiles,
 * deslizarla hacia un lado hace la acción elegida en Ajustes, Gestos. El anillo del avatar es el color de la cuenta.
 * Con la casilla que sale sobre el avatar, o dejando el dedo encima, se elige para hacer algo con varias a la vez.
 * Si el hilo tiene más de un correo, se puede desplegar como en Outlook para ver cada mensaje debajo.
 */
function Row({ c, route, go, activeId, onSelect, acc, from, lead, right, left, canTrash, canSnooze, onMove, picked, picking, onPick, expanded, onToggleExpand, onExpand, onRun }: RowProps) {
  const drag = useRef<{ x: number; y: number; horizontal?: boolean; dx: number; armed: boolean } | null>(null);
  const [dx, setDx] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(0);
  // Al soltar, la fila vuelve a su sitio y lo de debajo se queda como estaba hasta que lo tapa.
  const [settling, setSettling] = useState<{ dx: number; action: SwipeAction; armed: boolean; look: ReturnType<typeof swipeLook> & { filled: boolean } } | null>(null);
  const [acted, setActed] = useState<SwipeAction | null>(null);
  const timers = useRef<{ settle?: number; act?: number }>({});
  const itemRef = useRef<HTMLLIElement>(null);
  const runRef = useRef(onRun);
  runRef.current = onRun;
  const suppressClick = useRef(false);
  /** El dedo está encima: pasado un momento sin moverse, se elige. */
  const pressing = useRef<number | undefined>(undefined);
  const release = () => {
    clearTimeout(pressing.current);
    pressing.current = undefined;
  };
  useEffect(() => release, []);
  const press = () => {
    release();
    drag.current = null;
    suppressClick.current = true;
    navigator.vibrate?.(12);
    onPickRef.current(false);
  };
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const hasThread = !!(c.messages && c.messages.length > 1);
  const isExpanded = hasThread && expanded;
  const activeHere = matchesConversation(c, activeId);
  const parentSelected = activeHere && (!isExpanded || !c.messages?.some((m) => m.id === activeId));
  const offset = leaving || dx || 0;
  const action = offset > 0 ? right : offset < 0 ? left : "none";
  const armed = Math.abs(offset) >= ARM && action !== "none";
  const look = { ...swipeLook(action, c), filled: action === "pin" ? !c.pinned : action === "flag" ? !c.flagged : false };
  const under = offset !== 0 ? { dx: offset, action, armed, look } : settling;

  const settle = () => {
    if (action === "none") return;
    setSettling({ dx: offset, action, armed, look });
    clearTimeout(timers.current.settle);
    timers.current.settle = window.setTimeout(() => setSettling(null), RETURN_MS);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    // Tras deslizar, el navegador no suele mandar el clic que se iba a ignorar: este toque ya es otro.
    suppressClick.current = false;
    const t = e.touches[0];
    release();
    if (e.touches.length > 1) {
      drag.current = null;
      return setDx(null);
    }
    drag.current = t && !leaving && t.clientX > EDGE ? { x: t.clientX, y: t.clientY, dx: 0, armed: false } : null;
    if (drag.current) pressing.current = window.setTimeout(press, PRESS_MS);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const d = drag.current;
    const t = e.touches[0];
    if (!d || !t) return;
    const mx = t.clientX - d.x;
    const my = t.clientY - d.y;
    if (d.horizontal === undefined && (Math.abs(mx) > 10 || Math.abs(my) > 10)) d.horizontal = Math.abs(mx) > Math.abs(my);
    if (d.horizontal !== undefined) release();
    // Mientras se eligen varias no hay gestos: un roce no elimina nada.
    if (!d.horizontal || picking) return;
    const side = mx > 0 ? right : left;
    // Hacia un lado sin acción, la fila apenas cede.
    d.dx = side === "none" ? Math.sign(mx) * Math.min(Math.abs(mx) * 0.15, 16) : mx;
    const nowArmed = side !== "none" && Math.abs(d.dx) >= ARM;
    if (nowArmed && !d.armed) navigator.vibrate?.(8);
    d.armed = nowArmed;
    setDx(d.dx);
  };
  const onTouchEnd = () => {
    release();
    const d = drag.current;
    drag.current = null;
    if (!d?.horizontal) return;
    suppressClick.current = true;
    const side = d.dx > 0 ? right : left;
    const run = (ms: number) => (reducedMotion() ? runRef.current(side) : void window.setTimeout(() => runRef.current(side), ms));
    setDx(null);
    if (!d.armed || side === "none") return settle();
    if (side === "trash" || side === "archive") {
      // Sale de la pantalla, se cierra el hueco y entonces desaparece de la lista.
      setLeaving(Math.sign(d.dx) * innerWidth);
      window.setTimeout(() => collapse(itemRef.current), LEAVE_MS);
      run(LEAVE_MS + COLLAPSE_MS);
      return;
    }
    settle();
    // Fijar la lleva a otro sitio: primero vuelve al suyo.
    if (side === "pin") return run(RETURN_MS);
    setActed(side);
    clearTimeout(timers.current.act);
    timers.current.act = window.setTimeout(() => setActed(null), 700);
    onRun(side);
  };

  const touch = {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel: () => {
      release();
      drag.current = null;
      setDx(null);
      settle();
    },
    // En Android, dejar el dedo sobre un enlace abre su menú: aquí elige la fila.
    onContextMenu: (e: React.MouseEvent) => {
      if (pressing.current !== undefined) press();
      else if (!suppressClick.current) return;
      e.preventDefault();
    },
  };

  return (
    <li
      ref={itemRef}
      data-motion={c.id}
      className={`message-item ${acted ? `acted-${acted}` : ""} ${leaving ? "leaving" : ""} ${parentSelected ? "selected" : ""} ${picked ? "picked" : ""} ${isExpanded ? "expanded" : ""} ${c.pinned ? "pinned" : ""} ${c.unread ? "unread" : ""} ${dx !== null ? "dragging" : ""}`}
      style={{ "--acc": accountColor(acc?.color) } as React.CSSProperties}
    >
      <div className="message-head-wrap">
        {under && under.action !== "none" && (
          <span className={`swipe-bg ${under.dx > 0 ? "to-right" : "to-left"} act-${under.action} ${under.armed ? "armed" : ""}`} aria-hidden="true">
            <Icon name={under.look.icon} size={22} filled={under.look.filled} />
            <span>{under.look.label}</span>
          </span>
        )}
        <div className="message-row-shell" style={{ transform: offset ? `translateX(${offset}px)` : undefined }}>
          {hasThread && (
            <button
              type="button"
              className="thread-toggle"
              aria-expanded={isExpanded}
              aria-label={isExpanded ? `Plegar hilo (${c.count} correos)` : `Desplegar hilo (${c.count} correos)`}
              title={isExpanded ? "Plegar hilo" : "Desplegar hilo"}
              onClick={onToggleExpand}
            >
              <Icon name={isExpanded ? "down" : "chevron"} size={15} />
              <span className="thread-count" aria-hidden="true">
                {c.count}
              </span>
            </button>
          )}
          <a
            href={href({ ...route, m: c.id })}
            className="message-row"
            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
            aria-current={parentSelected ? "true" : undefined}
            title={acc ? accountLabel(acc) : undefined}
            {...touch}
            onClick={(e) => {
              if (suppressClick.current) {
                e.preventDefault();
                suppressClick.current = false;
                return;
              }
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              if (picking || e.shiftKey) return onPick(e.shiftKey);
              // Abrir otro correo cierra el editor (que guarda antes lo escrito), despliega el hilo y enfoca el más reciente.
              onExpand();
              onSelect?.(c.messages?.[0]?.id ?? c.id, false);
              go({ ...route, m: c.id, c: undefined }, !!route.m && matchMedia("(min-width: 761px)").matches);
            }}
          >
            <span className="avatar" style={{ background: avatarColor(lead?.address) }} aria-hidden="true">
              {initials(lead)}
            </span>
            <span className="row-main">
              <span className="row-top">
                {c.unread && <span className="unread-dot" aria-hidden="true" />}
                <span className="row-from">{from}</span>
                {c.replied && (
                  <span className="row-top-right">
                    <span className="reply-mark" title="Respondido">
                      <Icon name="reply" size={22} label="Respondido" />
                    </span>
                  </span>
                )}
              </span>
              <span className="row-subject">
                {(c.hasDraft || c.draft) && <span className="row-draft">Borrador</span>}
                <span className="subject-text">{c.subject || "(sin asunto)"}</span>
                <time dateTime={c.date}>{shortDate(c.date)}</time>
              </span>
              {c.snoozedUntil && (
                <span className="row-snoozed">
                  <Icon name="clock" size={14} />
                  <span>Vuelve {when(new Date(c.snoozedUntil))}</span>
                </span>
              )}
              <span className="row-bottom">
                <span className="row-snippet">{c.snippet}</span>
                <span className="row-icons">
                  {c.pgp === "encrypted" && <Icon name="lock" size={15} label="Cifrado con PGP" />}
                  {c.pgp === "signed" && <Icon name="shieldCheck" size={15} label="Firmado con PGP" />}
                  {c.hasAttachments && <Icon name="clip" size={15} label="Con adjuntos" />}
                  {c.returnedAt && (
                    <span className="pin-mark" title={`Pospuesta: ha vuelto ${longDate(c.returnedAt)}`}>
                      <Icon name="clock" size={15} label="Ha vuelto tras posponerla" />
                    </span>
                  )}
                  {c.pinned && (
                    <span className="pin-mark">
                      <Icon name="pin" size={15} label="Fijada" />
                    </span>
                  )}
                  {c.flagged && (
                    <span className="flag-mark">
                      <Icon name="flag" size={15} filled label="Marcado" />
                    </span>
                  )}
                </span>
              </span>
            </span>
          </a>
          <button
            type="button"
            role="checkbox"
            aria-checked={picked}
            className="row-pick"
            aria-label={`Seleccionar «${c.subject || "(sin asunto)"}»`}
            title="Seleccionar"
            {...touch}
            onClick={(e) => {
              if (suppressClick.current) suppressClick.current = false;
              else onPick(e.shiftKey);
            }}
          >
            <span className="row-pick-mark">{picked && <Icon name="check" size={18} />}</span>
          </button>
        </div>
        <span className="row-actions">
          {canSnooze && (
            <button className="icon-button small" onClick={() => onRun("snooze")} aria-label={c.snoozedUntil ? "Cambiar la hora" : "Posponer"} title={c.snoozedUntil ? "Cambiar la hora" : "Posponer"}>
              <Icon name="clock" size={16} />
            </button>
          )}
          <button className="icon-button small" onClick={() => onRun("pin")} aria-label={c.pinned ? "Soltar" : "Fijar arriba"} title={c.pinned ? "Soltar" : "Fijar arriba"}>
            <Icon name="pin" size={16} filled={c.pinned} />
          </button>
          {onMove && (
            <button className="icon-button small" onClick={onMove} aria-label="Mover a…" title="Mover a…">
              <Icon name="move" size={16} />
            </button>
          )}
          {canTrash && (
            <button className="icon-button small danger" onClick={() => onRun("trash")} aria-label="Eliminar" title="Eliminar">
              <Icon name="trash" size={16} />
            </button>
          )}
        </span>
      </div>
      {isExpanded && (
        <ol className="thread-children">
          {c.messages!.map((m) => {
            const childSelected = activeId === m.id;
            const badge = childFolderBadge(m, route, acc);
            return (
              <li key={m.id} className={`thread-child-item ${childSelected ? "selected" : ""} ${m.unread ? "unread" : ""}`}>
                <a
                  href={href({ ...route, m: m.id })}
                  className="thread-child"
                  aria-current={childSelected ? "true" : undefined}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    onSelect?.(m.id, true);
                    go({ ...route, m: c.id, c: undefined }, !!route.m && matchMedia("(min-width: 761px)").matches);
                  }}
                >
                  <span className="child-top">
                    {m.unread && <span className="unread-dot" aria-hidden="true" />}
                    <span className="child-from">{who(m.from)}</span>
                    <span className="child-icons">
                      {m.pgp === "encrypted" && <Icon name="lock" size={14} label="Cifrado con PGP" />}
                      {m.pgp === "signed" && <Icon name="shieldCheck" size={14} label="Firmado con PGP" />}
                      {m.hasAttachments && <Icon name="clip" size={14} label="Con adjuntos" />}
                      {m.flagged && (
                        <span className="flag-mark">
                          <Icon name="flag" size={14} filled label="Marcado" />
                        </span>
                      )}
                      {m.answered && (
                        <span className="reply-mark small" title="Respondido">
                          <Icon name="reply" size={19} label="Respondido" />
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="child-bottom">
                    <span className="child-snippet">{m.snippet || (m.draft ? "(borrador)" : "")}</span>
                    {badge ? (
                      <span className={`folder-pill ${m.draft ? "draft" : ""}`} title={longDate(m.date)}>
                        {badge}
                      </span>
                    ) : (
                      <time dateTime={m.date} title={longDate(m.date)}>
                        {shortDate(m.date)}
                      </time>
                    )}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
    </li>
  );
}
