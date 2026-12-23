// «Abrir en twb»: añade al tablero de twb una tarea sobre el correo abierto, a la cola o ejecutada ya (ver src/twb.ts del
// servidor). Pide lo mismo que el diálogo de la extensión de twb, y lo recuerda igual, en este dispositivo: la máquina, la
// carpeta y la rama base de cada cuenta; el agente de cada carpeta; y si la última iba en un worktree o saltaba permisos.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "./api";

export interface TwbStatus {
  configured: boolean;
  url: string;
  access?: "read" | "write";
  error?: string;
}

export type AgentId = "claude" | "agy";

export interface TwbHost {
  id: string;
  name: string;
  status: string;
  error?: string;
  folders: { name: string; path: string; subfolders: boolean; missing: boolean; children: string[] }[];
  foldersError?: string;
  agent?: AgentId;
}

type BranchList = { repo: false } | { repo: true; branches: string[]; base?: string; fetchError?: string };

export interface TaskAdded {
  place?: number;
  followed?: string;
  task: { column?: string; window?: { space: string; windowName: string }; error?: string; warnings: string[] };
}

export const TWB_PROMPT_KEY = "correo.twb.prompt";
const MEMORY_KEY = "correo.twb.memoria";
export const DEFAULT_PROMPT = "Revisa el correo {url}";

export function twbPrompt(): string {
  return localStorage.getItem(TWB_PROMPT_KEY) || DEFAULT_PROMPT;
}

export const AGENTS: { id: AgentId; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "agy", name: "Antigravity" },
];

// Memoria, como la de la extensión

interface Memory {
  places: Record<string, { host: string; folder: string; base?: string }>;
  agents: Record<string, AgentId>;
  worktree: boolean;
  skipPermissions: boolean;
}

function loadMemory(): Memory {
  try {
    const m = JSON.parse(localStorage.getItem(MEMORY_KEY) ?? "{}") as Partial<Memory>;
    return { places: m.places ?? {}, agents: m.agents ?? {}, worktree: m.worktree === true, skipPermissions: m.skipPermissions === true };
  } catch {
    return { places: {}, agents: {}, worktree: false, skipPermissions: false };
  }
}

const agentKey = (host: string, folder: string) => `${host}\t${folder}`;

// Carpetas (shared/launch.ts de twb)

interface Destination {
  key: string;
  label: string;
  target: { folder: string; sub?: string };
}

/** Las carpetas de «Nuevo espacio» de una máquina: cada una con subcarpetas en su grupo, y las sueltas juntas. */
export function folderGroups(h: TwbHost): { label: string; items: Destination[] }[] {
  const groups: { label: string; items: Destination[] }[] = [];
  const loose: Destination[] = [];
  for (const f of h.folders) {
    if (f.missing) continue;
    if (f.subfolders) {
      if (!f.children.length) continue;
      groups.push({ label: `${f.name} (carpetas)`, items: f.children.map((c) => ({ key: `sub:${f.path}\n${c}`, label: c, target: { folder: f.path, sub: c } })) });
    } else loose.push({ key: `folder:${f.path}`, label: f.name, target: { folder: f.path } });
  }
  if (loose.length) groups.push({ label: "Carpetas", items: loose });
  return groups;
}

/** La clave de «Carpeta temporal» entre las carpetas (TEMP_KEY de shared/launch-choices.ts de twb): ninguna carpeta
 * empieza así, y sirve también para recordar el agente de las tareas temporales de una máquina. */
export const TEMP_KEY = "temp";

type Target = { folder: string; sub?: string } | { temp: true };

/** El destino de una clave: una carpeta, o la temporal si twb la admite y la máquina está conectada. */
function folderTarget(h: TwbHost | undefined, key: string, temp: boolean): Target | undefined {
  if (!h || !key) return undefined;
  if (key === TEMP_KEY) return temp && h.status === "ok" ? { temp: true } : undefined;
  return folderGroups(h).flatMap((g) => g.items).find((d) => d.key === key)?.target;
}

// Worktrees (shared/worktree.ts de twb)

