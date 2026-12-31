import type { TwbAction } from "./TwbActions";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ConversationSummary, type FullMessage } from "./api";
import { TooltipLayer } from "./Tooltip";
import { Composer, type ComposeSnapshot, type Outgoing } from "./Composer";
import { undoSeconds } from "./sending";
import type { Theme } from "./theme";
import { MessageList } from "./MessageList";
import { DeleteFolderDialog, MoveDialog, NewFolderDialog } from "./FolderDialogs";
import { loadShortcuts, shortcutFor } from "./shortcuts";
import { accountLabel, inInbox, isSpecial, title } from "./names";
import type { SwipeAction } from "./swipe";
import { Reader } from "./Reader";
import { useRoute, type Route } from "./route";
import { when } from "./schedule";
import { ScheduledList, ScheduleDialog } from "./Scheduled";
import { TrackingPage } from "./Tracking";
import { enableSenderImages } from "./senderImages";
import { Settings } from "./Settings";
import { Sidebar } from "./Sidebar";
import { UpdateBanner, useUpdates } from "./updates";
import { useMailboxes } from "./useMailboxes";
import { nextAfter, useSelection } from "./useSelection";
import { matchesConversation, NO_FILTERS, useMessageList, type Filters } from "./useMessageList";

const SORT_KEY = "correo.orden";

/** Lo que se puede hacer con varias conversaciones a la vez (POST /api/batch). */
export type BatchAction = "trash" | "archive" | "move" | "seen" | "unseen" | "flag" | "unflag";

const BATCH_VERBS: Record<BatchAction, string> = { trash: "eliminar", archive: "archivar", move: "mover", seen: "marcar como leídas", unseen: "marcar como no leídas", flag: "marcar", unflag: "desmarcar" };

interface Toast {
  text: string;
  error?: boolean;
  action?: { label: string; run: () => void };
}

/** Un correo en la bandeja de salida: los segundos que faltan (0: saliendo ya) y cómo deshacerlo mientras espera. */
interface Outbox {
  id: number;
  left: number;
  undo?: () => void;
}

function initialFilters(): Filters {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_KEY) ?? "{}") as Partial<Filters>;
    return { ...NO_FILTERS, sort: saved.sort ?? "date", ascending: saved.ascending ?? false };
  } catch {
    return NO_FILTERS;
  }
}

/** Solo se mueven juntas las de una misma cuenta, y los borradores no se mueven. */
const canMoveTogether = (picked: ConversationSummary[], r: Route) => r.view !== "drafts" && picked.every((c) => !c.draft && c.account === picked[0]!.account);

/** El editor se abre sobre los buzones: desde otra página, sobre la bandeja de entrada. */
const mailRoute = (r: Route): Route => (r.page === "mail" ? r : { page: "mail", view: "inbox" });

