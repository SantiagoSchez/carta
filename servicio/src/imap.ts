// Conexión IMAP por cuenta y localización de carpetas por su atributo SPECIAL-USE.

import { ImapFlow, type ListResponse, type SearchObject } from "imapflow";
import { accessToken } from "./auth/microsoft.js";
import type { Account } from "./config.js";
import { requireSecret, type SecretStore } from "./secrets.js";

export async function connect(account: Account, secrets: SecretStore, opts: { idle?: boolean } = {}): Promise<ImapFlow> {
  const user = account.auth.type === "password" ? (account.auth.user ?? account.address) : account.address;
  const auth =
    account.auth.type === "password"
      ? {
          user,
          pass: requireSecret(secrets, `${account.id}.password`, `carta secret set ${account.id}.password`),
        }
      : { user, accessToken: await accessToken(account, secrets) };
  const client = new ImapFlow({
    host: account.imap.host,
    port: account.imap.port,
    secure: account.imap.secure,
    auth,
    logger: false,
    // IDLE solo en la conexión que vigila la bandeja (watch.ts); se renueva antes de que el servidor la corte.
    disableAutoIdle: !opts.idle,
    ...(opts.idle ? { maxIdleTime: 10 * 60_000 } : {}),
  });
  // Un error de la conexión sin escuchar tiraría el proceso: se cierra y quien la use abre otra.
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch (err) {
    throw new Error(`No se puede entrar por IMAP en «${account.id}» (${account.imap.host}): ${describe(err)}`);
  }
  return client;
}

/** Los UID que cumplen la búsqueda. imapflow devuelve false si el servidor la rechaza: aquí es un error, para no confundirlo con «no hay ninguno». */
export async function searchUids(client: ImapFlow, criteria: SearchObject): Promise<number[]> {
  const uids = await client.search(criteria, { uid: true });
  if (!uids) throw new Error("El servidor ha rechazado la búsqueda");
  return uids;
}

function describe(err: unknown): string {
  const e = err as { responseText?: string; message?: string };
  return e.responseText ?? e.message ?? String(err);
}