const WORKTREE_MAX = 64;
const WORKTREE_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export function worktreeNameProblem(name: string): string | null {
  if (!name) return "Falta el nombre del worktree";
  if (name.length > WORKTREE_MAX) return `El nombre del worktree pasa de ${WORKTREE_MAX} caracteres`;
  if (name.startsWith("-")) return "El nombre del worktree no puede empezar por «-»";
  if (!WORKTREE_RE.test(name) || name.split("/").some((s) => s === "." || s === "..")) return "El nombre del worktree solo admite letras, números, «.», «_», «-» y «/»";
  return null;
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** El worktree de un correo, como el de una tarjeta sin número: «feature/» y su asunto, dentro del límite. */
export function mailWorktreeName(subject: string): string {
  const prefix = "feature/";
  const room = WORKTREE_MAX - prefix.length;
  let slug = slugify(subject.replace(/^((re|fw|fwd|rv|reenviado)\s*:\s*)+/i, ""));
  if (slug.length > room) {
    slug = slug.slice(0, room);
    const cut = slug.lastIndexOf("-");
    if (cut > room / 2) slug = slug.slice(0, cut);
    slug = slug.replace(/-+$/, "");
  }
  return prefix + (slug || "tarea");
}

/** Lo que se dice al añadirla (addedNotices de shared/board.ts de twb). */
export function notices(r: TaskAdded, hostName: string): { text: string; error: boolean } {
  const out: string[] = [];
  let error = false;
  const t = r.task;
  if (r.place !== undefined) out.push(`En la cola de ${hostName}: puesto ${r.place} del Inbox`);
  else if (t.column === "doing" && t.window) out.push(`Lanzada en ${hostName} › ${t.window.space} · ventana «${t.window.windowName}»${r.followed ? ` · ${r.followed}` : ""}`);
  else if (t.error) {
    out.push(`No se ha podido lanzar: ${t.error.replace(/\.$/, "")}. Sigue en el Inbox.`);
    error = true;
  }
  out.push(...t.warnings);
  return { text: out.join(" · ") || "Añadida a twb", error };
}

interface Props {
  messageId: string;
  account: string;
  subject: string;
  onClose: () => void;
  onDone: (text: string, error: boolean) => void;
}

export function TwbDialog({ messageId, account, subject, onClose, onDone }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const memory = useMemo(loadMemory, []);
  const place = `mail:${account}`;
  const [hosts, setHosts] = useState<TwbHost[] | null>(null);
  /** twb admite tareas en una carpeta temporal (1.52 o posterior). */
  const [tempTasks, setTempTasks] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [folder, setFolder] = useState("");
  const [agent, setAgent] = useState<AgentId>("claude");
  /** El agente elegido a mano: con él puesto, cambiar de máquina o de carpeta lo respeta. */
  const [picked, setPicked] = useState<AgentId | null>(null);
  const [prompt, setPrompt] = useState(twbPrompt);
  const [inWorktree, setInWorktree] = useState(memory.worktree);
  const [wtName, setWtName] = useState(() => mailWorktreeName(subject));
  const [skip, setSkip] = useState(memory.skipPermissions);
  const [branches, setBranches] = useState<{ key: string; state: "loading" | "ready"; list?: string[]; base?: string; value: string; note: string; again: boolean } | null>(null);
  const [reread, setReread] = useState(0);
  const [busy, setBusy] = useState<"queue" | "now" | null>(null);

  const current = hosts?.find((h) => h.id === host);
  const groups = useMemo(() => (current ? folderGroups(current) : []), [current]);
  const target = folderTarget(current, folder, tempTasks);
  const temp = !!target && "temp" in target;
  const offerTemp = tempTasks && current?.status === "ok";
  /** En un worktree nuevo: la casilla, salvo en una carpeta temporal, que no es un repositorio. */
  const wt = inWorktree && !temp;
  const agentOffer = hosts?.some((h) => h.agent) ? AGENTS : AGENTS.slice(0, 1);

  /** El agente que se propone para esa máquina y carpeta: el de la última tarea ahí, o el de la máquina. */
  const propose = useCallback(
    (h: TwbHost | undefined, key: string, all: TwbHost[]) => {
      if (!h) return;
      const offered = all.some((x) => x.agent) ? AGENTS.map((a) => a.id) : (["claude"] as AgentId[]);
      const wanted = memory.agents[agentKey(h.id, key)] ?? h.agent ?? "claude";
      setAgent(picked ?? (offered.includes(wanted) ? wanted : "claude"));
    },
    [memory, picked],
  );

  useEffect(() => {
    ref.current?.showModal();
    api<{ hosts: TwbHost[]; tempTasks?: boolean }>("/api/twb/targets")
      .then((r) => {
        setHosts(r.hosts);
        setTempTasks(r.tempTasks === true);
        const saved = memory.places[place];
        const remembered = saved && r.hosts.find((h) => h.id === saved.host && h.status === "ok");
        const first = remembered ?? r.hosts.find((h) => h.status === "ok");
        if (!first) return;
        setHost(first.id);
        const key = remembered && folderTarget(first, saved.folder, r.tempTasks === true) ? saved.folder : "";
        setFolder(key);
        propose(first, key, r.hosts);
      })
      .catch((e: Error) => setError(e.message));
    // Solo al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // La rama base sigue a la carpeta: se vuelve a leer de la máquina cuando cambia (o con «Volver a leer»).
  const branchKey = wt && target && !("temp" in target) ? `${host}\n${JSON.stringify(target)}\n${reread}` : "";
  useEffect(() => {
    if (!branchKey || !target || "temp" in target) {
      setBranches(null);
      return;
    }
    let cancelled = false;
    setBranches({ key: branchKey, state: "loading", value: "", note: "", again: false });
    const without = (note: string) =>
      !cancelled && setBranches({ key: branchKey, state: "ready", list: [], value: "", note: `${note} Puedes añadirla igualmente, sin rama base.`, again: true });
    const q = new URLSearchParams({ host, folder: target.folder, ...(target.sub ? { sub: target.sub } : {}) });
    api<BranchList>(`/api/twb/branches?${q}`).then(
      (list) => {
        if (cancelled) return;
        if (!list.repo) return setBranches({ key: branchKey, state: "loading", value: "", note: "La carpeta no es un repositorio git: la tarea no puede ir en un worktree.", again: false });
        if (!list.branches.length) return without(list.fetchError ? `No hay ramas de origin: ${list.fetchError.replace(/\.$/, "")}.` : "origin no tiene ramas de las que partir.");
        const remembered = memory.places[place]?.base;
        const value = remembered && list.branches.includes(remembered) ? remembered : (list.base ?? list.branches[0]!);
        setBranches({ key: branchKey, state: "ready", list: list.branches, base: list.base, value, note: list.fetchError ? `No se han podido actualizar las ramas: ${list.fetchError}` : "", again: false });
      },
      (e: Error) => without(`No se han podido leer las ramas: ${e.message.replace(/\.$/, "")}.`),
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchKey]);

  const wtProblem = wt ? worktreeNameProblem(wtName.trim()) : null;
  const baseReady = !wt || branches?.state === "ready";
  const blocked = !!busy || !target || (!prompt.trim() && !wt) || !!wtProblem || !baseReady;

  const pickHost = (id: string) => {
    setHost(id);
    setFolder("");
    propose(hosts?.find((h) => h.id === id), "", hosts ?? []);
  };
  const pickFolder = (key: string) => {
    setFolder(key);
    propose(current, key, hosts ?? []);
  };

  const add = async (run: "queue" | "now") => {
    if (blocked || !target) return;
    setBusy(run);
    setError(null);
    const worktree = wt ? wtName.trim() : undefined;
    const base = worktree && branches?.value ? branches.value : undefined;
    try {
      // El destino va tal cual: { folder, sub? } o { temp: true }, los campos que espera el servidor.
      const r = await api<TaskAdded>("/api/twb/tasks", {
        method: "POST",
        body: { id: messageId, host, ...target, prompt: prompt.trim(), agent, skipPermissions: skip, worktree, base, run },
      });
      // Como la extensión: la rama base se recuerda aunque la siguiente tarea no vaya en un worktree.
      const keepBase = base ?? memory.places[place]?.base;
      const next: Memory = {
        places: { ...memory.places, [place]: keepBase ? { host, folder, base: keepBase } : { host, folder } },
        agents: { ...memory.agents, [agentKey(host, folder)]: agent },
        // Como la extensión: lo que valía la casilla para esta tarea (una temporal, sin worktree).
        worktree: wt,
        skipPermissions: skip,
      };
      localStorage.setItem(MEMORY_KEY, JSON.stringify(next));
      const n = notices(r, current?.name ?? host);
      onDone(n.text, n.error);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void add("now");
  };

  let note = "";
  if (hosts && !hosts.some((h) => h.status === "ok")) note = "Ninguna máquina está conectada a twb ahora mismo.";
  else if (current?.foldersError) note = `No se han podido leer las carpetas: ${current.foldersError}`;
  else if (current && !groups.length && !offerTemp) note = "Esta máquina no tiene carpetas en Ajustes › Carpetas de twb.";

  return (
    <dialog
      ref={ref}
      className="twb-dialog"
      onClose={onClose}
      aria-labelledby="twb-title"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void add("now");
        }
      }}
    >
      <form className="stack small" onSubmit={submit}>
        <div className="twb-head">
          <h2 id="twb-title">Añadir una tarea a twb</h2>
          <p className="muted twb-subject">{subject || "(sin asunto)"}</p>
        </div>
        {!hosts && !error && <p className="muted">Cargando máquinas…</p>}
        {hosts && (
          <>
            <div className="field">
              <label htmlFor="twb-host">Máquina</label>
              <select id="twb-host" value={host} onChange={(e) => pickHost(e.target.value)}>
                {!host && <option value="">Ninguna conectada</option>}
                {hosts.map((h) => (
                  <option key={h.id} value={h.id} disabled={h.status !== "ok"}>
                    {h.status === "ok" ? h.name : `${h.name} (sin conexión)`}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="twb-folder">Carpeta</label>
              <select id="twb-folder" value={folder} onChange={(e) => pickFolder(e.target.value)} autoFocus={!folder}>
                <option value="" disabled>
                  Elige una carpeta…
                </option>
                {offerTemp && <option value={TEMP_KEY}>Carpeta temporal</option>}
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
              {note && <small className="muted">{note}</small>}
              {temp && <small className="muted">Para usar y tirar: una carpeta nueva en la carpeta temporal de la máquina, que se borra al cerrar su espacio.</small>}
            </div>
            <div className="field">
              <label htmlFor="twb-agent">Agente</label>
              <select
                id="twb-agent"
                value={agent}
                onChange={(e) => {
                  setAgent(e.target.value as AgentId);
                  setPicked(e.target.value as AgentId);
                }}
              >
                {agentOffer.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {agentOffer.length === 1 && <small className="muted">Actualiza el hub para lanzar Antigravity</small>}
            </div>
            <div className="field">
              <label htmlFor="twb-prompt">Prompt</label>
              <textarea id="twb-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              <small className="muted">{"{url}"} se cambia por el enlace al correo, con el que el agente lo lee por el MCP del correo.</small>
            </div>
            {!temp && (
              <label className="twb-check">
                <input type="checkbox" checked={inWorktree} onChange={(e) => setInWorktree(e.target.checked)} />
                <span>En un worktree nuevo</span>
              </label>
            )}
            {wt && (
              <>
                <div className="field">
                  <label htmlFor="twb-wt">Worktree (y rama)</label>
                  <input id="twb-wt" value={wtName} onChange={(e) => setWtName(e.target.value)} autoComplete="off" spellCheck={false} />
                  {wtProblem && <small className="form-error">{wtProblem}</small>}
                </div>
                <div className="field">
                  <label htmlFor="twb-base">Rama base (de origin)</label>
                  <div className="row">
                    <select
                      id="twb-base"
                      value={branches?.value ?? ""}
                      disabled={!branches?.list?.length}
                      onChange={(e) => branches && setBranches({ ...branches, value: e.target.value })}
                    >
                      {!branches && <option value="">Elige primero la carpeta</option>}
                      {branches?.state === "loading" && <option value="">{branches.note ? "No es un repositorio git" : "Cargando ramas…"}</option>}
                      {branches?.state === "ready" && !branches.list?.length && <option value="">Sin rama base</option>}
                      {branches?.list?.map((b) => (
                        <option key={b} value={b}>
                          {b === branches.base ? `${b} · base del proyecto` : b}
                        </option>
                      ))}
                    </select>
                    {branches?.again && (
                      <button type="button" className="ghost" onClick={() => setReread((n) => n + 1)}>
                        Volver a leer
                      </button>
                    )}
                  </div>
                  {branches?.note && <small className="muted">{branches.note}</small>}
                </div>
              </>
            )}
            <label className="twb-check">
              <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
              <span>
                Saltar permisos <code>--dangerously-skip-permissions</code>
              </span>
            </label>
          </>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="row twb-actions">
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <span className="spacer" />
          <button type="button" className="secondary" disabled={blocked} onClick={() => void add("queue")}>
            {busy === "queue" ? "Añadiendo…" : "A la cola"}
          </button>
          <button type="submit" className="primary" disabled={blocked} title="Ctrl+Enter">
            {busy === "now" ? "Lanzando…" : "Ejecutar ya"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
