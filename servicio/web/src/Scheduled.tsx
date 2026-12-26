// Envío programado: el diálogo para elegir la hora y la vista «Programados», con lo que está por salir. Los envía el
// servidor (scheduled.ts), aunque la app esté cerrada.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type MailboxAccount, type ScheduledMail } from "./api";
import { splitAddress } from "./AddressField";
import { accountColor } from "./format";
import { Icon } from "./Icon";
import { accountLabel } from "./names";
import { presets, toInput, when } from "./schedule";

interface DialogProps {
  initial?: Date;
  onClose: () => void;
  onPick: (at: Date) => void;
  /** Para lo que no es un envío (posponer): el título y el botón. */
  title?: string;
  submit?: string;
  /** Otra acción, junto a los botones. */
  extra?: { label: string; run: () => void };
}

export function ScheduleDialog({ initial, onClose, onPick, title, submit, extra }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [options] = useState(() => presets());
  const [value, setValue] = useState(() => toInput(initial ?? options.find((o) => o.label.startsWith("Mañana"))!.date));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime());

  function pick(at: Date) {
    // El diálogo puede llevar un rato abierto: se mira al elegir, no al pintarlo.
    if (at.getTime() <= Date.now()) return setError("Esa hora ya ha pasado");
    onPick(at);
  }

  return (
    <dialog ref={ref} className="twb-dialog" onClose={onClose} aria-labelledby="schedule-title" onClick={(e) => e.target === ref.current && ref.current.close()}>
      <form
        className="stack small"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) pick(date);
        }}
      >
        <div className="twb-head">
          <h2 id="schedule-title">{title ?? (initial ? "Cambiar la hora de envío" : "Programar el envío")}</h2>
        </div>
        <ul className="schedule-presets">
          {options.map((o) => (
            <li key={o.label}>
              <button type="button" onClick={() => pick(o.date)}>
                <span>{o.label}</span>
                <span className="muted">{when(o.date)}</span>
              </button>
            </li>
          ))}
        </ul>
        <label className="schedule-custom">
          <span>Otro día y hora</span>
          <input
            type="datetime-local"
            value={value}
            min={toInput(new Date())}
            required
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="row twb-actions">
          {extra && (
            <button type="button" className="ghost" onClick={extra.run}>
              {extra.label}
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button className="primary" disabled={!valid}>
            {submit ?? "Programar"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface ListProps {
  accounts: MailboxAccount[];
  version: number;
  onMenu: () => void;
  /** Ha vuelto a Borradores: abrirlo en el editor. */
  onEdit: (draftId: string | null) => void;
  say: (text: string, error?: boolean) => void;
}

export function ScheduledList({ accounts, version, onMenu, onEdit, say }: ListProps) {
  const [items, setItems] = useState<ScheduledMail[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; what: "send" | "edit" | "other" } | null>(null);
  const [moving, setMoving] = useState<ScheduledMail | null>(null);

  const load = useCallback(
    () =>
      api<{ items: ScheduledMail[] }>("/api/scheduled").then(
        (r) => {
          setItems(r.items);
          setError(null);
        },
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => void load(), [load, version]);

  async function act(id: string, what: "send" | "edit" | "other", run: () => Promise<void>) {
    if (busy) return;
    setBusy({ id, what });
    try {
      await run();
    } catch (e) {
      say((e as Error).message, true);
    }
    setBusy(null);
    void load();
  }

  return (
    <section className="list-pane" aria-label="Programados">
      <header className="list-head">
        <div className="list-title-row">
          <button className="icon-button only-narrow-nav" onClick={onMenu} aria-label="Abrir el menú">
            <Icon name="menu" />
          </button>
          <div className="list-heading">
            <h1 className="list-title">Programados</h1>
            <p className="list-sub">Salen a su hora aunque la app esté cerrada</p>
          </div>
        </div>
      </header>
      {error && <p className="scheduled-note error">No se pueden cargar: {error}</p>}
      {!error && !items && <p className="scheduled-note">Cargando…</p>}
      {items && !items.length && <p className="scheduled-note">No hay ningún correo programado. Para programar uno, pulsa la flecha junto a «Enviar» al escribirlo.</p>}
      <ul className="scheduled-list">
        {items?.map((m) => {
          const url = `/api/scheduled/${m.id}`;
          const account = accounts.find((a) => a.id === m.account);
          const mine = busy?.id === m.id ? busy.what : null;
          const sending = m.state === "sending" || mine === "send";
          return (
            <li key={m.id} className={m.state === "failed" ? "scheduled-item failed" : "scheduled-item"}>
              <p className="scheduled-when">
                <Icon name="clock" size={16} />
                <span>{sending ? "Enviando…" : m.state === "failed" ? `No ha salido: era para ${when(new Date(m.at))}` : m.retryAt ? `Aún no ha salido: era para ${when(new Date(m.at))}` : `Sale ${when(new Date(m.at))}`}</span>
              </p>
              <p className="scheduled-to">{m.to.map((a) => splitAddress(a).name || splitAddress(a).address).join(", ")}</p>
              <p className="scheduled-subject">{m.subject || "(sin asunto)"}</p>
              {m.snippet && <p className="scheduled-snippet">{m.snippet}</p>}
              {m.attachments.length > 0 && (
                <p className="scheduled-files">
                  <Icon name="clip" size={16} />
                  <span>{m.attachments.join(", ")}</span>
                </p>
              )}
              {accounts.length > 1 && account && (
                <p className="scheduled-files" style={{ "--acc": accountColor(account.color) } as React.CSSProperties}>
                  <span className="account-dot" aria-hidden="true" />
                  <span>{accountLabel(account)}</span>
                </p>
              )}
              {m.error && !sending && (
                <p className="scheduled-error">
                  {m.error}
                  {m.retryAt && ` · Otro intento ${when(new Date(m.retryAt))}`}
                </p>
              )}
              <div className="scheduled-actions">
                <button className="ghost" disabled={!!busy || sending} title="Deja de estar programado y vuelve a Borradores" onClick={() => void act(m.id, "edit", async () => onEdit((await api<{ draftId: string | null }>(`${url}/draft`, { method: "POST" })).draftId))}>
                  {mine === "edit" ? "Abriendo…" : "Editar"}
                </button>
                <button className="ghost" disabled={!!busy || sending} onClick={() => setMoving(m)}>
                  Cambiar hora
                </button>
                <button
                  className="ghost"
                  disabled={!!busy || sending}
                  onClick={() =>
                    void act(m.id, "send", async () => {
                      await api(`${url}/send`, { method: "POST" });
                      say("Enviado");
                    })
                  }
                >
                  Enviar ya
                </button>
                <button
                  className="ghost danger"
                  disabled={!!busy || sending}
                  onClick={() => {
                    if (!confirm("¿Eliminar este correo programado? No se enviará ni quedará en Borradores.")) return;
                    void act(m.id, "other", async () => {
                      await api(url, { method: "DELETE" });
                      say("Eliminado: ya no se enviará");
                    });
                  }}
                >
                  Eliminar
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {moving && (
        <ScheduleDialog
          initial={new Date(Math.max(Date.parse(moving.at), Date.now() + 5 * 60_000))}
          onClose={() => setMoving(null)}
          onPick={(at) => {
            const { id } = moving;
            setMoving(null);
            void act(id, "other", async () => {
              await api(`/api/scheduled/${id}`, { method: "PUT", body: { at: at.toISOString() } });
              say(`Sale ${when(at)}`);
            });
          }}
        />
      )}
    </section>
  );
}
