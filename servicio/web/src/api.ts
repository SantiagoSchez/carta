// Cliente de la API del servicio. La sesión va en una cookie HttpOnly; lo que cambia algo lleva X-Mail-Client.

export interface Address {
  name: string;
  address: string;
}

export interface PartRef {
  part: string;
  filename: string;
  contentType: string;
  size: number;
  cid?: string;
}

export type PgpKind = "signed" | "encrypted";

export interface MessageSummary {
  id: string;
  account: string;
  folder: string;
  date: string;
  from: Address | null;
  to: Address[];
  subject: string;
  snippet: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  labels: string[];
  pgp: PgpKind | null;
}

export interface ThreadMessageSummary {
  id: string;
  folder: string;
  date: string;
  from: Address | null;
  snippet: string;
  unread: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  hasAttachments: boolean;
  labels: string[];
  pgp: PgpKind | null;
}

export interface ConversationSummary extends MessageSummary {
  count: number;
  unreadCount: number;
  pinned: boolean;
  /** Pospuesta: cuándo vuelve a la bandeja de entrada. */
  snoozedUntil: string | null;
  /** En la bandeja de entrada, cuándo ha vuelto tras posponerla, si no ha llegado nada después. */
  returnedAt: string | null;
  participants: Address[];
  replied: boolean;
  hasDraft: boolean;
  messages?: ThreadMessageSummary[];
}

export interface FullMessage extends MessageSummary {
  cc: Address[];
  messageId: string | null;
  text: string;
  html: string | null;
  attachments: PartRef[];
  inline: PartRef[];
  /** Se muestran siempre sus imágenes: por una regla para el remitente o su dominio, o porque se permiten las de todos. */
  remoteImages: boolean;
  /** Regla que lo permite («ana@universidad.example» o «*@universidad.example»); null si no hay, o si se permiten las de todos. */
  remoteImagesRule: string | null;
  /** Dirección bloqueada explícitamente como excepción a una regla de dominio. */
  remoteImagesBlocked?: boolean;
  /** Las reacciones recibidas por correo; id es el del correo que la trajo. */
  reactions?: { id: string; emoji: string; from: Address | null; date: string }[];
}

export interface MessageDetail extends FullMessage {
  pinned: boolean;
  snoozedUntil: string | null;
  conversation: FullMessage[];
}

export interface SyncStatus {
  state: "idle" | "syncing" | "error";
  lastSync: string | null;
  lastError: string | null;
  folder: string | null;
  done: number;
  pending: number;
}

export type View = "inbox" | "sent" | "drafts" | "archive" | "trash" | "junk" | "flagged" | "snoozed";

/** Un correo programado (scheduled.ts). */
export interface ScheduledMail {
  id: string;
  account: string;
  at: string;
  state: "waiting" | "sending" | "failed";
  error: string | null;
  retryAt: string | null;
  to: string[];
  subject: string;
  snippet: string;
  attachments: string[];
}

export type AccountColor = "red" | "purple" | "yellow" | "blue" | "green" | "teal";

export interface MailboxAccount {
  id: string;
  name: string;
  address: string;
  color: AccountColor;
  gmail: boolean;
  folders: { path: string; specialUse: string | null }[];
  labels: string[];
  unread: Partial<Record<View, number>>;
  unreadFolders: Record<string, number>;
  unreadLabels: Record<string, number>;
  /** Cuántos correos hay en la copia (los últimos 90 días y los antiguos que se han pedido), leídos o no, por vista, carpeta y etiqueta. */
  totals: Partial<Record<View, number>>;
  totalFolders: Record<string, number>;
  totalLabels: Record<string, number>;
}

export interface Mailboxes {
  accounts: MailboxAccount[];
  sync: Record<string, SyncStatus>;
  /** Los correos programados que hay, y cuántos no han podido salir. */
  scheduled: { total: number; failed: number };
  /** El seguimiento de aperturas: si el servidor lo tiene configurado y si se activa solo al escribir. */
  tracking: { enabled: boolean; byDefault: boolean };
  /** Si el servidor busca fuera la foto o el logotipo de cada remitente. */
  senderImages: boolean;
}

