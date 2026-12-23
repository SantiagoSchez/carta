// Botones de twb (Ajustes › twb): cada uno lanza en twb una tarea sobre el correo abierto (de golpe o pidiendo antes
// contexto adicional), siempre en la misma máquina y carpeta (o una temporal), con el mismo agente, prompt y permisos.
// Se guardan en el servidor, así que valen en todos los dispositivos (ver src/twb.ts).

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "./api";
import { Icon } from "./Icon";
import { AGENTS, folderGroups, notices, TEMP_KEY, type AgentId, type TaskAdded, type TwbHost } from "./TwbDialog";

export interface TwbAction {
  id?: string;
  name: string;
  host: string;
  hostName?: string;
  place?: string;
  folder?: string;
  sub?: string;
  temp?: boolean;
  agent?: AgentId;
  skipPermissions: boolean;
  askContext?: boolean;
  prompt: string;
  run: "now" | "queue";
}

const DEFAULT_ACTION_PROMPT = "Resúmeme el correo {url}";

/** Dónde se lanza, para la lista de Ajustes: «linux-box › Carpeta temporal · Claude Code · se ejecuta ya». */
function summary(a: TwbAction): string {
  const agent = a.agent ? AGENTS.find((x) => x.id === a.agent)?.name : "el agente de la máquina";
  return [
    `${a.hostName ?? a.host} › ${a.temp ? "Carpeta temporal" : (a.place ?? a.sub ?? a.folder)}`,
    agent,
    a.run === "now" ? "se ejecuta ya" : "a la cola",
    a.askContext ? "pide contexto" : "",
    a.skipPermissions ? "saltando permisos" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// En la barra del lector

/** Los botones en la fila de twb de la barra del lector. Al pulsar, se lanza (o pide contexto antes) y se avisa de lo que diga twb. */
export function ActionButtons({
  actions,
  messageId,
  subject,
  say,
}: {
  actions: TwbAction[];
  messageId: string;
  subject?: string;
  say: (text: string, error?: boolean, action?: undefined, ms?: number) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<TwbAction | null>(null);

  useEffect(() => {
    setAsking(null);
  }, [messageId]);

  const run = async (a: TwbAction) => {
    if (busy || !a.id) return;
    if (a.askContext) {
      setAsking(a);
      return;
    }
    setBusy(a.id);
    try {
      const r = await api<TaskAdded>(`/api/twb/actions/${encodeURIComponent(a.id)}/run`, { method: "POST", body: { id: messageId } });
      const n = notices(r, a.hostName ?? a.host);
      say(`${a.name}: ${n.text}`, n.error, undefined, 9000);
    } catch (e) {
      say(`${a.name}: ${(e as Error).message}`, true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {actions.map((a) => (
        <button key={a.id} className="tool twb-action" onClick={() => void run(a)} disabled={!!busy} aria-busy={busy === a.id} title={summary(a)}>
          <Icon name="bolt" />
          <span>{busy === a.id ? "Lanzando…" : a.name}</span>
        </button>
      ))}
      {asking && asking.id && (
        <ActionContextDialog
          key={`${asking.id}-${messageId}`}
          action={asking}
          messageId={messageId}
          subject={subject}
          onClose={() => setAsking(null)}
          onDone={(text, error) => {
            setAsking(null);
            say(text, error, undefined, 9000);
          }}
        />
      )}
    </>
  );
}

function ActionContextDialog({
  action,
  messageId,
  subject,
  onClose,
  onDone,
}: {
  action: TwbAction;
  messageId: string;
  subject?: string;
  onClose: () => void;
  onDone: (text: string, error: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [context, setContext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const launch = async () => {
    if (busy || !action.id) return;
    setBusy(true);
    setError(null);
    const trimmed = context.trim();
    try {
      const r = await api<TaskAdded>(`/api/twb/actions/${encodeURIComponent(action.id)}/run`, {
        method: "POST",
        body: { id: messageId, ...(trimmed ? { context: trimmed } : {}) },
      });
      const n = notices(r, action.hostName ?? action.host);
      onDone(`${action.name}: ${n.text}`, n.error);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void launch();
  };

  return (
    <dialog
      ref={ref}
      className="twb-dialog"
      onClose={onClose}
      aria-labelledby="twb-ctx-title"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void launch();
        }
      }}
    >
      <form className="stack small" onSubmit={submit}>
        <div className="twb-head">
          <h2 id="twb-ctx-title">{action.name}</h2>
          <p className="muted twb-subject">{subject || "(sin asunto)"}</p>
        </div>
        <div className="field">
          <label htmlFor="twb-ctx-input">Contexto adicional</label>
          <textarea
            id="twb-ctx-input"
            rows={4}
            autoFocus
            value={context}
            disabled={busy}
            placeholder="Ej.: dile que no hace falta que me ocupe yo…"
            onChange={(e) => setContext(e.target.value)}
          />
          <small className="muted">Se añadirá al prompt del botón. Si lo dejas vacío, se lanzará solo con el prompt guardado.</small>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="row twb-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <span className="spacer" />
          <button type="submit" className="primary" disabled={busy} title="Ctrl+Enter">
            {busy ? (action.run === "queue" ? "Añadiendo…" : "Lanzando…") : action.run === "queue" ? "A la cola" : "Ejecutar ya"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// En Ajustes

export function ActionsSettings() {
  const [actions, setActions] = useState<TwbAction[] | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ actions: TwbAction[] }>("/api/twb/actions")
      .then((r) => setActions(r.actions))
      .catch((e: Error) => setError(e.message));
  }, []);

  const save = async (next: TwbAction[]) => {
    const r = await api<{ actions: TwbAction[] }>("/api/twb/actions", { method: "PUT", body: { actions: next } });
    setActions(r.actions);
    setEditing(null);
  };

  const move = (i: number, by: number) => {
    if (!actions) return;
    const next = [...actions];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    void save(next).catch((e: Error) => setError(e.message));
  };

  return (
    <div className="stack small">
      <h2>Botones</h2>
      <p className="muted">
        Cada botón sale en la barra de cualquier correo y lanza en twb una tarea sobre él: siempre en la misma máquina y carpeta (o una temporal), con el mismo agente y el mismo
        prompt. Si quieres, puede pedirte contexto adicional al pulsarlo. Valen en todos los dispositivos.
      </p>
      {error && <p className="form-error">{error}</p>}
      {actions?.length === 0 && editing === null && <p>Aún no hay ninguno.</p>}
      {actions && actions.length > 0 && (
        <ul className="twb-action-list">
          {actions.map((a, i) =>
            editing === i ? (
              <li key={a.id}>
                <ActionForm initial={a} onCancel={() => setEditing(null)} onSave={(changed) => save(actions.map((x, j) => (j === i ? changed : x)))} />
              </li>
            ) : (
              <li key={a.id} className="twb-action-item">
                <div>
                  <strong>{a.name}</strong>
                  <p className="muted">{summary(a)}</p>
                </div>
                <span className="row">
                  <button className="icon-button" title="Subir" aria-label={`Subir ${a.name}`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <Icon name="up" />
                  </button>
                  <button className="icon-button" title="Bajar" aria-label={`Bajar ${a.name}`} disabled={i === actions.length - 1} onClick={() => move(i, 1)}>
                    <Icon name="down" />
                  </button>
                  <button className="ghost" onClick={() => setEditing(i)}>
                    Editar
                  </button>
                  <button
                    className="ghost danger"
                    onClick={() => {
                      if (confirm(`¿Quitar el botón «${a.name}»?`)) void save(actions.filter((_, j) => j !== i)).catch((e: Error) => setError(e.message));
                    }}
                  >
                    Quitar
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}
      {editing === "new" && actions ? (
        <ActionForm onCancel={() => setEditing(null)} onSave={(a) => save([...actions, a])} />
      ) : (
        editing === null &&
        actions && (
          <button className="secondary self-start" onClick={() => setEditing("new")}>
            Añadir un botón
          </button>
        )
      )}
    </div>
  );
}

function ActionForm({ initial, onSave, onCancel }: { initial?: TwbAction; onSave: (a: TwbAction) => Promise<void>; onCancel: () => void }) {
  const [hosts, setHosts] = useState<TwbHost[] | null>(null);
  const [tempTasks, setTempTasks] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState(initial?.name ?? "Resúmemelo");
  const [host, setHost] = useState(initial?.host ?? "");
  const [folder, setFolder] = useState(initial ? (initial.temp ? TEMP_KEY : initial.sub ? `sub:${initial.folder}\n${initial.sub}` : `folder:${initial.folder}`) : TEMP_KEY);
  const [agent, setAgent] = useState<AgentId | "">(initial?.agent ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? DEFAULT_ACTION_PROMPT);
  const [askContext, setAskContext] = useState(initial?.askContext ?? false);
  const [skip, setSkip] = useState(initial?.skipPermissions ?? false);
  const [run, setRun] = useState<"now" | "queue">(initial?.run ?? "now");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fid = (k: string) => `act-${initial?.id ?? "new"}-${k}`;

  useEffect(() => {
    api<{ hosts: TwbHost[]; tempTasks?: boolean }>("/api/twb/targets")
      .then((r) => {
        setHosts(r.hosts);
        setTempTasks(r.tempTasks === true);
        if (!initial) setHost(r.hosts.find((h) => h.status === "ok")?.id ?? r.hosts[0]?.id ?? "");
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [initial]);

  const current = hosts?.find((h) => h.id === host);
  const groups = useMemo(() => (current ? folderGroups(current) : []), [current]);
  const destinations = groups.flatMap((g) => g.items);
  const chosen = destinations.find((d) => d.key === folder);
  // Una carpeta guardada que la máquina ya no tiene sigue ahí, para que se vea y se cambie.
  const lost = !!initial && host === initial.host && folder !== TEMP_KEY && !chosen;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!host || !folder) return;
    const target = folder === TEMP_KEY ? { temp: true } : chosen ? chosen.target : { folder: initial?.folder, sub: initial?.sub };
    const place = folder === TEMP_KEY ? undefined : chosen ? (chosen.target.sub ?? chosen.label) : initial?.place;
    setBusy(true);
    setError(null);
    onSave({
      ...(initial?.id ? { id: initial.id } : {}),
      name: name.trim(),
      host,
      hostName: current?.name ?? initial?.hostName,
      place,
      ...target,
      ...(agent ? { agent } : {}),
      skipPermissions: skip,
      askContext,
      prompt: prompt.trim(),
      run,
    }).catch((err: Error) => {
      setError(err.message);
      setBusy(false);
    });
  };

  return (
    <form className="stack small twb-action-form" onSubmit={submit}>
      <div className="field">
        <label htmlFor={fid("name")}>Nombre del botón</label>
        <input id={fid("name")} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </div>
      {loadError && <p className="form-error">No se han podido pedir las máquinas a twb: {loadError}</p>}
      {!hosts && !loadError && <p className="muted">Cargando máquinas…</p>}
      {hosts && (
        <>
          <div className="field">
            <label htmlFor={fid("host")}>Máquina</label>
            <select
              id={fid("host")}
              value={host}
              onChange={(e) => {
                setHost(e.target.value);
                setFolder(tempTasks ? TEMP_KEY : "");
              }}
            >
              {!hosts.some((h) => h.id === host) && host && <option value={host}>{initial?.hostName ?? host} (ya no está en twb)</option>}
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.status === "ok" ? h.name : `${h.name} (sin conexión)`}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={fid("folder")}>Carpeta</label>
            <select id={fid("folder")} value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="" disabled>
                Elige una carpeta…
              </option>
              {(tempTasks || folder === TEMP_KEY) && <option value={TEMP_KEY}>Carpeta temporal</option>}
              {lost && <option value={folder}>{initial?.place ?? initial?.folder} (ya no está en la máquina)</option>}
              {groups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.items.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {folder === TEMP_KEY && <small className="muted">Para usar y tirar: una carpeta nueva cada vez, que se borra al cerrar su espacio.</small>}
          </div>
        </>
      )}
      <div className="field">
        <label htmlFor={fid("agent")}>Agente</label>
        <select id={fid("agent")} value={agent} onChange={(e) => setAgent(e.target.value as AgentId | "")}>
          <option value="">El de la máquina</option>
          {AGENTS.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={fid("prompt")}>Prompt</label>
        <textarea id={fid("prompt")} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <small className="muted">{"{url}"} se cambia por el enlace al correo, con el que el agente lo lee por el MCP del correo.</small>
      </div>
      <fieldset className="twb-run">
        <legend className="label">Al pulsarlo</legend>
        <label className="twb-check">
          <input type="radio" name={fid("run")} checked={run === "now"} onChange={() => setRun("now")} />
          <span>Se ejecuta ya</span>
        </label>
        <label className="twb-check">
          <input type="radio" name={fid("run")} checked={run === "queue"} onChange={() => setRun("queue")} />
          <span>Va a la cola del Inbox de twb</span>
        </label>
      </fieldset>
      <div className="field">
        <label className="twb-check">
          <input type="checkbox" checked={askContext} onChange={(e) => setAskContext(e.target.checked)} />
          <span>Pedir contexto adicional al pulsarlo</span>
        </label>
        {askContext && <small className="muted">Al pulsar el botón se abrirá un cuadro para añadir indicaciones extra al agente (opcional).</small>}
      </div>
      <label className="twb-check">
        <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
        <span>
          Saltar permisos <code>--dangerously-skip-permissions</code>
        </span>
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !name.trim() || !host || !folder || !prompt.trim()}>
          {initial ? "Guardar" : "Añadir"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
