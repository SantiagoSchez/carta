// «Abrir en twb»: lanza en twb una tarea sobre un correo, a través de la API de su extensión (/api/ext/*). El token
// de acceso de twb (de lectura y escritura) vive en los secretos, con la clave twb.token o en MAIL_TWB_TOKEN, y no
// llega nunca al navegador: la PWA solo lo escribe, desde Ajustes › twb.
//
// twb no lee el correo. Recibe su origen (cuenta, Message-ID, asunto y su dirección en la PWA) y un prompt, y el agente
// que lanza lo lee con el MCP de este servicio (get_message admite esa dirección).

import { z } from "zod";
import { publicUrl } from "./config.js";
import type { SecretStore } from "./secrets.js";
import { HttpError } from "./web.js";

export const TWB_TOKEN_KEY = "twb.token";

export function twbUrl(): string {
  return (process.env.MAIL_TWB_URL ?? "http://twb.invalid").replace(/\/+$/, "");
}

/** Lo que va en el prompt donde diga {url}. */
export const URL_PLACEHOLDER = "{url}";

const bare = (messageId: string) => messageId.trim().replace(/^<(.*)>$/, "$1");

/** La dirección de un correo en la PWA: su id y, por si deja de valer (se movió de carpeta), su Message-ID. */
export function messageUrl(id: string, messageId: string | null): string {
  const p = new URLSearchParams({ m: id });
  if (messageId) p.set("mid", bare(messageId));
  return `${publicUrl()}/?${p}`;
}

/** Lo que lleva una dirección de la PWA: el id del correo y su Message-ID, si lo trae; null si no es una. */
export function parseMessageUrl(raw: string): { id: string; messageId?: string } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const id = url.searchParams.get("m");
  if (!id) return null;
  const mid = url.searchParams.get("mid");
  return mid ? { id, messageId: mid } : { id };
}

/** Un correo como lo entiende twb (el origen «mail» de sus tareas). */
export interface MailOrigin {
  kind: "mail";
  account: string;
  messageId: string;
  title: string;
  url: string;
}

export function mailOrigin(id: string, msg: { messageId: string | null; subject: string }, address: string): MailOrigin {
  if (!msg.messageId) throw new HttpError(400, "Este correo no tiene Message-ID, así que twb no puede seguirlo");
  return { kind: "mail", account: address.toLowerCase(), messageId: bare(msg.messageId), title: msg.subject.trim() || "(sin asunto)", url: messageUrl(id, msg.messageId) };
}

/** El nombre de un worktree, que es también el de su rama: como lo valida twb (shared/worktree.ts). */
const WORKTREE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const worktreeName = z
  .string()
  .max(64)
  .refine((n) => WORKTREE.test(n) && !n.startsWith("-") && !n.split("/").some((p) => p === "." || p === ".."), "Nombre de worktree no válido");

/**
 * Lo que pide la PWA para lanzar una tarea: el correo, dónde, con qué agente y con qué prompt ({url}, su dirección), como
 * el diálogo de la extensión de twb. Sin prompt solo vale con worktree.
 */
export const TaskBody = z
  .object({
    id: z.string().min(1),
    host: z.string().min(1),
    /** Una carpeta de «Nuevo espacio» (y `sub`, una de sus subcarpetas), o `temp`: una carpeta temporal nueva. */
    folder: z.string().min(1).optional(),
    sub: z.string().min(1).optional(),
    temp: z.boolean().optional(),
    prompt: z.string().max(20_000),
    agent: z.enum(["claude", "agy"]).optional(),
    skipPermissions: z.boolean().optional(),
    worktree: worktreeName.optional(),
    base: z.string().min(1).max(200).optional(),
    run: z.enum(["queue", "now"]),
  })
  .refine((b) => b.temp || b.folder, "Falta la carpeta")
  // Una carpeta temporal no es un repositorio: sin worktree, el prompt es lo único que lleva.
  .refine((b) => b.prompt.trim() || (b.worktree && !b.temp), "Falta el prompt");
export type TaskBody = z.infer<typeof TaskBody>;

/**
 * Un botón de la barra del lector (Ajustes › twb): con un toque, lanza en twb una tarea sobre el correo abierto
 * (opcionalmente pidiendo antes contexto adicional): siempre en la misma máquina y carpeta (o una temporal), con el
 * mismo agente, prompt y permisos.
 */