/** Abre una conexión, ejecuta fn y la cierra pase lo que pase. */
export async function withConnection<T>(account: Account, secrets: SecretStore, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = await connect(account, secrets);
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

// Conexiones abiertas para lo que se hace desde la PWA y Claude: entrar en el servidor cuesta de 1 a 2 s (TLS, y en
// Microsoft 365 el token de Microsoft), y una operación sobre una conexión ya abierta, unas décimas. Cada cuenta tiene una;
// sus operaciones esperan turno con getMailboxLock. Se cierra tras unos minutos sin uso. La sincronización usa las
// suyas (withConnection), para no hacer esperar a quien está leyendo detrás de una vuelta larga.
const SESSION_IDLE = 4 * 60_000;
interface Session {
  key: string;
  client: Promise<ImapFlow>;
  timer?: NodeJS.Timeout;
}
const sessions = new Map<string, Session>();
let pooling = false;

/** Desde aquí, withImap reutiliza la conexión de cada cuenta (lo activa el servidor; los comandos sueltos, no). */
export function enableSessions(): void {
  pooling = true;
}

function sessionKey(account: Account): string {
  return JSON.stringify([account.imap, account.auth, account.address]);
}

function dropSession(id: string, s: Session): void {
  if (sessions.get(id) !== s) return;
  sessions.delete(id);
  clearTimeout(s.timer);
  void s.client.then((c) => c.logout().catch(() => c.close())).catch(() => undefined);
}

function openSession(account: Account, secrets: SecretStore): Session {
  const s: Session = { key: sessionKey(account), client: connect(account, secrets) };
  sessions.set(account.id, s);
  s.client.then(
    (c) => c.on("close", () => sessions.get(account.id) === s && sessions.delete(account.id)),
    () => sessions.get(account.id) === s && sessions.delete(account.id),
  );
  return s;
}

/** Ejecuta fn con la conexión abierta de la cuenta (o con una propia, si no está activado). */
export async function withImap<T>(account: Account, secrets: SecretStore, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  if (!pooling) return withConnection(account, secrets, fn);
  let s = sessions.get(account.id);
  if (s && s.key !== sessionKey(account)) {
    dropSession(account.id, s);
    s = undefined;
  }
  s ??= openSession(account, secrets);
  let client = await s.client;
  if (!client.usable) {
    dropSession(account.id, s);
    s = openSession(account, secrets);
    client = await s.client;
  }
  const session = s;
  clearTimeout(session.timer);
  try {
    return await fn(client);
  } finally {
    if (!client.usable) dropSession(account.id, session);
    else if (sessions.get(account.id) === session) {
      session.timer = setTimeout(() => dropSession(account.id, session), SESSION_IDLE);
      session.timer.unref();
    }
  }
}

/** Abre ya la conexión de la cuenta, sin esperar: al abrir un correo, para que responder o marcarlo no tenga que entrar. */
export function warmSession(account: Account, secrets: SecretStore): void {
  if (pooling && !sessions.has(account.id)) void withImap(account, secrets, async () => undefined).catch(() => undefined);
}

// Nombres que se aceptan en lugar de la ruta de la carpeta, y su atributo SPECIAL-USE.
export const SPECIAL_FOLDERS: Record<string, string> = {
  inbox: "\\Inbox",
  sent: "\\Sent",
  drafts: "\\Drafts",
  archive: "\\Archive",
  all: "\\All",
  trash: "\\Trash",
  junk: "\\Junk",
  flagged: "\\Flagged",
};

// Carpetas de Exchange que no son de correo (y sus subcarpetas), en español y en inglés.
export const NON_MAIL =
  /^(calendario|calendar|contactos|contacts|tareas|tasks|notas|notes|diario|journal|fuentes rss|rss feeds|rss subscriptions|historial de conversaciones|conversation history|problemas de sincronización|sync issues|bandeja de salida|outbox)(\/|$)/i;

// Papelera, borradores y correo no deseado que el servidor no marca con SPECIAL-USE (el Exchange de OVH, por ejemplo).
const TRASH_NAMES = /^(elementos eliminados|papelera|deleted items|trash)$/i;
const JUNK_NAMES = /^(correo no deseado|correo electrónico no deseado|spam|junk|junk e-?mail)$/i;
const DRAFTS_NAMES = /^(borradores|borrador|drafts)$/i;
const SENT_NAMES = /^(elementos enviados|enviados|sent items|sent|sent mail|sent messages)$/i;

/** SPECIAL-USE de la carpeta, o el que se deduce de su nombre. */
export function specialUseOf(f: Pick<ListResponse, "path" | "specialUse">, account?: Pick<Account, "archiveFolder">): string | null {
  // La carpeta de archivo elegida en la cuenta manda sobre la que marque el servidor.
  if (account?.archiveFolder) {
    if (f.path === account.archiveFolder) return "\\Archive";
    if (f.specialUse === "\\Archive") return null;
  }
  if (f.specialUse) return f.specialUse;
  if (f.path.toUpperCase() === "INBOX") return "\\Inbox";
  if (TRASH_NAMES.test(f.path)) return "\\Trash";
  if (JUNK_NAMES.test(f.path)) return "\\Junk";
  if (DRAFTS_NAMES.test(f.path)) return "\\Drafts";
  if (SENT_NAMES.test(f.path)) return "\\Sent";
  return null;
}

/**
 * Resuelve una carpeta: un alias de SPECIAL_FOLDERS ("drafts") o una ruta tal cual ("Proyectos/2026").
 * Las carpetas especiales se buscan por su atributo SPECIAL-USE y, si el servidor no lo anuncia (p. ej. Exchange),
 * por su nombre habitual.
 */
export async function resolveFolder(client: ImapFlow, folder: string | undefined, account?: Pick<Account, "archiveFolder">): Promise<string> {
  const name = (folder ?? "inbox").trim();
  const special = SPECIAL_FOLDERS[name.toLowerCase()];
  if (name.toLowerCase() === "inbox") return "INBOX";
  const folders = await client.list();
  // La carpeta de archivo elegida en la cuenta, si existe, en lugar de la que marca el servidor.
  if (special === "\\Archive" && account?.archiveFolder) {
    const chosen = folders.find((f) => f.path === account.archiveFolder);
    if (chosen) return chosen.path;
  }
  if (special) {
    const found = folders.find((f) => f.specialUse === special) ?? folders.find((f) => specialUseOf(f, account) === special);
    if (!found) throw new Error(`La cuenta no tiene carpeta ${special}`);
    return found.path;
  }
  const exact = folders.find((f) => f.path === name);
  if (!exact) throw new Error(`No existe la carpeta «${name}»`);
  return exact.path;
}

export function folderSummary(f: ListResponse) {
  return { path: f.path, specialUse: f.specialUse ?? null, subscribed: f.subscribed };
}