export function Shell({ onLogout, theme, setTheme }: { onLogout: () => void; theme: Theme; setTheme: (t: Theme) => void }) {
  const { route, go, menu: navOpen, setMenu: setNavOpen } = useRoute();
  // Correo visible/enfocado dentro del hilo abierto (para resaltarlo en el hilo desplegado de la lista).
  const [activeMessage, setActiveMessage] = useState<string | undefined>(route.m);
  const [jump, setJump] = useState<{ id: string; explicit: boolean; seq: number } | null>(null);
  const jumpSeq = useRef(0);
  const onSelectMessage = useCallback((id: string, explicit: boolean) => {
    setActiveMessage(id);
    setJump({ id, explicit, seq: ++jumpSeq.current });
  }, []);
  const { data, version, refresh, syncNow } = useMailboxes();
  useEffect(() => enableSenderImages(data?.senderImages ?? false), [data?.senderImages]);
  const updates = useUpdates();
  const [filters, setFiltersState] = useState(initialFilters);
  const setFilters = (f: Filters) => {
    setFiltersState(f);
    localStorage.setItem(SORT_KEY, JSON.stringify({ sort: f.sort, ascending: f.ascending }));
  };
  const accounts = data?.accounts ?? [];
  // «Abrir en twb» sale si hay token de twb; se mira al entrar y al volver de Ajustes.
  // Con él, también los botones de twb de Ajustes.
  const [twb, setTwb] = useState<string | null>(null);
  const [twbActions, setTwbActions] = useState<TwbAction[]>([]);
  useEffect(() => {
    if (route.page !== "mail") return;
    api<{ configured: boolean; browserUrl: string }>("/api/twb?check=0")
      .then(async (r) => {
        setTwb(r.configured ? r.browserUrl : null);
        setTwbActions(r.configured ? (await api<{ actions: TwbAction[] }>("/api/twb/actions")).actions : []);
      })
      .catch(() => setTwb(null));
  }, [route.page]);
  const list = useMessageList(route, version, filters);
  const heading = title(route, accounts);
  const listScope = JSON.stringify([route.page, route.view, route.account, route.folder, route.label, route.q, route.scope, filters]);
  const listScopeRef = useRef(listScope);
  listScopeRef.current = listScope;
  const selection = useSelection(list.items, listScope);

  useEffect(() => {
    if (!route.m) {
      setActiveMessage(undefined);
      setJump(null);
      return;
    }
    const match = list.items.find((c) => matchesConversation(c, route.m));
    if (!match) return;
    setActiveMessage((cur) => (matchesConversation(match, cur) ? cur : (match.messages?.[0]?.id ?? match.id)));
  }, [route.m, list.items]);

  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const say = useCallback((text: string, error = false, action?: Toast["action"], ms?: number) => {
    setToast({ text, error, action });
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ms ?? (error ? 6000 : 3500));
  }, []);

  // Escribir: el editor ocupa el sitio del lector. Al enviar, el correo espera unos segundos en la bandeja de
  // salida por si se deshace; si se deshace o falla, el editor vuelve a abrirse tal cual.
  const [restore, setRestore] = useState<ComposeSnapshot | null>(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  const pending = useRef(0);
  const compose = useCallback((spec: string) => {
    setRestore(null);
    go({ ...mailRoute(routeRef.current), c: spec });
  }, [go]);
  // Clave estable mientras siga abierta la misma sesión de redacción: al autoguardar se actualiza la URL con el nuevo
  // id de borrador (replaceState) sin desmontar el editor ni perder el cursor.
  const composeSession = useRef({ key: 0, spec: route.c });
  if (route.c !== composeSession.current.spec) {
    composeSession.current = { key: composeSession.current.key + 1, spec: route.c };
  }
  const onDraftSaved = useCallback(
    (draftId: string) => {
      const r = routeRef.current;
      if (!r.c) return;
      const nextSpec = `draft:${draftId}`;
      if (r.c === nextSpec) return;
      const oldDraftId = r.c.startsWith("draft:") ? r.c.slice(6) : null;
      composeSession.current.spec = nextSpec;
      go({ ...r, c: nextSpec, m: oldDraftId && r.m === oldDraftId ? draftId : r.m }, true);
    },
    [go],
  );
  // Al cerrar un borrador retomado desde Borradores, el correo abierto (ese borrador) puede haberse borrado o cambiado:
  // se cierra también; si se respondía dentro de un hilo de la bandeja, el hilo sigue abierto.
  const leaveCompose = useCallback(() => {
    const r = routeRef.current;
    const draftId = r.c?.startsWith("draft:") ? r.c.slice(6) : null;
    go({ ...r, c: undefined, m: draftId && r.m === draftId ? undefined : r.m }, true);
  }, [go]);
  const closeCompose = useCallback(
    (message?: string) => {
      setRestore(null);
      leaveCompose();
      if (message) say(message);
      if (routeRef.current.view === "drafts") list.reload();
    },
    [leaveCompose, say, list],
  );
  const reopen = useCallback(
    (snapshot: ComposeSnapshot) => {
      setRestore(snapshot);
      go({ ...mailRoute(routeRef.current), c: snapshot.spec });
    },
    [go],
  );
  // La bandeja de salida va en sus propios avisos, encima de los demás: otro aviso (archivar, por ejemplo) no tapa la
  // cuenta atrás ni el botón de deshacer.
  const [outbox, setOutbox] = useState<Outbox[]>([]);
  const outboxId = useRef(0);
  const updateOutbox = (id: number, change: Partial<Outbox> | null) =>
    setOutbox((list) => (change ? list.map((e) => (e.id === id ? { ...e, ...change } : e)) : list.filter((e) => e.id !== id)));
  const sendNow = useCallback(
    async (payload: Outgoing, snapshot: ComposeSnapshot, id: number) => {
      pending.current++;
      updateOutbox(id, { left: 0, undo: undefined });
      try {
        await api("/api/compose/send", { method: "POST", body: payload });
        say("Enviado", false, undefined, 4000);
        void refresh();
      } catch (e) {
        say(`No se ha enviado: ${(e as Error).message}`, true, { label: "Abrir", run: () => reopen(snapshot) }, 20000);
      } finally {
        pending.current--;
        updateOutbox(id, null);
      }
    },
    [say, refresh, reopen],
  );
  // Un programado que se retoma: ya está en Borradores, y se abre desde ahí.
  const editScheduled = useCallback(
    (draftId: string | null) => {
      setRestore(null);
      go({ page: "mail", view: "drafts", ...(draftId ? { c: `draft:${draftId}` } : {}) });
      say("Ya no está programado: ha vuelto a Borradores");
      void refresh(true);
    },
    [go, say, refresh],
  );
  const schedule = useCallback(
    async (payload: Outgoing, snapshot: ComposeSnapshot, at: Date) => {
      pending.current++;
      say("Programando…", false, undefined, 60000);
      try {
        const { id } = await api<{ id: string }>("/api/scheduled", { method: "POST", body: { ...payload, at: at.toISOString() } });
        const undo = async () => {
          say("Abriendo…");
          try {
            editScheduled((await api<{ draftId: string | null }>(`/api/scheduled/${id}/draft`, { method: "POST" })).draftId);
          } catch (e) {
            say((e as Error).message, true);
          }
        };
        say(`Programado: sale ${when(at)}`, false, { label: "Deshacer", run: () => void undo() }, 8000);
        void refresh(true);
      } catch (e) {
        say(`No se ha programado: ${(e as Error).message}`, true, { label: "Abrir", run: () => reopen(snapshot) }, 20000);
      } finally {
        pending.current--;
      }
    },
    [say, refresh, reopen, editScheduled],
  );
  const onSend = useCallback(
    (payload: Outgoing, snapshot: ComposeSnapshot, at?: Date) => {
      setRestore(null);
      leaveCompose();
      if (at) return void schedule(payload, snapshot, at);
      const id = ++outboxId.current;
      let left = undoSeconds();
      if (!left) {
        setOutbox((list) => [...list, { id, left: 0 }]);
        void sendNow(payload, snapshot, id);
        return;
      }
      pending.current++;
      const tick = window.setInterval(() => {
        left--;
        if (left > 0) return updateOutbox(id, { left });
        clearInterval(tick);
        pending.current--;
        void sendNow(payload, snapshot, id);
      }, 1000);
      const undo = () => {
        clearInterval(tick);
        pending.current--;
        updateOutbox(id, null);
        reopen(snapshot);
      };
      setOutbox((list) => [...list, { id, left, undo }]);
    },
    [leaveCompose, sendNow, reopen, schedule],
  );
  // Borradores que se están enviando directamente desde el lector (esperando en la bandeja de salida o saliendo ya).
  const [pendingDrafts, setPendingDrafts] = useState<Set<string>>(() => new Set());
  const pendingDraftsRef = useRef<Set<string>>(pendingDrafts);
  pendingDraftsRef.current = pendingDrafts;
  const setDraftPending = useCallback((draftId: string, on: boolean) => {
    setPendingDrafts((prev) => {
      if (on === prev.has(draftId)) return prev;
      const next = new Set(prev);
      if (on) next.add(draftId);
      else next.delete(draftId);
      return next;
    });
  }, []);
  const onSendDraft = useCallback(
    (msg: FullMessage, opts: { removeFromList: boolean; fallbackId?: string }) => {
      if (pendingDraftsRef.current.has(msg.id)) return;
      if (!msg.subject.trim() && !confirm("¿Enviar sin asunto?")) return;
      setDraftPending(msg.id, true);
      const startRoute = routeRef.current;
      const idx = opts.removeFromList ? list.items.findIndex((m) => matchesConversation(m, msg.id)) : -1;
      const item = idx >= 0 ? list.items[idx] : undefined;
      const next = idx >= 0 ? (list.items[idx + 1] ?? list.items[idx - 1]) : undefined;
      const wasOpen = item ? matchesConversation(item, startRoute.m) : startRoute.m === msg.id;
      const held = item && list.hold(msg.id);
      if (opts.removeFromList) {
        if (wasOpen) go({ ...startRoute, m: matchMedia("(min-width: 761px)").matches ? next?.id : undefined }, true);
      }
      const sameView = () => {
        const cur = routeRef.current;
        return cur.page === startRoute.page && cur.view === startRoute.view && cur.account === startRoute.account && cur.folder === startRoute.folder && cur.label === startRoute.label && cur.q === startRoute.q && cur.scope === startRoute.scope;
      };
      const putBack = () => {
        held?.cancel();
        if (!item) return;
        if (sameView()) list.restore(item, Math.max(idx, 0));
        else list.reload();
      };
      const deliver = async (id: number) => {
        pending.current++;
        updateOutbox(id, { left: 0, undo: undefined });
        try {
          await api(`/api/messages/${encodeURIComponent(msg.id)}/send`, { method: "POST" });
          held?.done();
          setDraftPending(msg.id, false);
          if (!opts.removeFromList && routeRef.current.m === msg.id && opts.fallbackId) {
            go({ ...routeRef.current, m: opts.fallbackId }, true);
          }
          say("Enviado", false, undefined, 4000);
          void refresh(true);
        } catch (e) {
          setDraftPending(msg.id, false);
          putBack();
          say(`No se ha enviado: ${(e as Error).message}`, true, { label: "Editar", run: () => compose(`draft:${msg.id}`) }, 20000);
        } finally {
          pending.current--;
          updateOutbox(id, null);
        }
      };
      const id = ++outboxId.current;
      let left = undoSeconds();
      if (!left) {
        setOutbox((l) => [...l, { id, left: 0 }]);
        void deliver(id);
        return;
      }
      pending.current++;
      const tick = window.setInterval(() => {
        left--;
        if (left > 0) return updateOutbox(id, { left });
        clearInterval(tick);
        pending.current--;
        void deliver(id);
      }, 1000);
      const undo = () => {
        clearInterval(tick);
        pending.current--;
        updateOutbox(id, null);
        setDraftPending(msg.id, false);
        putBack();
        if (opts.removeFromList && sameView()) go({ ...routeRef.current, m: msg.id }, true);
        say("Envío cancelado");
      };
      setOutbox((l) => [...l, { id, left, undo }]);
    },
    [setDraftPending, list, go, say, refresh, compose],
  );
  // Con un envío en espera o en marcha, el navegador avisa antes de cerrar la app.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (pending.current > 0) e.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, []);
  const inTrash = route.view === "trash" || isSpecial(accounts, route.account, route.folder, "\\Trash");
  const inArchive = route.view === "archive" || isSpecial(accounts, route.account, route.folder, "\\Archive");
  const unavailable: SwipeAction[] = [...(inTrash ? (["trash"] as const) : []), ...(inArchive ? (["archive"] as const) : [])];

  // «Mover a…»: la conversación que se mueve, mientras se elige la carpeta. Y la cuenta en la que se crea una carpeta.
  const [moving, setMoving] = useState<{ id: string; account: string; folder: string; many?: ConversationSummary[] } | null>(null);
  const [newFolderIn, setNewFolderIn] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ account: string; path: string } | null>(null);

  /** A la papelera, al archivo, a correo no deseado, a otra carpeta o de vuelta a la bandeja: se quita de la lista enseguida y, si estaba abierta, se pasa a la siguiente (en escritorio). */
  const removeTo = useCallback(
    async (id: string, kind: "trash" | "archive" | "junk" | "not-junk" | "move", to?: { path: string; name: string }) => {
      const i = list.items.findIndex((m) => matchesConversation(m, id));
      const item = list.items[i];
      const next = list.items[i + 1] ?? list.items[i - 1];
      const wasOpen = item ? matchesConversation(item, route.m) : route.m === id;
      const held = list.hold(id);
      if (wasOpen) go({ ...route, m: matchMedia("(min-width: 761px)").matches ? next?.id : undefined }, true);
      try {
        const res = await api<{ undo?: unknown; sender?: string | null }>(`/api/messages/${encodeURIComponent(id)}/${kind}`, {
          method: "POST",
          body: { thread: route.view !== "drafts", ...(to ? { to: to.path, label: route.label } : {}) },
        });
        held.done();
        const undo = async () => {
          setToast(null);
          held.cancel();
          if (item) list.restore(item, Math.max(i, 0));
          try {
            await api("/api/undo", { method: "POST", body: res.undo });
            say(kind === "archive" ? "Ha vuelto a la bandeja" : kind === "not-junk" ? "Ha vuelto a Correo no deseado" : "Ha vuelto a su carpeta");
          } catch (err) {
            say(`No se ha podido deshacer: ${(err as Error).message}`, true);
            list.reload();
          }
        };
        const doneText = to
          ? `Movida a «${to.name}»`
          : kind === "trash"
            ? "Movida a Elementos eliminados"
            : kind === "archive"
              ? "Archivada"
              : kind === "junk"
                ? res.sender
                  ? `Movida a Correo no deseado · Los próximos de ${res.sender} irán aquí`
                  : "Movida a Correo no deseado"
                : res.sender
                  ? `Movida a la bandeja de entrada · Los próximos de ${res.sender} irán ahí`
                  : "Movida a la bandeja de entrada";
        say(doneText, false, res.undo ? { label: "Deshacer", run: () => void undo() } : undefined, 8000);
        void refresh(true);
      } catch (e) {
        held.cancel();
        const verb = kind === "move" ? "mover" : kind === "trash" ? "eliminar" : kind === "archive" ? "archivar" : kind === "junk" ? "marcar como no deseado" : "mover a la bandeja";
        say(`No se ha podido ${verb}: ${(e as Error).message}`, true);
        list.reload();
      }
    },
    [list, route, go, say, refresh],
  );

  /** Lo mismo con varias a la vez, en una sola petición. Si alguna falla, vuelve a la lista y se dice. */
  const batch = useCallback(
    async (action: BatchAction, picked: ConversationSummary[], to?: { path: string; name: string }) => {
      if (!picked.length) return;
      const removes = action === "trash" || action === "archive" || action === "move";
      const scope = listScopeRef.current;
      const places = picked.map((c) => list.items.findIndex((m) => m.id === c.id));
      const gone = new Set(picked.map((c) => c.id));
      const open = list.items.findIndex((m) => matchesConversation(m, route.m));
      const next = nextAfter(list.items, open, gone);
      const held = new Map(
        picked.map((c) => [
          c.id,
          removes
            ? list.hold(c.id)
            : list.change(c.id, action === "seen" || action === "unseen" ? { unread: action === "unseen", unreadCount: action === "unseen" ? 1 : 0 } : { flagged: action === "flag" }),
        ]),
      );
      selection.clear();
      if (removes && open >= 0 && gone.has(list.items[open]!.id)) go({ ...route, m: matchMedia("(min-width: 761px)").matches ? next?.id : undefined }, true);
      const drafts = route.view === "drafts";
      const amount = (n: number) => (drafts ? (n === 1 ? "1 borrador" : `${n} borradores`) : n === 1 ? "1 conversación" : `${n} conversaciones`);
      const ending = (n: number) => `${drafts ? "o" : "a"}${n === 1 ? "" : "s"}`;
      pending.current++;
      try {
        const res = await api<{ done: string[]; failed: { ids: string[]; error: string }[]; undo?: unknown }>("/api/batch", {
          method: "POST",
          body: { ids: [...gone], action, thread: !drafts, ...(to ? { to: to.path, label: route.label } : {}) },
        });
        for (const id of res.done) held.get(id)?.done();
        const failed = res.failed.flatMap((f) => f.ids);
        for (const id of failed) held.get(id)?.cancel();
        if (failed.length) list.reload();
        const undo = async () => {
          setToast(null);
          const back = new Set(res.done);
          for (const id of back) held.get(id)?.cancel();
          // De arriba abajo, para que cada una caiga donde estaba. Si ya se ve otra bandeja, no van en ella.
          if (listScopeRef.current === scope) picked.forEach((c, i) => back.has(c.id) && list.restore(c, Math.max(places[i]!, 0)));
          try {
            await api("/api/undo", { method: "POST", body: res.undo });
            say(res.done.length === 1 ? "Ha vuelto a su sitio" : "Han vuelto a su sitio");
          } catch (err) {
            say(`No se ha podido deshacer: ${(err as Error).message}`, true);
            list.reload();
          }
        };
        const n = res.done.length;
        const action8 = res.undo ? { label: "Deshacer", run: () => void undo() } : undefined;
        if (failed.length) say(`No se ${failed.length === 1 ? "ha" : "han"} podido ${BATCH_VERBS[action]} ${n ? `${failed.length} de ${picked.length}` : amount(failed.length)}: ${res.failed[0]!.error}`, true, action8, 8000);
        else if (action === "trash") say(`${amount(n)} a Elementos eliminados`, false, action8, 8000);
        else if (action === "archive") say(`${amount(n)} archivad${ending(n)}`, false, action8, 8000);
        else if (to) say(`${amount(n)} movid${ending(n)} a «${to.name}»`, false, action8, 8000);
        void refresh(true);
      } catch (e) {
        for (const h of held.values()) h.cancel();
        say(`No se han podido ${BATCH_VERBS[action]}: ${(e as Error).message}`, true);
        list.reload();
      } finally {
        pending.current--;
      }
    },
    [list, route, go, say, refresh, selection],
  );
  const moveMany = useCallback((picked: ConversationSummary[]) => {
    const [first] = picked;
    if (first) setMoving({ id: first.id, account: first.account, folder: picked.every((c) => c.folder === first.folder) ? first.folder : "", many: picked });
  }, []);

  // «Posponer»: la conversación, mientras se elige la hora (con la que tenía, si ya estaba pospuesta).
  const [snoozing, setSnoozing] = useState<{ id: string; snoozedUntil: string | null } | null>(null);

  /** Pospone la conversación (sale de la bandeja enseguida, como al archivar) o, con null, la devuelve a ella. */
  const snooze = useCallback(
    async (id: string, at: Date | null, before: string | null) => {
      const set = (value: string | null) => api(`/api/messages/${encodeURIComponent(id)}/snoozed`, { method: "POST", body: { at: value } });
      const i = list.items.findIndex((m) => matchesConversation(m, id));
      const item = list.items[i];
      const leaves = !route.q && (at ? route.view === "inbox" : route.view === "snoozed");
      const held = leaves ? list.hold(id) : undefined;
      if (leaves) {
        const next = list.items[i + 1] ?? list.items[i - 1];
        const wasOpen = item ? matchesConversation(item, route.m) : route.m === id;
        if (wasOpen) go({ ...route, m: matchMedia("(min-width: 761px)").matches ? next?.id : undefined }, true);
      }
      const undo = async () => {
        setToast(null);
        held?.cancel();
        if (item && leaves) list.restore(item, Math.max(i, 0));
        try {
          await set(before);
          say(before ? `Vuelve ${when(new Date(before))}` : "Ha vuelto a la bandeja");
        } catch (err) {
          say(`No se ha podido deshacer: ${(err as Error).message}`, true);
        }
        void refresh(true);
      };
      try {
        await set(at ? at.toISOString() : null);
        held?.done();
        say(at ? `Pospuesta: vuelve ${when(at)}` : "Ha vuelto a la bandeja", false, { label: "Deshacer", run: () => void undo() }, 8000);
        void refresh(true);
      } catch (e) {
        held?.cancel();
        say(`No se ha podido ${at ? "posponer" : "devolver a la bandeja"}: ${(e as Error).message}`, true);
        list.reload();
      }
    },
    [list, route, go, say, refresh],
  );

  // Deslizar desde el borde izquierdo abre el menú (o, con un correo abierto en el móvil, vuelve a la lista);
  // deslizar hacia la izquierda con el menú abierto lo cierra.
  useEffect(() => {
    let start: { x: number; y: number; edge: boolean } | null = null;
    const narrow = () => matchMedia("(max-width: 1099px)").matches;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      start = t && narrow() && !routeRef.current.c && (navOpen || t.clientX < 28) ? { x: t.clientX, y: t.clientY, edge: !navOpen } : null;
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) start = null;
      else if (start.edge && dx > 50) {
        start = null;
        if (route.m && matchMedia("(max-width: 760px)").matches) go({ ...route, m: undefined });
        else setNavOpen(true);
      } else if (!start.edge && dx < -50) {
        start = null;
        setNavOpen(false);
      }
    };
    const onEnd = () => (start = null);
    addEventListener("touchstart", onStart, { passive: true });
    addEventListener("touchmove", onMove, { passive: true });
    addEventListener("touchend", onEnd, { passive: true });
    return () => {
      removeEventListener("touchstart", onStart);
      removeEventListener("touchmove", onMove);
      removeEventListener("touchend", onEnd);
    };
  }, [navOpen, setNavOpen, route, go]);

  useEffect(() => {
    document.title = route.page === "settings" ? "Ajustes · Carta" : `${heading} · Carta`;
  }, [route.page, heading]);

  // Atajos de teclado (Ajustes › Atajos). Escape vuelve siempre a la lista.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.defaultPrevented || target.closest?.("input, textarea, select, [contenteditable], dialog, [role=menu]") || document.querySelector("dialog[open]")) return;
      if (route.page !== "mail" || route.c) return;
      const id = e.key === "Escape" ? "back" : shortcutFor(e, loadShortcuts(), (x) => x !== "send");
      if (!id) return;
      // Siempre: al abrir el editor, la propia tecla no debe escribirse en él.
      e.preventDefault();
      // Con la tecla mantenida solo se avanza por la lista: que no se vayan borrando una tras otra.
      if (e.repeat && id !== "next" && id !== "prev") return;
      const i = list.items.findIndex((m) => matchesConversation(m, route.m));
      const item = list.items[i];
      const isDraft = !!item?.draft || route.view === "drafts";
      // Con varias elegidas, los atajos son para ellas; los que son de una sola no hacen nada.
      if (selection.active) {
        if (id === "back") return selection.clear();
        if ((id === "trash" || id === "archive") && !unavailable.includes(id)) return void batch(id, selection.items);
        if (id === "move" && canMoveTogether(selection.items, route)) return moveMany(selection.items);
        if (!["next", "prev", "select", "search", "compose"].includes(id)) return;
      }
      // Se responde al último correo del hilo que no sea un borrador, como los botones del lector.
      const answer = (mode: "reply" | "replyall" | "forward") => {
        const to = item ? (item.messages ? item.messages.find((m) => !m.draft)?.id : item.draft ? undefined : item.id) : route.m;
        if (to) compose(`${mode}:${to}`);
      };
      switch (id) {
        case "next":
        case "prev": {
          const next = list.items[id === "next" ? i + 1 : Math.max(i - 1, 0)];
          if (next) {
            onSelectMessage(next.messages?.[0]?.id ?? next.id, false);
            go({ ...route, m: next.id }, true);
          }
          break;
        }
        case "back":
          if (route.m) go({ ...route, m: undefined });
          break;
        case "select":
          if (item) selection.toggle(item);
          break;
        case "search":
          document.querySelector<HTMLInputElement>(".search input")?.focus();
          break;
        case "compose":
          compose("new");
          break;
        case "reply":
          answer("reply");
          break;
        case "replyAll":
          answer("replyall");
          break;
        case "forward":
          answer("forward");
          break;
        case "trash":
        case "archive":
          if (item && !unavailable.includes(id)) void removeTo(item.id, id);
          break;
        case "snooze":
          if (item && (inInbox(accounts, item) || item.messages?.some((m) => inInbox(accounts, { ...m, account: item.account })))) setSnoozing(item);
          break;
        case "move":
          if (item && !isDraft) setMoving(item);
          break;
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [route, list.items, go, compose, removeTo, onSelectMessage, unavailable, accounts, selection, batch, moveMany]);

  const movingAccount = accounts.find((a) => a.id === moving?.account);
  const newFolderAccount = accounts.find((a) => a.id === newFolderIn);
  const deletingAccount = accounts.find((a) => a.id === deleting?.account);

  async function loadOlder() {
    try {
      const r = await list.loadOlder();
      void refresh();
      const failed = r.failed.map((f) => accountLabel(accounts.find((a) => a.id === f.account) ?? { address: f.account }));
      if (failed.length) say(`No se han podido traer correos de ${failed.join(", ")}: ${r.failed[0]!.error}`, true);
      else if (!r.loaded && !r.more) say("No hay más correos en el servidor");
      else say(r.loaded === 1 ? "1 correo más" : `${r.loaded} correos más`);
    } catch (e) {
      say(`No se han podido traer correos: ${(e as Error).message}`, true);
    }
  }

  return (
    <div className="frame">
      <UpdateBanner {...updates} />
      <div className={`shell ${route.page === "settings" || route.page === "tracking" ? "settings-open" : ""} ${route.m || route.c ? "has-message" : ""} ${navOpen ? "nav-open" : ""}`}>
        <Sidebar data={data} version={updates.info} route={route} go={go} onSync={() => void syncNow()} onClose={() => setNavOpen(false)} onCompose={() => compose("new")} onNewFolder={setNewFolderIn} onDeleteFolder={(account, path) => setDeleting({ account, path })} />
        <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
        {route.page === "settings" ? (
          <Settings route={route} go={go} mailboxes={data} onChanged={() => void refresh()} onLogout={onLogout} onMenu={() => setNavOpen(true)} theme={theme} setTheme={setTheme} updates={updates} />
        ) : route.page === "tracking" ? (
          <TrackingPage accounts={accounts} version={version} go={go} onMenu={() => setNavOpen(true)} />
        ) : route.page === "scheduled" ? (
          <>
            <ScheduledList accounts={accounts} version={version} onMenu={() => setNavOpen(true)} onEdit={editScheduled} say={say} />
            <section className="reader-pane empty" aria-hidden="true" />
          </>
        ) : (
          <>
            <MessageList
              route={route}
              go={go}
              title={heading}
              accounts={accounts}
              {...list}
              filters={filters}
              setFilters={setFilters}
              onMenu={() => setNavOpen(true)}
              onLoadOlder={loadOlder}
              onRemove={removeTo}
              onMove={setMoving}
              onSnooze={setSnoozing}
              unavailable={unavailable}
              selection={selection}
              onBatch={(action) => void batch(action, selection.items)}
              onMoveMany={canMoveTogether(selection.items, route) ? () => moveMany(selection.items) : undefined}
              onCompose={() => compose("new")}
              activeMessage={activeMessage ?? route.m}
              onSelectMessage={onSelectMessage}
            />
            {route.c ? (
              <Composer key={composeSession.current.key} spec={route.c} defaultAccount={route.account} accounts={accounts} tracking={data?.tracking} restore={restore} onClose={closeCompose} onSend={onSend} onDraftSaved={onDraftSaved} say={say} />
            ) : (
              <Reader
                route={route}
                go={go}
                accounts={accounts}
                version={version}
                change={list.change}
                remove={list.remove}
                reload={list.reload}
                onRemove={removeTo}
                onMove={setMoving}
                onSnooze={setSnoozing}
                onUnsnooze={(id) => snooze(id, null, list.items.find((c) => matchesConversation(c, id))?.snoozedUntil ?? null)}
                onCompose={compose}
                onSendDraft={onSendDraft}
                pendingDrafts={pendingDrafts}
                twb={twb}
                twbActions={twbActions}
                say={say}
                jump={jump}
                onActiveChange={setActiveMessage}
              />
            )}
          </>
        )}
        {moving && movingAccount && (
          <MoveDialog
            account={movingAccount}
            current={movingAccount.gmail ? (route.account === moving.account ? route.label : undefined) : moving.folder}
            onClose={() => setMoving(null)}
            onCreated={() => void refresh()}
            onPick={(to) => {
              setMoving(null);
              void (moving.many ? batch("move", moving.many, to) : removeTo(moving.id, "move", to));
            }}
          />
        )}
        {snoozing && (
          <ScheduleDialog
            title={snoozing.snoozedUntil ? "Cambiar la hora a la que vuelve" : "Posponer hasta…"}
            submit="Posponer"
            initial={snoozing.snoozedUntil ? new Date(snoozing.snoozedUntil) : undefined}
            onClose={() => setSnoozing(null)}
            onPick={(at) => {
              setSnoozing(null);
              void snooze(snoozing.id, at, snoozing.snoozedUntil);
            }}
            extra={
              snoozing.snoozedUntil
                ? {
                    label: "Devolver ya",
                    run: () => {
                      setSnoozing(null);
                      void snooze(snoozing.id, null, snoozing.snoozedUntil);
                    },
                  }
                : undefined
            }
          />
        )}
        {deleting && deletingAccount && (
          <DeleteFolderDialog
            account={deletingAccount}
            path={deleting.path}
            onClose={() => setDeleting(null)}
            onDeleted={(moved) => {
              const { account, path } = deleting;
              setDeleting(null);
              const cur = routeRef.current;
              if (cur.account === account && (cur.folder === path || cur.label === path)) go({ page: "mail", view: "inbox", account }, true);
              void refresh(true);
              say(`${deletingAccount.gmail ? "Etiqueta borrada" : "Carpeta borrada"}: «${path}»${moved ? ` · ${moved === 1 ? "1 correo" : `${moved} correos`} a ${deletingAccount.gmail ? "la bandeja de entrada" : "Elementos eliminados"}` : ""}`);
            }}
          />
        )}
        {newFolderAccount && (
          <NewFolderDialog
            account={newFolderAccount}
            onClose={() => setNewFolderIn(null)}
            onCreated={(path, name) => {
              setNewFolderIn(null);
              void refresh();
              say(`${newFolderAccount.gmail ? "Etiqueta creada" : "Carpeta creada"}: «${name}»`);
              go({ page: "mail", account: newFolderAccount.id, ...(newFolderAccount.gmail ? { label: path } : { folder: path }) });
            }}
          />
        )}
        <TooltipLayer />
        <div className="toast-stack">
          {outbox.map((e) => (
            <div key={e.id} className="toast" role="status">
              <span>{e.left > 0 ? `Se envía en ${e.left} s` : "Enviando…"}</span>
              {e.undo && (
                <button className="toast-action" onClick={e.undo}>
                  Deshacer
                </button>
              )}
            </div>
          ))}
          {toast && (
            <div className={`toast ${toast.error ? "error" : ""}`} role={toast.error ? "alert" : "status"}>
              <span>{toast.text}</span>
              {toast.action && (
                <button className="toast-action" onClick={toast.action.run}>
                  {toast.action.label}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