export const TwbAction = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/),
    name: z.string().trim().min(1, "Falta el nombre del botón").max(40, "El nombre del botón pasa de 40 caracteres"),
    host: z.string().min(1, "Falta la máquina"),
    /** Para enseñarlo (Ajustes y avisos): el nombre de la máquina y de la carpeta cuando se guardó. */
    hostName: z.string().max(100).optional(),
    place: z.string().max(200).optional(),
    folder: z.string().min(1).optional(),
    sub: z.string().min(1).optional(),
    temp: z.boolean().optional(),
    agent: z.enum(["claude", "agy"]).optional(),
    skipPermissions: z.boolean().default(false),
    /** Si está activado, al pulsar el botón se pide contexto adicional para añadirlo al prompt. */
    askContext: z.boolean().default(false),
    prompt: z.string().trim().min(1, "Falta el prompt").max(20_000),
    run: z.enum(["queue", "now"]).default("now"),
  })
  .refine((a) => a.temp || a.folder, "Falta la carpeta");
export type TwbAction = z.infer<typeof TwbAction>;

/** La lista que guarda Ajustes: un botón sin id (nuevo) lo recibe aquí. */
export function parseActions(raw: unknown): TwbAction[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > 20) throw new HttpError(400, "Como mucho, 20 botones");
  const used = new Set<string>();
  return list.map((item, i) => {
    const o = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    let id = typeof o.id === "string" && /^[a-z0-9-]{1,40}$/.test(o.id) && !used.has(o.id) ? o.id : "";
    while (!id || used.has(id)) id = `b${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 6)}`;
    used.add(id);
    const r = TwbAction.safeParse({ ...o, id });
    if (!r.success) {
      const custom = r.error.issues.find((x) => x.code === "custom" || x.path[0] === "name" || x.path[0] === "prompt" || x.path[0] === "host");
      throw new HttpError(400, `Botón ${i + 1}: ${custom?.message ?? "datos no válidos"}`);
    }
    // Una temporal no lleva carpeta; una carpeta, no es temporal.
    const a = r.data;
    return a.temp ? { ...a, folder: undefined, sub: undefined } : { ...a, temp: undefined };
  });
}

/** La tarea de un botón sobre un correo, con contexto adicional opcional que añade el usuario al pulsarlo. */
export function actionTask(action: TwbAction, messageId: string, context?: string): TaskBody {
  const extra = context?.trim();
  const prompt = extra ? `${action.prompt}\n\nContexto adicional:\n${extra}` : action.prompt;
  if (prompt.length > 20_000) throw new HttpError(400, "El prompt con el contexto pasa de 20 000 caracteres");
  return {
    id: messageId,
    host: action.host,
    ...(action.temp ? { temp: true } : { folder: action.folder, ...(action.sub ? { sub: action.sub } : {}) }),
    prompt,
    ...(action.agent ? { agent: action.agent } : {}),
    skipPermissions: action.skipPermissions,
    run: action.run,
  };
}

/** Una máquina de twb y sus carpetas de «Nuevo espacio», tal como las ofrece el diálogo. */
export interface TwbHost {
  id: string;
  name: string;
  status: string;
  error?: string;
  /** Los nombres de sus espacios abiertos, para señalar las carpetas que ya lo están. */
  spaces: string[];
  folders: { name: string; path: string; subfolders: boolean; missing: boolean; children: string[] }[];
  foldersError?: string;
  /** El agente que arranca la máquina si la tarea no dice ninguno; falta en un twb que no lanza Antigravity. */
  agent?: "claude" | "agy";
  /** Sus tareas en curso y las que admite su cola; faltan en un twb que no los da. Solo avisan: no impiden lanzar. */
  running?: number;
  limit?: number;
}

/** Las ramas de origin del repositorio de una carpeta, para la rama base de un worktree nuevo. */
export type BranchList = { repo: false } | { repo: true; branches: string[]; base?: string; fetchError?: string };

/** Lo que responde twb al añadir una tarea: dónde quedó, y lo que haya que avisar. */
export interface TaskAdded {
  place?: number;
  followed?: string;
  task: { column?: string; window?: { space: string; windowName: string }; error?: string; warnings: string[] };
}

export interface TwbStatus {
  configured: boolean;
  url: string;
  /** Lo que permite el token, si twb ha respondido. */
  access?: "read" | "write";
  error?: string;
}

/** Lo que devuelve `targets`: las máquinas y si sus tareas pueden ir a una carpeta temporal (twb 1.52 o posterior). */
export interface TwbTargets {
  hosts: TwbHost[];
  tempTasks: boolean;
}

