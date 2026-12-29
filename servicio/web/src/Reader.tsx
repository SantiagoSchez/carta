import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, partUrl, pgpAttachmentUrl, type Address, type FullMessage, type MailboxAccount, type MessageDetail, type PgpReadResult } from "./api";
import { EmlDialog } from "./EmlDialog";
import { accountColor, avatarColor, bytes, initials, longDate, shortDate, who } from "./format";
import type { ConversationChange, Hold } from "./held";
import { Icon } from "./Icon";
import { MailFrame, PlainText, prepareHtml } from "./MailFrame";
import { accountLabel, inInbox, isSpecial } from "./names";
import { printMessages } from "./print";
import type { Route } from "./route";
import { when } from "./schedule";
import { ActionButtons, type TwbAction } from "./TwbActions";
import { TwbDialog } from "./TwbDialog";

interface Props {
  route: Route;
  go: (r: Route, replace?: boolean) => void;
  accounts: MailboxAccount[];
  /** Sube cuando cambian los correos (SSE/sync): refresca en silencio la conversación abierta. */
  version: number;
  change: (id: string, values: ConversationChange) => Hold;
  remove: (id: string) => void;
  reload: () => void;
  onRemove: (id: string, kind: "trash" | "archive" | "junk" | "not-junk") => Promise<void>;
  /** Abre «Mover a…» para la conversación. */
  onMove: (c: { id: string; account: string; folder: string }) => void;
  /** Abre «Posponer» para la conversación. */
  onSnooze: (c: { id: string; snoozedUntil: string | null }) => void;
  /** La devuelve ya a la bandeja de entrada. */
  onUnsnooze: (id: string) => Promise<void>;
  /** Abre el editor: «reply:<id>», «replyall:<id>», «forward:<id>», «draft:<id>». */
  onCompose: (spec: string) => void;
  /** Envía un borrador directamente, sin abrir el editor. */
  onSendDraft: (msg: FullMessage, opts: { removeFromList: boolean; fallbackId?: string }) => void;
  /** Borradores que ya están en la bandeja de salida (esperando o saliendo). */
  pendingDrafts: ReadonlySet<string>;
  /** La dirección de twb para el navegador, si hay token: se ofrece «Abrir en twb». */
  twb: string | null;
  /** Los botones de twb de Ajustes, que lanzan su tarea sin preguntar. */
  twbActions: TwbAction[];
  say: (text: string, error?: boolean, action?: undefined, ms?: number) => void;
  /** Salto explícito desde la lista: al pulsar el hilo va al último correo; al pulsar un hijo concreto va a ese hijo. */
  jump?: { id: string; explicit: boolean; seq: number } | null;
  /** Avisa a la lista de qué mensaje del hilo está a la vista al hacer scroll en el lector. */
  onActiveChange?: (id: string) => void;
}

const enc = encodeURIComponent;

