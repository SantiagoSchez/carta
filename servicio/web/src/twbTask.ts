// Lo que Carta le da al diálogo de twb (docs/launch-dialog.md de twb) y lo que guarda para él. Sin DOM, para probarlo
// (test/twb-task.test.ts).

/** Los agentes con nombre; de uno que no esté se enseña su id. */
const AGENTS: Record<string, string> = { claude: "Claude Code", agy: "Antigravity", copilot: "GitHub Copilot CLI" };
export const agentName = (id: string) => AGENTS[id] ?? id;

export type Target = { folder: string; sub?: string } | { temp: true };

/** Lo que el diálogo pide recordar. Se le devuelve tal cual, también lo que añada una versión posterior. */
export interface LaunchMemory {
  place?: unknown;
  [other: string]: unknown;
}

/** Lo guardado en este dispositivo: el sitio de cada cuenta y lo demás, común a todas. */
interface Kept {
  places?: Record<string, unknown>;
  [other: string]: unknown;
}

function read(saved: string | null): Kept {
  try {
    const kept = JSON.parse(saved ?? "{}") as unknown;
    return kept && typeof kept === "object" && !Array.isArray(kept) ? (kept as Kept) : {};
  } catch {
    return {};
  }
}

/** Lo recordado para una cuenta. */
export function rememberedFor(saved: string | null, account: string): LaunchMemory {
  const { places, ...rest } = read(saved);
  const place = places?.[`mail:${account}`] as { folder?: unknown } | undefined;
  // Carta guardaba la carpeta temporal como una carpeta más; el diálogo la quiere aparte.
  return { ...rest, ...(place && { place: place.folder === "temp" ? { ...place, folder: "", temp: true } : place }) };
}

/** Lo que hay que guardar tras una tarea de esa cuenta. */
export function keepFor(saved: string | null, account: string, memory: LaunchMemory): string {
  const { place, ...rest } = memory;
  const places = { ...read(saved).places, ...(place ? { [`mail:${account}`]: place } : {}) };
  return JSON.stringify({ ...rest, places });
}

/** El destino elegido en el diálogo (LaunchDestination de twb). */
export interface Destination {
  host: string;
  hostName: string;
  target: Target;
  name: string;
  agent: string;
}

/** El destino de un botón, como se guarda con él. */
export interface ActionPlace {
  host: string;
  hostName?: string;
  /** El nombre de la carpeta. */
  place?: string;
  folder?: string;
  sub?: string;
  temp?: boolean;
  agent?: string;
}

export function actionPlace(d: Destination): ActionPlace {
  const to = { host: d.host, hostName: d.hostName, agent: d.agent };
  return "temp" in d.target ? { ...to, temp: true } : { ...to, place: d.name, folder: d.target.folder, ...(d.target.sub !== undefined && { sub: d.target.sub }) };
}

/** El destino de un botón como lo recuerda el diálogo, para que se abra en él. */
export function rememberedAction(a: ActionPlace): LaunchMemory {
  const folder = a.temp ? "" : a.sub === undefined ? `folder:${a.folder}` : `sub:${a.folder}\n${a.sub}`;
  return {
    place: { host: a.host, folder, ...(a.place && { name: a.place }), ...(a.temp && { temp: true }) },
    agents: a.agent ? { [`${a.host}\t${a.temp ? "temp" : folder}`]: a.agent } : {},
  };
}

/** Lo que responde twb al añadir una tarea. */
export interface TaskAdded {
  place?: number;
  followed?: string;
  task?: { column?: string; window?: { space: string; windowName: string }; error?: string; warnings?: string[] };
}

/** Lo que se dice al añadirla (addedNotices de shared/board.ts de twb). */
export function notices(r: TaskAdded, hostName: string): { text: string; error: boolean } {
  const out: string[] = [];
  const t = r.task ?? {};
  let error = false;
  if (r.place !== undefined) out.push(`En la cola de ${hostName}: puesto ${r.place}`);
  else if (t.column === "doing" && t.window) out.push(`Lanzada en ${hostName} › ${t.window.space} · ventana «${t.window.windowName}»${r.followed ? ` · ${r.followed}` : ""}`);
  else if (t.error) {
    out.push(`No se ha podido lanzar: ${t.error.replace(/\.$/, "")}. Te espera en el tablero.`);
    error = true;
  }
  out.push(...(t.warnings ?? []));
  return { text: out.join(" · ") || "Añadida a twb", error };
}

const WORKTREE_MAX = 64;

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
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