export class Twb {
  constructor(
    private readonly secrets: SecretStore,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async call<T>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
    const token = opts.token ?? this.secrets.get(TWB_TOKEN_KEY);
    if (!token) throw new HttpError(409, "Falta el token de twb: ponlo en Ajustes › twb");
    let res: Response;
    try {
      res = await this.fetchFn(`${twbUrl()}${path}`, {
        method: opts.method ?? "GET",
        headers: { Authorization: `Bearer ${token}`, ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new HttpError(502, `twb no responde en ${twbUrl()}: ${(err as Error).message}`);
    }
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    if (res.ok) return data as T;
    const said = data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string" ? (data as { error: string }).error : undefined;
    // Un 401 de twb no es la sesión de la PWA (que saldría a iniciar sesión): es el token de twb.
    if (res.status === 401) throw new HttpError(502, "twb no acepta el token: puede que se haya revocado (Ajustes › twb)");
    if (res.status === 403) throw new HttpError(502, said ?? "El token de twb no tiene permiso para esto");
    if (res.status === 404) throw new HttpError(502, "twb no conoce esta ruta: ¿está actualizado?");
    // Los 400 y 409 (un dato que falta, la tarea repetida, el tablero lleno) son de quien pide: se pasan tal cual.
    if (res.status === 400 || res.status === 409) throw new HttpError(res.status, said ?? `twb responde ${res.status}`);
    throw new HttpError(502, said ?? `twb responde ${res.status}`);
  }

  /** Si hay token, sin preguntar a twb. */
  configured(): TwbStatus {
    return { configured: !!this.secrets.get(TWB_TOKEN_KEY), url: twbUrl() };
  }

  async status(): Promise<TwbStatus> {
    const url = twbUrl();
    if (!this.secrets.get(TWB_TOKEN_KEY)) return { configured: false, url };
    try {
      const r = await this.call<{ access?: "read" | "write" }>("/api/ext/ping");
      return { configured: true, url, access: r?.access };
    } catch (err) {
      return { configured: true, url, error: (err as Error).message };
    }
  }

  /** Guarda un token nuevo, si twb lo acepta y es de lectura y escritura (las tareas se crean con él). */
  async setToken(token: string): Promise<TwbStatus> {
    const t = token.trim();
    if (!t) throw new HttpError(400, "Falta el token");
    const r = await this.call<{ access?: "read" | "write" }>("/api/ext/ping", { token: t });
    if (r?.access !== "write") throw new HttpError(400, "Ese token es de solo lectura: hace falta uno de lectura y escritura");
    this.secrets.set(TWB_TOKEN_KEY, t);
    return this.status();
  }

  clearToken(): void {
    this.secrets.delete(TWB_TOKEN_KEY);
  }

  async targets(): Promise<TwbTargets> {
    type Raw = {
      hosts?: {
        id: string;
        name: string;
        status: string;
        error?: string;
        spaces?: { name: string }[];
        folders?: { name: string; path: string; subfolders?: boolean; missing?: boolean; children?: string[] }[];
        foldersError?: string;
        agent?: "claude" | "agy";
        running?: number;
        limit?: number;
      }[];
      tempTasks?: boolean;
    };
    const r = await this.call<Raw>("/api/ext/targets");
    return {
      tempTasks: r?.tempTasks === true,
      hosts: (r?.hosts ?? []).map((h) => ({
        id: h.id,
        name: h.name,
        status: h.status,
        error: h.error,
        spaces: (h.spaces ?? []).map((sp) => sp.name),
        agent: h.agent,
        running: h.running,
        limit: h.limit,
        folders: (h.folders ?? []).map((f) => ({ name: f.name, path: f.path, subfolders: !!f.subfolders, missing: !!f.missing, children: f.children ?? [] })),
        foldersError: h.foldersError,
      })),
    };
  }

  /** Las ramas de origin de una carpeta de una máquina (twb hace un fetch en la máquina). */
  async branches(host: string, folder: string, sub?: string): Promise<BranchList> {
    const q = new URLSearchParams({ host, folder, ...(sub ? { sub } : {}) });
    return this.call<BranchList>(`/api/ext/branches?${q}`);
  }

  /** Pone en la cola de twb, o lanza ya, una tarea sobre un correo. */
  async addTask(origin: MailOrigin, body: TaskBody): Promise<TaskAdded> {
    const prompt = body.prompt.split(URL_PLACEHOLDER).join(origin.url).trim();
    // Como la extensión: a una carpeta temporal no van ni worktree ni rama base, digan lo que digan los campos.
    const worktree = body.temp ? undefined : body.worktree;
    const r = await this.call<{ task?: { column?: string; window?: { space: string; windowName: string }; error?: string; warnings?: string[] }; place?: number; followed?: string }>("/api/ext/tasks", {
      method: "POST",
      body: {
        origin,
        host: body.host,
        target: body.temp ? { temp: true } : body.sub ? { folder: body.folder, sub: body.sub } : { folder: body.folder },
        prompt,
        ...(body.agent ? { agent: body.agent } : {}),
        ...(body.skipPermissions ? { skipPermissions: true } : {}),
        ...(worktree ? { worktree } : {}),
        ...(worktree && body.base ? { base: body.base } : {}),
        run: body.run,
      },
    });
    const t = r?.task ?? {};
    return {
      place: r?.place,
      followed: r?.followed,
      task: { column: t.column, window: t.window ? { space: t.window.space, windowName: t.window.windowName } : undefined, error: t.error, warnings: t.warnings ?? [] },
    };
  }
}