export function Reader({ route, go, accounts, version, change, remove, reload, onRemove, onMove, onSnooze, onUnsnooze, onCompose, onSendDraft, pendingDrafts, twb, twbActions, say, jump, onActiveChange }: Props) {
  const id = route.m;
  const paneRef = useRef<HTMLElement>(null);
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // En pantalla, del más reciente al más antiguo (el servidor los da por fecha, del primero al último).
  const ordered = useMemo(() => (detail ? [...detail.conversation].reverse() : []), [detail]);
  const orderedRef = useRef<FullMessage[]>([]);
  orderedRef.current = ordered;
  const [notice, setNotice] = useState<string | null>(null);
  const [twbFor, setTwbFor] = useState<FullMessage | null>(null);
  const [emlFor, setEmlFor] = useState<Pick<FullMessage, "id" | "subject"> | null>(null);

  const GAP = 8;
  const SLACK = 24;
  // Bloqueo temporal del scroll-spy tras un salto programático (clic en un hijo del hilo o botones ↑/↓),
  // para que el scroll suave o una tarjeta corta al final no pisen la selección hasta que el usuario mueva el scroll.
  const scrollLock = useRef<{ until: number; settledTop: number | null } | null>(null);
  const lastReported = useRef<string | undefined>(undefined);
  const lockAt = useCallback(
    (msgId: string, animated: boolean) => {
      const top = paneRef.current?.scrollTop ?? 0;
      scrollLock.current = animated ? { until: performance.now() + 750, settledTop: null } : { until: 0, settledTop: top };
      lastReported.current = msgId;
      onActiveChange?.(msgId);
    },
    [onActiveChange],
  );
  const scrollToMessage = useCallback(
    (msgId: string, smooth: boolean) => {
      lockAt(msgId, true);
      requestAnimationFrame(() => {
        const bar = document.querySelector(".reader-toolbar")?.getBoundingClientRect().bottom ?? 0;
        const card = document.getElementById(`m-${msgId}`);
        if (!card) return;
        card.style.scrollMarginTop = `${Math.max(bar, 0) + GAP}px`;
        const far = Math.abs(card.getBoundingClientRect().top - bar) > innerHeight * 2;
        const useSmooth = smooth && !far;
        card.scrollIntoView({ block: "start", behavior: useSmooth ? "smooth" : "auto" });
        if (!useSmooth) {
          requestAnimationFrame(() => {
            if (scrollLock.current) scrollLock.current = { until: 0, settledTop: paneRef.current?.scrollTop ?? 0 };
          });
        }
      });
    },
    [lockAt],
  );

  const seenVersion = useRef(version);
  const detailRef = useRef<MessageDetail | null>(null);
  detailRef.current = detail;
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  useEffect(() => {
    const sameThread = !!id && !!detailRef.current?.conversation.some((m) => m.id === id);
    if (!sameThread) {
      setDetail(null);
      scrollLock.current = null;
    }
    setError(null);
    setNotice(null);
    seenVersion.current = version;
    if (!id) return;
    let cancelled = false;
    api<MessageDetail>(`/api/messages/${enc(id)}`)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        // Como Outlook: el más reciente arriba y abierto, además de cualquier borrador del hilo y el hijo elegido si se pulsó uno concreto.
        const latest = d.conversation[d.conversation.length - 1];
        if (!sameThread) {
          const pendingJump = jumpRef.current;
          const explicitTarget =
            pendingJump?.explicit && d.conversation.some((m) => m.id === pendingJump.id) ? pendingJump.id : null;
          const focusId = explicitTarget ?? latest?.id ?? d.id;
          const opened = new Set<string>([d.id, focusId]);
          if (latest) opened.add(latest.id);
          for (const m of d.conversation) if (m.draft) opened.add(m.id);
          setOpen(opened);
          lastReported.current = focusId;
          onActiveChange?.(focusId);
          if (explicitTarget && latest && explicitTarget !== latest.id) {
            requestAnimationFrame(() => scrollToMessage(explicitTarget, false));
          } else if (paneRef.current) {
            paneRef.current.scrollTop = 0;
          }
        }
        if (d.conversation.some((m) => m.unread)) {
          const pending = change(d.id, { unread: false, unreadCount: 0 });
          api(`/api/messages/${enc(d.id)}/seen`, { method: "POST", body: { seen: true, thread: true } }).then(pending.done, pending.cancel);
        }
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, change]);

  // Al pulsar un mensaje concreto del hilo ya abierto (o volver a pulsar el hilo para subir al último correo).
  const prevJumpSeq = useRef(jump?.seq);
  useEffect(() => {
    if (!jump || jump.seq === prevJumpSeq.current) return;
    prevJumpSeq.current = jump.seq;
    const cur = detailRef.current;
    if (!cur || !cur.conversation.some((m) => m.id === jump.id)) return;
    setOpen((prev) => (prev.has(jump.id) ? prev : new Set(prev).add(jump.id)));
    const topId = orderedRef.current[0]?.id;
    if (jump.id === topId && paneRef.current) {
      const alreadyAtTop = paneRef.current.scrollTop <= 2;
      lockAt(jump.id, !alreadyAtTop);
      if (!alreadyAtTop) paneRef.current.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      scrollToMessage(jump.id, true);
    }
  }, [jump, lockAt, scrollToMessage]);

  // Cuando llegan cambios mientras el hilo está abierto (p. ej. un borrador recién guardado o un correo nuevo),
  // se refresca en segundo plano sin borrar lo que se está leyendo.
  useEffect(() => {
    if (!id || version === seenVersion.current) return;
    seenVersion.current = version;
    let cancelled = false;
    api<MessageDetail>(`/api/messages/${enc(id)}`)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        setOpen((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const m of d.conversation) {
            if (m.draft && !next.has(m.id)) {
              next.add(m.id);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  // Anterior y siguiente: el correo actual es el último cuyo principio ha llegado a la barra. Al saltar, el correo
  // se deja justo debajo de la barra (GAP) y se reconoce con un margen mayor (SLACK), para que el siguiente toque
  // parta de él. Mientras la página va hacia el destino se cuenta desde el destino, hasta que llega o hasta que se
  // toca la pantalla o la rueda (que es que se quiere ir a otro sitio).
  const heading = useRef<{ index: number; until: number } | null>(null);
  const [edge, setEdge] = useState({ first: true, last: false });
  const where = useCallback(() => {
    const bar = document.querySelector(".reader-toolbar")?.getBoundingClientRect().bottom ?? 0;
    const cards = [...document.querySelectorAll<HTMLElement>(".conversation .message-card")];
    // -1: aún se está por encima del primer correo (en el asunto).
    let current = -1;
    cards.forEach((c, i) => {
      if (c.getBoundingClientRect().top <= bar + SLACK) current = i;
    });
    // Al final del todo, los últimos correos cortos no pueden subir hasta la barra: cuenta el último que se ve.
    const scroller = scrollerOf(cards[0]);
    if (scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
      cards.forEach((c, i) => {
        if (c.getBoundingClientRect().top < innerHeight - 40) current = Math.max(current, i);
      });
    }
    const h = heading.current;
    if (h) {
      const top = cards[h.index]?.getBoundingClientRect().top;
      const reached = top !== undefined && Math.abs(top - (bar + GAP)) < SLACK;
      if (reached || performance.now() > h.until || !cards[h.index]) heading.current = null;
      else current = h.index;
    }
    const atTop = current < 0 || (cards[current]?.getBoundingClientRect().top ?? 0) >= bar - SLACK;
    return { cards, current, bar, atTop };
  }, []);
  const updateEdges = useCallback(() => {
    const { cards, current, atTop } = where();
    const first = current <= 0 && atTop;
    const last = current >= cards.length - 1;
    setEdge((prev) => (prev.first === first && prev.last === last ? prev : { first, last }));
  }, [where]);
  useEffect(() => {
    if (!detail || detail.conversation.length < 2) return;
    updateEdges();
    const interrupt = () => (heading.current = null);
    addEventListener("touchstart", interrupt, { passive: true });
    addEventListener("wheel", interrupt, { passive: true });
    addEventListener("scroll", updateEdges, { capture: true, passive: true });
    // Plegar, desplegar o que cargue un correo cambia las posiciones sin que haya scroll.
    const conv = document.querySelector(".conversation");
    const ro = new ResizeObserver(updateEdges);
    if (conv) ro.observe(conv);
    return () => {
      removeEventListener("scroll", updateEdges, { capture: true });
      removeEventListener("touchstart", interrupt);
      removeEventListener("wheel", interrupt);
      ro.disconnect();
    };
  }, [detail, updateEdges]);
  // Al hacer scroll en el cuerpo del hilo, resalta en la lista el correo que se está leyendo en cada momento.
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || !detail || detail.conversation.length < 2 || !onActiveChange) return;
    let raf = 0;
    const syncActive = () => {
      raf = 0;
      const list = orderedRef.current;
      if (list.length < 2) return;
      let idx = 0;
      if (pane.scrollTop <= 4) {
        idx = 0;
      } else if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) {
        idx = list.length - 1;
      } else {
        const bar = pane.querySelector(".reader-toolbar")?.getBoundingClientRect().bottom ?? 0;
        const paneBottom = pane.getBoundingClientRect().bottom;
        const probeY = bar + Math.min(110, Math.max(paneBottom - bar, 100) * 0.22);
        const cards = pane.querySelectorAll<HTMLElement>(".conversation .message-card");
        cards.forEach((c, i) => {
          if (c.getBoundingClientRect().top <= probeY) idx = i;
        });
      }
      const active = list[idx]?.id;
      if (active && active !== lastReported.current) {
        lastReported.current = active;
        onActiveChange(active);
      }
    };
    const onScroll = () => {
      const lock = scrollLock.current;
      if (lock) {
        if (performance.now() < lock.until) return;
        if (lock.settledTop === null) {
          lock.settledTop = pane.scrollTop;
          return;
        }
        if (Math.abs(pane.scrollTop - lock.settledTop) <= 8) return;
        scrollLock.current = null;
      }
      if (!raf) raf = requestAnimationFrame(syncActive);
    };
    const onScrollEnd = () => {
      if (scrollLock.current) scrollLock.current = { until: 0, settledTop: pane.scrollTop };
    };
    const unlock = () => {
      if (scrollLock.current) scrollLock.current = null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "PageDown" || e.key === "PageUp" || e.key === "Home" || e.key === "End" || e.key === " ") {
        unlock();
      }
    };
    pane.addEventListener("scroll", onScroll, { passive: true });
    pane.addEventListener("scrollend", onScrollEnd, { passive: true });
    pane.addEventListener("wheel", unlock, { passive: true });
    pane.addEventListener("touchstart", unlock, { passive: true });
    addEventListener("keydown", onKey);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      pane.removeEventListener("scroll", onScroll);
      pane.removeEventListener("scrollend", onScrollEnd);
      pane.removeEventListener("wheel", unlock);
      pane.removeEventListener("touchstart", unlock);
      removeEventListener("keydown", onKey);
    };
  }, [detail, onActiveChange]);

  const step = (dir: 1 | -1) => {
    if (!detail) return;
    const { current, atTop } = where();
    // Hacia arriba, si se está a mitad de un correo, primero se va a su principio.
    goTo(dir < 0 && !atTop ? current : current + dir);
  };
  /** Lleva al correo `target` del hilo (0, el de arriba: el más reciente), y lo despliega si estaba plegado. */
  const goTo = (target: number) => {
    if (!detail) return;
    const { cards, bar } = where();
    const msg = ordered[target];
    if (!cards[target] || !msg) return;
    heading.current = { index: target, until: performance.now() + 3000 };
    lockAt(msg.id, true);
    if (!open.has(msg.id)) setOpen((prev) => new Set(prev).add(msg.id));
    requestAnimationFrame(() => {
      const card = document.getElementById(`m-${msg.id}`);
      if (!card) return;
      card.style.scrollMarginTop = `${Math.max(bar, 0) + GAP}px`;
      // Lejos, de golpe: un desplazamiento suave de varias pantallas tarda y marea.
      const far = Math.abs(card.getBoundingClientRect().top - bar) > innerHeight * 2;
      card.scrollIntoView({ block: "start", behavior: far ? "auto" : "smooth" });
      if (far) {
        requestAnimationFrame(() => {
          if (scrollLock.current) scrollLock.current = { until: 0, settledTop: paneRef.current?.scrollTop ?? 0 };
        });
      }
      window.setTimeout(updateEdges, far ? 50 : 600);
    });
  };

  if (!id) {
    return (
      <section className="reader-pane empty" aria-label="Lectura">
        <p>Elige una conversación de la lista para leerla.</p>
      </section>
    );
  }

  const account = accounts.find((a) => a.id === detail?.account);
  const inJunk = detail ? isSpecial(accounts, detail.account, detail.folder, "\\Junk") : false;
  const inTrash = detail ? isSpecial(accounts, detail.account, detail.folder, "\\Trash") : false;
  const inArchive = detail ? isSpecial(accounts, detail.account, detail.folder, "\\Archive") : false;
  const inSent = detail ? isSpecial(accounts, detail.account, detail.folder, "\\Sent") || (detail.labels.includes("\\Sent") && !detail.labels.includes("\\Inbox")) : false;
  const inDrafts = detail ? detail.draft || isSpecial(accounts, detail.account, detail.folder, "\\Drafts") : false;
  const canSnooze = !!detail?.conversation.some((m) => inInbox(accounts, m));
  const close = () => go({ ...route, m: undefined });

  async function act(label: string, fn: () => Promise<void>) {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice(`${label}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const markUnread = () =>
    act("No se ha podido marcar", async () => {
      if (!detail) return;
      await api(`/api/messages/${enc(detail.id)}/seen`, { method: "POST", body: { seen: false } });
      change(detail.id, { unread: true }).done();
      close();
    });
  const toggleFlag = () =>
    act("No se ha podido marcar", async () => {
      if (!detail) return;
      const flagged = !detail.flagged;
      await api(`/api/messages/${enc(detail.id)}/flagged`, { method: "POST", body: { flagged } });
      setDetail({ ...detail, flagged });
      change(detail.id, { flagged }).done();
    });
  const togglePin = () =>
    act("No se ha podido fijar", async () => {
      if (!detail) return;
      const pinned = !detail.pinned;
      await api(`/api/messages/${enc(detail.id)}/pinned`, { method: "POST", body: { pinned } });
      setDetail({ ...detail, pinned });
      change(detail.id, { pinned }).done();
      reload();
    });
  const deleteDraft = (m: FullMessage) =>
    act("No se ha podido borrar", async () => {
      if (!confirm(`¿Borrar el borrador «${m.subject || "(sin asunto)"}»?`)) return;
      await api(`/api/messages/${enc(m.id)}`, { method: "DELETE" });
      if (m.id === detail?.id) {
        remove(m.id);
        close();
      } else if (detail) setDetail({ ...detail, conversation: detail.conversation.filter((x) => x.id !== m.id) });
    });
  const sendDraft = (m: FullMessage) => {
    if (!detail) return;
    const fallback = [...detail.conversation].reverse().find((x) => x.id !== m.id);
    const inDraftsView = route.view === "drafts" || isSpecial(accounts, route.account, route.folder, "\\Drafts");
    const removeFromList = detail.conversation.length === 1 || (inDraftsView && m.id === detail.id);
    onSendDraft(m, { removeFromList, fallbackId: fallback?.id });
  };

  const print = (messages: FullMessage[]) => {
    if (!detail) return;
    printMessages(detail.subject, messages).catch((e: Error) => setNotice(e.message));
  };

  const currentMessage = (): FullMessage | null => {
    if (!detail) return null;
    if (detail.conversation.length <= 1) return detail.conversation[0] ?? detail;
    return detail.conversation.find((m) => m.id === lastReported.current) ?? ordered[0] ?? detail;
  };

  return (
    <section className="reader-pane" ref={paneRef} aria-label="Lectura" style={{ "--acc": accountColor(account?.color) } as React.CSSProperties}>
      <div className="reader-toolbar reader-rows">
        {/* Primera fila: las acciones sobre el correo (iconos) a la izquierda y responder y reenviar a la derecha;
            segunda, lo de twb. */}
        <div className="toolbar-row">
          <button className="icon-button only-narrow" onClick={close} aria-label="Volver a la lista">
            <Icon name="back" />
          </button>
          {detail && (
            <>
              <button className="tool secondary-tool" title="Marcar como no leído" onClick={markUnread} disabled={busy}>
                <Icon name="mailUnread" />
                <span>Marcar como no leído</span>
              </button>
              <button className={`tool secondary-tool ${detail.flagged ? "on-flag" : ""}`} title={detail.flagged ? "Quitar la marca" : "Marcar"} onClick={toggleFlag} disabled={busy} aria-pressed={detail.flagged}>
                <Icon name="flag" filled={detail.flagged} />
                <span>{detail.flagged ? "Marcado" : "Marcar"}</span>
              </button>
              <button className={`tool secondary-tool ${detail.pinned ? "on" : ""}`} title={detail.pinned ? "Desfijar" : "Fijar"} onClick={togglePin} disabled={busy} aria-pressed={detail.pinned}>
                <Icon name="pin" filled={detail.pinned} />
                <span>{detail.pinned ? "Fijada" : "Fijar"}</span>
              </button>
              {!inArchive && !inJunk && (
                <button className="tool secondary-tool" title="Archivar" onClick={() => void onRemove(detail.id, "archive")} disabled={busy}>
                  <Icon name="archive" />
                  <span>Archivar</span>
                </button>
              )}
              {canSnooze && (
                <button className={`tool secondary-tool ${detail.snoozedUntil ? "on" : ""}`} title={detail.snoozedUntil ? "Cambiar la hora" : "Posponer"} onClick={() => onSnooze(detail)} disabled={busy}>
                  <Icon name="clock" />
                  <span>{detail.snoozedUntil ? "Pospuesta" : "Posponer"}</span>
                </button>
              )}
              {!inDrafts && (
                <button className="tool secondary-tool" title="Mover a…" onClick={() => onMove(detail)} disabled={busy}>
                  <Icon name="move" />
                  <span>Mover a…</span>
                </button>
              )}
              {inJunk ? (
                <button className="tool secondary-tool" title="Es correo deseado (mover a la bandeja de entrada)" onClick={() => void onRemove(detail.id, "not-junk")} disabled={busy}>
                  <Icon name="inbox" />
                  <span>Es correo deseado</span>
                </button>
              ) : (
                !inTrash &&
                !inSent &&
                !inDrafts && (
                  <button className="tool secondary-tool" title="Marcar como correo no deseado" onClick={() => void onRemove(detail.id, "junk")} disabled={busy}>
                    <Icon name="junk" />
                    <span>Correo no deseado</span>
                  </button>
                )
              )}
              {!inTrash && (
                <button className="tool secondary-tool" title="Eliminar" onClick={() => void onRemove(detail.id, "trash")} disabled={busy}>
                  <Icon name="trash" />
                  <span>Eliminar</span>
                </button>
              )}
              <button className="tool secondary-tool" onClick={() => print(detail.conversation)} title={detail.conversation.length > 1 ? "Imprimir la conversación entera" : "Imprimir el correo"}>
                <Icon name="print" />
                <span>Imprimir</span>
              </button>
              <button
                className="tool secondary-tool"
                onClick={() => {
                  const msg = currentMessage();
                  if (msg) setEmlFor(msg);
                }}
                title="Ver y descargar .eml"
              >
                <Icon name="download" />
                <span>Ver .eml</span>
              </button>
              {detail.conversation.length > 1 && (
                <span className="thread-nav">
                  <button className="icon-button end" onClick={() => goTo(0)} disabled={edge.first} aria-label="Ir al correo más reciente del hilo" title="Ir al más reciente">
                    <Icon name="upEnd" />
                  </button>
                  <button className="icon-button" onClick={() => step(-1)} disabled={edge.first} aria-label="Correo anterior del hilo (más reciente)" title="Anterior (más reciente)">
                    <Icon name="up" />
                  </button>
                  <button className="icon-button" onClick={() => step(1)} disabled={edge.last} aria-label="Correo siguiente del hilo (más antiguo)" title="Siguiente (más antiguo)">
                    <Icon name="down" />
                  </button>
                  <button className="icon-button end" onClick={() => goTo(ordered.length - 1)} disabled={edge.last} aria-label="Ir al correo más antiguo del hilo" title="Ir al más antiguo">
                    <Icon name="downEnd" />
                  </button>
                </span>
              )}
              {(() => {
                // Desde la barra se puede editar un borrador del hilo y responder al último correo que no es borrador.
                const draftMsg = [...detail.conversation].reverse().find((m) => m.draft);
                const last = [...detail.conversation].reverse().find((m) => !m.draft);
                if (!draftMsg && !last) return null;
                return (
                  <span className="reply-tools only-wide">
                    {draftMsg && (
                      <>
                        <button className="tool" title="Enviar borrador" disabled={busy || pendingDrafts.has(draftMsg.id)} onClick={() => sendDraft(draftMsg)}>
                          <Icon name="sent" />
                          <span>{pendingDrafts.has(draftMsg.id) ? "Enviando…" : "Enviar borrador"}</span>
                        </button>
                        <button className="tool" title="Editar borrador" disabled={busy || pendingDrafts.has(draftMsg.id)} onClick={() => onCompose(`draft:${draftMsg.id}`)}>
                          <Icon name="compose" />
                          <span>Editar borrador</span>
                        </button>
                      </>
                    )}
                    {last && (
                      <>
                        <button className="tool" title="Responder" onClick={() => onCompose(`reply:${last.id}`)}>
                          <Icon name="reply" />
                          <span>Responder</span>
                        </button>
                        <button className="tool" title="Responder a todos" onClick={() => onCompose(`replyall:${last.id}`)}>
                          <Icon name="replyAll" />
                          <span>Responder a todos</span>
                        </button>
                        <button className="tool" title="Reenviar" onClick={() => onCompose(`forward:${last.id}`)}>
                          <Icon name="forward" />
                          <span>Reenviar</span>
                        </button>
                      </>
                    )}
                  </span>
                );
              })()}
            </>
          )}
        </div>
        {detail && twb !== null && (() => {
          const targetMsg = [...detail.conversation].reverse().find((m) => !m.draft) ?? detail;
          return (
            <div className="toolbar-row twb-row">
              <button className="tool" title="Abrir en twb" onClick={() => setTwbFor(targetMsg)}>
                <Icon name="terminal" />
                <span>Abrir en twb</span>
              </button>
              <ActionButtons actions={twbActions} messageId={targetMsg.id} subject={detail.subject} say={say} />
            </div>
          );
        })()}
      </div>

      {error && <p className="reader-note error">{error}</p>}
      {notice && <p className="reader-note error" role="alert">{notice}</p>}
      {!detail && !error && <p className="reader-note">Abriendo…</p>}

      {detail && (
        <div className="conversation">
          <header className="conversation-head">
            <h2 className="message-subject">{detail.subject || "(sin asunto)"}</h2>
            {account && (
              <p className="conversation-account">
                <span className="account-dot" aria-hidden="true" />
                <span>
                  {accountLabel(account)}
                  {detail.conversation.length > 1 && <span className="muted">, {detail.conversation.length} correos</span>}
                </span>
              </p>
            )}
          </header>
          {canSnooze && detail.snoozedUntil && (
            <div className="junk-banner snoozed-banner" role="status">
              <Icon name="clock" size={18} />
              <p>Pospuesta: vuelve a la bandeja de entrada {when(new Date(detail.snoozedUntil))}, o antes si te responden.</p>
              <button className="secondary" disabled={busy} onClick={() => void onUnsnooze(detail.id)}>
                <Icon name="inbox" size={16} />
                <span>Devolver ya</span>
              </button>
            </div>
          )}
          {inJunk && (
            <div className="junk-banner" role="status">
              <Icon name="junk" size={18} />
              <p>Este correo está en Correo no deseado. Si confías en el remitente, muévelo a la bandeja de entrada para que los próximos lleguen allí.</p>
              <button className="secondary" disabled={busy} onClick={() => void onRemove(detail.id, "not-junk")}>
                <Icon name="inbox" size={16} />
                <span>Es correo deseado</span>
              </button>
            </div>
          )}
          {ordered.map((m) => (
            <MessageCard
              key={m.id}
              msg={m}
              onPrint={() => print([m])}
              onViewEml={() => setEmlFor(m)}
              onViewReaction={(id) => setEmlFor({ id, subject: m.subject })}
              onCompose={onCompose}
              open={open.has(m.id)}
              single={detail.conversation.length === 1}
              onToggle={() => {
                const opening = !open.has(m.id);
                setOpen((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  return next;
                });
                if (opening) lockAt(m.id, false);
              }}
              onDeleteDraft={() => deleteDraft(m)}
              onSendDraft={() => sendDraft(m)}
              sendingDraft={pendingDrafts.has(m.id)}
              onTrust={(req) => {
                void api<{ addresses: string[]; blocked: string[] }>("/api/remote-images", { method: "PUT", body: req }).then((r) => {
                  const allowed = new Set(r.addresses);
                  const blocked = new Set(r.blocked);
                  const evalFor = (addr: string | undefined) => {
                    if (!addr) return { remoteImages: false, remoteImagesRule: null, remoteImagesBlocked: false };
                    const a = addr.toLowerCase();
                    if (blocked.has(a)) return { remoteImages: false, remoteImagesRule: null, remoteImagesBlocked: true };
                    if (allowed.has(a)) return { remoteImages: true, remoteImagesRule: a, remoteImagesBlocked: false };
                    const at = a.lastIndexOf("@");
                    const dom = at > 0 ? `*@${a.slice(at + 1)}` : null;
                    if (dom && allowed.has(dom)) return { remoteImages: true, remoteImagesRule: dom, remoteImagesBlocked: false };
                    return { remoteImages: false, remoteImagesRule: null, remoteImagesBlocked: false };
                  };
                  setDetail((cur) =>
                    cur
                      ? {
                          ...cur,
                          conversation: cur.conversation.map((x) => ({ ...x, ...evalFor(x.from?.address) })),
                        }
                      : cur,
                  );
                });
              }}
            />
          ))}
        </div>
      )}
      {emlFor && <EmlDialog key={emlFor.id} msg={emlFor} onClose={() => setEmlFor(null)} />}
      {twbFor && twb !== null && (
        <TwbDialog
          key={twbFor.id}
          url={twb}
          messageId={twbFor.id}
          account={twbFor.account}
          subject={twbFor.subject}
          onClose={() => setTwbFor(null)}
          // Los avisos de twb son largos (máquina, espacio y ventana): más tiempo a la vista.
          say={(text, failed) => say(text, failed, undefined, 9000)}
        />
      )}
    </section>
  );
}

function ruleLabel(rule: string): string {
  return rule.startsWith("*@") ? rule.slice(2) : rule;
}

function MessageCard({ msg, open, single, onToggle, onDeleteDraft, onSendDraft, sendingDraft, onTrust, onPrint, onViewEml, onViewReaction, onCompose }: { msg: FullMessage; open: boolean; single: boolean; onToggle: () => void; onDeleteDraft: () => void; onSendDraft: () => void; sendingDraft: boolean; onTrust: (req: { address: string; allowed?: boolean; blocked?: boolean }) => void; onPrint: () => void; onViewEml: () => void; onViewReaction: (id: string) => void; onCompose: (spec: string) => void }) {
  const [showOnce, setShowOnce] = useState(false);
  useEffect(() => {
    setShowOnce(false);
  }, [msg.id]);
  const showRemote = msg.remoteImages || showOnce;
  const senderAddr = msg.from?.address.toLowerCase() ?? "";
  const senderDomain = senderAddr.includes("@") ? senderAddr.slice(senderAddr.lastIndexOf("@") + 1) : "";
  const [pgpState, setPgpState] = useState<{ busy: boolean; data: PgpReadResult | null; error: string | null }>({ busy: false, data: null, error: null });

  const loadPgp = useCallback(
    async (lookup = false) => {
      setPgpState((prev) => ({ ...prev, busy: true, error: null }));
      try {
        const data = await api<PgpReadResult>(`/api/messages/${enc(msg.id)}/pgp`, { method: "POST", body: { lookup } });
        setPgpState({ busy: false, data, error: null });
      } catch (e) {
        setPgpState({ busy: false, data: null, error: (e as Error).message });
      }
    },
    [msg.id],
  );

  useEffect(() => {
    if (!open || !msg.pgp) return;
    let cancelled = false;
    setPgpState({ busy: true, data: null, error: null });
    api<PgpReadResult>(`/api/messages/${enc(msg.id)}/pgp`, { method: "POST", body: { lookup: false } }).then(
      (data) => !cancelled && setPgpState({ busy: false, data, error: null }),
      (e: Error) => !cancelled && setPgpState({ busy: false, data: null, error: e.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, msg.id, msg.pgp]);

  const effectiveHtml = msg.pgp === "encrypted" ? (pgpState.data?.decrypted?.html ?? null) : msg.html;
  const effectiveText = msg.pgp === "encrypted" ? (pgpState.data?.decrypted?.text ?? "") : msg.text;
  const prepared = useMemo(
    () => (open && effectiveHtml ? prepareHtml(effectiveHtml, { showRemote, inline: msg.pgp === "encrypted" ? [] : msg.inline, partUrl: (part) => partUrl(msg.id, part) }) : null),
    [open, effectiveHtml, msg.id, msg.inline, msg.pgp, showRemote],
  );

  if (!open) {
    return (
      <button className="message-card folded" id={`m-${msg.id}`} onClick={onToggle} aria-expanded="false" title="Desplegar">
        <span className="avatar small" style={{ background: avatarColor(msg.from?.address) }} aria-hidden="true">
          {initials(msg.from)}
        </span>
        <span className="folded-from">{who(msg.from)}</span>
        <span className="folded-snippet">{msg.draft ? "[Borrador] " : ""}{msg.snippet}</span>
        {!!msg.reactions?.length && <span aria-label="Reacciones">{[...new Set(msg.reactions.map((r) => r.emoji))].join(" ")}</span>}
        <time dateTime={msg.date}>{shortDate(msg.date)}</time>
        <span className="fold-toggle" aria-hidden="true">
          <Icon name="down" size={18} />
        </span>
      </button>
    );
  }

  return (
    <article className="message-card" id={`m-${msg.id}`}>
      {/* Se pliega solo con su botón: un clic en la cabecera (para seleccionar o copiar) no hace nada. */}
      <header className="message-head">
        <span className="avatar" style={{ background: avatarColor(msg.from?.address) }} aria-hidden="true">
          {initials(msg.from)}
        </span>
        <div className="message-meta">
          <p className="message-from">
            {msg.from ? (
              <Addr a={msg.from}>
                <strong>{who(msg.from)}</strong>
                {msg.from.name && <span className="addr"> {msg.from.address}</span>}
              </Addr>
            ) : (
              <strong>{who(msg.from)}</strong>
            )}
            {msg.draft && <span className="draft-tag">Borrador</span>}
          </p>
          <Recipients label="Para" list={msg.to} />
          <Recipients label="CC" list={msg.cc} />
        </div>
        <div className="message-side">
          {msg.answered && <Icon name="reply" size={15} label="Respondido" />}
          <time className="message-date" dateTime={msg.date} title={longDate(msg.date)}>
            {shortDate(msg.date)}
          </time>
          {!msg.draft && (
            <span className="message-actions">
              {(
                [
                  ["reply", "reply", "Responder"],
                  ["replyall", "replyAll", "Responder a todos"],
                  ["forward", "forward", "Reenviar"],
                ] as const
              ).map(([mode, icon, label]) => (
                <button
                  key={mode}
                  className="icon-button small"
                  aria-label={label}
                  title={label}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCompose(`${mode}:${msg.id}`);
                  }}
                >
                  <Icon name={icon} size={18} />
                </button>
              ))}
            </span>
          )}
          {!single && (
            <button
              className="icon-button small"
              aria-label="Imprimir este correo"
              title="Imprimir este correo"
              onClick={(e) => {
                e.stopPropagation();
                onPrint();
              }}
            >
              <Icon name="print" size={16} />
            </button>
          )}
          {!single && (
            <button
              className="icon-button small"
              aria-label="Ver y descargar este correo en .eml"
              title="Ver y descargar este correo en .eml"
              onClick={(e) => {
                e.stopPropagation();
                onViewEml();
              }}
            >
              <Icon name="download" size={16} />
            </button>
          )}
          {!single && (
            <button
              className="icon-button small fold-toggle"
              aria-expanded="true"
              aria-label="Plegar este correo"
              title="Plegar"
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              <Icon name="up" size={18} />
            </button>
          )}
        </div>
      </header>

      {msg.draft && (
        <div className="card-actions">
          <button className="primary" disabled={sendingDraft} onClick={onSendDraft}>
            <Icon name="sent" size={16} />
            {sendingDraft ? "Enviando…" : "Enviar"}
          </button>
          <button className="secondary" disabled={sendingDraft} onClick={() => onCompose(`draft:${msg.id}`)}>
            <Icon name="compose" size={16} />
            Editar
          </button>
          <button className="ghost danger" disabled={sendingDraft} onClick={onDeleteDraft}>
            <Icon name="trashSmall" size={16} />
            Borrar el borrador
          </button>
        </div>
      )}

      {msg.pgp && <PgpMessageBanner kind={msg.pgp} state={pgpState} onLookup={() => void loadPgp(true)} onRetry={() => void loadPgp(false)} />}

      {msg.attachments.length > 0 && (
        <ul className="attachments" aria-label="Adjuntos">
          {msg.attachments.map((a) => (
            <li key={a.part}>
              <a href={partUrl(msg.id, a.part, true)} download={a.filename}>
                <FileBadge name={a.filename} type={a.contentType} />
                <span className="att-text">
                  <span className="att-name">{a.filename}</span>
                  <span className="att-size">{bytes(a.size)}</span>
                </span>
                <Icon name="download" size={17} />
              </a>
            </li>
          ))}
        </ul>
      )}

      {pgpState.data?.decrypted && pgpState.data.decrypted.attachments.length > 0 && (
        <ul className="attachments" aria-label="Adjuntos descifrados">
          {pgpState.data.decrypted.attachments.map((a) => (
            <li key={a.index}>
              <a href={pgpAttachmentUrl(msg.id, a.index)} download={a.filename}>
                <FileBadge name={a.filename} type={a.contentType} />
                <span className="att-text">
                  <span className="att-name">{a.filename}</span>
                  <span className="att-size">{bytes(a.size)}</span>
                </span>
                <Icon name="download" size={17} />
              </a>
            </li>
          ))}
        </ul>
      )}

      {prepared && prepared.remote > 0 && !showRemote && (
        <div className="remote-banner">
          <Icon name="image" />
          <p>
            {msg.remoteImagesBlocked
              ? `Las imágenes de ${senderAddr} están bloqueadas como excepción a ${senderDomain}.`
              : "Las imágenes de fuera están bloqueadas para que el remitente no sepa si has abierto el correo."}
          </p>
          <div className="remote-actions">
            <button onClick={() => setShowOnce(true)}>Mostrar imágenes</button>
            {msg.remoteImagesBlocked && senderAddr && (
              <button onClick={() => onTrust({ address: senderAddr, blocked: false })}>Quitar excepción</button>
            )}
          </div>
        </div>
      )}
      {prepared && prepared.remote > 0 && !msg.remoteImages && showOnce && (
        <div className="remote-banner">
          <Icon name="image" />
          <p>Imágenes mostradas solo en este correo.</p>
          <div className="remote-actions">
            {senderAddr && (
              <button
                onClick={() => {
                  onTrust({ address: senderAddr, allowed: true });
                }}
              >
                Mostrar siempre
              </button>
            )}
            {senderDomain && !msg.remoteImagesBlocked && (
              <button
                onClick={() => {
                  onTrust({ address: `*@${senderDomain}`, allowed: true });
                }}
              >
                Mostrar siempre de {senderDomain}
              </button>
            )}
            {msg.remoteImagesBlocked && senderAddr && (
              <button
                onClick={() => {
                  onTrust({ address: senderAddr, blocked: false });
                }}
              >
                Quitar excepción
              </button>
            )}
          </div>
        </div>
      )}
      {prepared && prepared.remote > 0 && msg.remoteImages && (
        <p className="remote-note">
          Las imágenes de {ruleLabel(msg.remoteImagesRule ?? senderAddr)} se muestran siempre.{" "}
          {msg.remoteImagesRule?.startsWith("*@") && senderAddr ? (
            <>
              <button
                className="link-button"
                onClick={() => {
                  setShowOnce(false);
                  onTrust({ address: senderAddr, blocked: true });
                }}
              >
                Bloquear solo {senderAddr}
              </button>
              {" · "}
              <button
                className="link-button"
                onClick={() => {
                  setShowOnce(false);
                  onTrust({ address: msg.remoteImagesRule!, allowed: false });
                }}
              >
                Dejar de permitir {ruleLabel(msg.remoteImagesRule)}
              </button>
            </>
          ) : (
            <button
              className="link-button"
              onClick={() => {
                setShowOnce(false);
                onTrust({ address: msg.remoteImagesRule ?? senderAddr, allowed: false });
              }}
            >
              Bloquearlas
            </button>
          )}
        </p>
      )}

      {msg.pgp === "encrypted" && !pgpState.data?.decrypted ? (
        <div className="message-body">
          <p className="muted">{pgpState.busy ? "Descifrando correo…" : pgpState.error ?? pgpState.data?.error ?? "Contenido cifrado con PGP."}</p>
        </div>
      ) : (
        <div className="message-body">{prepared ? <MailFrame key={`${msg.id}-${showRemote}`} html={prepared.html} title={msg.subject} /> : <PlainText text={effectiveText} />}</div>
      )}

      {!!msg.reactions?.length && (
        <ul className="reactions" aria-label="Reacciones">
          {msg.reactions.map((r) => (
            <li key={r.id}>
              <button onClick={() => onViewReaction(r.id)} title={`${who(r.from)}, ${longDate(r.date)}. Ver el correo original`}>
                <span className="reaction-emoji">{r.emoji}</span> {who(r.from)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function PgpMessageBanner({
  kind,
  state,
  onLookup,
  onRetry,
}: {
  kind: "signed" | "encrypted";
  state: { busy: boolean; data: PgpReadResult | null; error: string | null };
  onLookup: () => void;
  onRetry: () => void;
}) {
  if (state.busy) {
    return (
      <div className="pgp-banner" role="status">
        <Icon name={kind === "encrypted" ? "lock" : "shield"} size={16} />
        <p>{kind === "encrypted" ? "Descifrando correo PGP…" : "Comprobando firma PGP…"}</p>
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="pgp-banner warn" role="alert">
        <Icon name={kind === "encrypted" ? "lock" : "shield"} size={16} />
        <p>No se ha podido comprobar PGP: {state.error}</p>
        <button type="button" onClick={onRetry}>
          Reintentar
        </button>
      </div>
    );
  }
  const d = state.data;
  if (!d) return null;
  if (d.mode === "encrypted" && d.error) {
    return (
      <div className="pgp-banner warn" role="alert">
        <Icon name="lock" size={16} />
        <p>{d.error}</p>
      </div>
    );
  }
  const sig = d.signature;
  const tone = sig?.status === "invalid" ? "bad" : sig?.status === "unknown" ? "warn" : "ok";
  const whoSigned = sig?.signer ?? sig?.email ?? (sig?.keyId ? `clave ${sig.keyId}` : "");
  let text = "";
  if (d.mode === "encrypted") {
    if (!sig) text = "Correo descifrado con PGP (sin firma).";
    else if (sig.status === "valid") text = `Correo descifrado con PGP y firmado por ${whoSigned}.`;
    else if (sig.status === "unknown") text = `Correo descifrado con PGP. Firmado con clave desconocida (${sig.keyId ?? "?"}).`;
    else text = `Correo descifrado con PGP, pero la firma no es válida.`;
  } else if (sig) {
    if (sig.status === "valid") text = `Firmado digitalmente por ${whoSigned}.`;
    else if (sig.status === "unknown") text = `Firmado con clave PGP desconocida (${sig.keyId ?? "?"}).`;
    else text = "Firma PGP no válida: el correo puede haber sido alterado.";
  } else {
    return null;
  }
  return (
    <div className={`pgp-banner ${tone}`} title={sig?.fingerprint ? `Huella: ${sig.fingerprint}` : undefined} role="status">
      <Icon name={d.mode === "encrypted" ? "lock" : sig?.status === "valid" ? "shieldCheck" : "shield"} size={16} />
      <p>{text}</p>
      {sig?.status === "unknown" && (
        <button type="button" onClick={onLookup}>
          Buscar clave
        </button>
      )}
    </div>
  );
}

const FEW = 3;

/** Para o CC: los tres primeros nombres y «y N más», que despliega la lista con las direcciones. */
function Recipients({ label, list }: { label: string; list: Address[] }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const full = all || list.length <= FEW;
  const shown = full ? list : list.slice(0, FEW);
  return (
    <p className="message-to">
      {label}{" "}
      {shown.map((a, i) => (
        <span key={i}>
          {i > 0 && ", "}
          <Addr a={a}>{full && a.name ? `${a.name} <${a.address}>` : who(a)}</Addr>
        </span>
      ))}
      {!full && (
        <>
          {" "}
          <button className="link-button" onClick={(e) => { e.stopPropagation(); setAll(true); }}>
            y {list.length - FEW} más
          </button>
        </>
      )}
    </p>
  );
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text;
  document.body.append(t);
  t.select();
  document.execCommand("copy");
  t.remove();
}

/**
 * Una dirección con un botón para copiarla, que aparece al pasar el ratón.
 * En pantallas táctiles, donde no hay ratón, aparece al tocarla (y el toque no pliega el correo).
 */
function Addr({ a, children }: { a: Address; children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const address = a.address.toLowerCase();
  return (
    <span
      className={`addr-chip ${shown ? "shown" : ""}`}
      data-tooltip={address || undefined}
      onClick={(e) => {
        if (!matchMedia("(hover: none)").matches) return;
        e.stopPropagation();
        setShown((v) => !v);
      }}
    >
      {children}
      <button
        className={`copy-addr ${copied ? "copied" : ""}`}
        aria-label={copied ? "Copiada" : `Copiar ${address}`}
        title={copied ? "Copiada" : "Copiar la dirección"}
        onClick={(e) => {
          e.stopPropagation();
          copyText(address).then(
            () => {
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = window.setTimeout(() => {
                setCopied(false);
                setShown(false);
              }, 1500);
            },
            () => undefined,
          );
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={14} />
      </button>
    </span>
  );
}

// El tipo de cada adjunto, por su extensión o, si no tiene, por su tipo MIME: un distintivo con su color y sus siglas.
const KINDS: { kind: string; label: string; ext: RegExp; mime?: RegExp }[] = [
  { kind: "pdf", label: "PDF", ext: /^pdf$/, mime: /pdf/ },
  { kind: "word", label: "DOC", ext: /^(docx?|docm|odt|rtf|pages)$/, mime: /word|opendocument\.text|rtf/ },
  { kind: "excel", label: "XLS", ext: /^(xlsx?|xlsm|ods|csv|numbers)$/, mime: /excel|spreadsheet|csv/ },
  { kind: "slides", label: "PPT", ext: /^(pptx?|ppsx?|odp|key)$/, mime: /powerpoint|presentation/ },
  { kind: "image", label: "IMG", ext: /^(png|jpe?g|gif|webp|heic|heif|bmp|tiff?|svg)$/, mime: /^image\// },
  { kind: "zip", label: "ZIP", ext: /^(zip|rar|7z|tar|gz|tgz|bz2|xz)$/, mime: /zip|compressed|x-tar|x-rar/ },
  { kind: "media", label: "", ext: /^(mp3|m4a|wav|ogg|flac|aac|mp4|mov|mkv|webm|avi)$/, mime: /^(audio|video)\// },
  { kind: "calendar", label: "ICS", ext: /^(ics|vcs)$/, mime: /calendar/ },
  { kind: "mail", label: "EML", ext: /^(eml|msg)$/, mime: /message\/rfc822|ms-outlook/ },
  { kind: "text", label: "TXT", ext: /^(txt|md|log|json|xml|html?|yaml|yml)$/, mime: /^text\// },
];

function FileBadge({ name, type }: { name: string; type: string }) {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  const k = KINDS.find((x) => x.ext.test(ext)) ?? KINDS.find((x) => x.mime?.test(type.toLowerCase()));
  const label = k?.kind === "media" ? ext.toUpperCase().slice(0, 4) : (k?.label ?? (ext.toUpperCase().slice(0, 4) || "?"));
  return (
    <span className={`file-badge kind-${k?.kind ?? "other"}`} aria-hidden="true">
      {label}
    </span>
  );
}

/** El elemento que desplaza a este: el primer antepasado con scroll vertical, o la página. */
function scrollerOf(el: HTMLElement | undefined): Element | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement;
}