export interface AccountConfig {
  id: string;
  name: string;
  address: string;
  fromName: string;
  imap: { host: string; port: number; secure: boolean };
  smtp?: { host: string; port: number; secure: boolean };
  auth: { type: "password"; user?: string } | { type: "microsoft-oauth"; clientId?: string; tenant?: string; redirectUri?: string };
  gmail: boolean;
  color?: AccountColor;
  font?: { family: string; size: string };
}

export interface AccountsResponse {
  accounts: AccountConfig[];
  secrets: Record<string, { password?: boolean; connected?: boolean }>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Avisa a la app cuando la sesión caduca, para volver al login. */
export const sessionEvents = new EventTarget();

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" ? { "X-Mail-Client": "pwa" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/login") sessionEvents.dispatchEvent(new Event("expired"));
    throw new ApiError(res.status, data.error ?? `Error ${res.status}`);
  }
  return data as T;
}

export function messagesQuery(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "" && v !== false) q.set(k, v === true ? "1" : String(v));
  return `/api/messages?${q}`;
}

export interface OwnPgpKey {
  account: string;
  fingerprint: string;
  keyId: string;
  userIds: string[];
  emails: string[];
  created: string;
  expires: string | null;
  publicKey: string;
  signByDefault: boolean;
}

export interface ContactPgpKey {
  fingerprint: string;
  keyId: string;
  userIds: string[];
  emails: string[];
  created: string;
  expires: string | null;
  source: "manual" | "wkd" | "keyserver";
  addedAt: string;
}

export interface PgpState {
  accounts: Record<string, OwnPgpKey | null>;
  contacts: ContactPgpKey[];
}

export interface PgpRecipientCheck {
  found: { email: string; fingerprint: string; userId: string; source: "own" | "manual" | "wkd" | "keyserver" }[];
  missing: string[];
}

export interface PgpVerifyResult {
  status: "valid" | "invalid" | "unknown";
  keyId: string | null;
  fingerprint: string | null;
  signer: string | null;
  email: string | null;
  error?: string;
}

export interface PgpReadResult {
  mode: "signed" | "encrypted" | "none";
  signature: PgpVerifyResult | null;
  decrypted?: {
    text: string;
    html: string | null;
    attachments: { index: number; filename: string; contentType: string; size: number }[];
  };
  error?: string;
}

export function partUrl(id: string, part: string, download = false): string {
  return `/api/messages/${encodeURIComponent(id)}/parts/${encodeURIComponent(part)}${download ? "?download=1" : ""}`;
}

/** Un adjunto de lo que se está escribiendo, ya subido. */
export function uploadUrl(id: string, download = false): string {
  return `/api/uploads/${encodeURIComponent(id)}${download ? "?download=1" : ""}`;
}

export function emlUrl(id: string): string {
  return `/api/messages/${encodeURIComponent(id)}/eml`;
}

export function pgpAttachmentUrl(id: string, index: number): string {
  return `/api/messages/${encodeURIComponent(id)}/pgp/attachments/${index}`;
}

/** Descarga un fichero de la API con las cookies de sesión y extrae el nombre de Content-Disposition. */
export async function fetchFile(path: string, fallbackName: string, signal?: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(path, { credentials: "same-origin", signal });
  if (!res.ok) {
    if (res.status === 401) sessionEvents.dispatchEvent(new Event("expired"));
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? `Error ${res.status}`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") ?? "";
  const utf8 = /filename\*=UTF-8''([^;\s]+)/i.exec(cd)?.[1];
  const plain = /filename="([^"]+)"/i.exec(cd)?.[1];
  let filename = fallbackName;
  if (utf8) {
    try {
      filename = decodeURIComponent(utf8);
    } catch {
      filename = plain || fallbackName;
    }
  } else if (plain) {
    filename = plain;
  }
  return { blob, filename };
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
