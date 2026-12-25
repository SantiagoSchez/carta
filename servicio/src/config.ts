// Configuración de las cuentas y del servidor, leída del directorio de datos.
//
// El directorio de datos (MAIL_DATA_DIR, por defecto ~/.local/share/carta; /data en el contenedor) guarda
// lo que no se puede reconstruir y entra en la copia de seguridad:
//   accounts.json        cuentas (sin secretos; ver accounts.example.json). Se escribe desde la API.
//   secrets.json         contraseñas y tokens que escribe el servicio, con permisos 0600
//   signatures/<cuenta>/ firmas HTML: new.html (correos nuevos), reply.html (respuestas) y sus imágenes
//   despliegue.json      resultado del último despliegue (lo escribe quien despliega, no el servicio)
// Sin accounts.json, el servicio arranca sin cuentas: así responde /api/version en el primer despliegue.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const DEFAULT_FONT_FAMILY = "Aptos, Aptos_EmbeddedFont, Aptos_MSFontService, Calibri, Helvetica, sans-serif";

const ImapServer = z.object({
  host: z.string(),
  port: z.number().int().default(993),
  secure: z.boolean().default(true),
});

const SmtpServer = z.object({
  host: z.string(),
  port: z.number().int().default(587),
  secure: z.boolean().default(false),
});

const PasswordAuth = z.object({
  type: z.literal("password"),
  // Usuario de IMAP/SMTP; si falta, la dirección de la cuenta.
  user: z.string().optional(),
});

const MicrosoftOAuth = z.object({
  type: z.literal("microsoft-oauth"),
  // Por defecto, el ID de cliente público de Thunderbird (ver «Cuentas» en README.md).
  clientId: z.string().default("9e5f94bc-e8a4-4e73-b8be-63364c29d753"),
  tenant: z.string().default("common"),
  redirectUri: z.string().default("https://localhost"),
});

export const Account = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "solo minúsculas, cifras y guiones"),
  // Cómo se nombra la cuenta en la PWA y para Claude; vacío, por su dirección.
  name: z.string().default(""),
  address: z.string().email(),
  fromName: z.string(),
  imap: ImapServer,
  smtp: SmtpServer.optional(),
  auth: z.discriminatedUnion("type", [PasswordAuth, MicrosoftOAuth]),
  // Gmail guarda la copia en Enviados al enviar por SMTP; otros servidores no.
  gmail: z.boolean().default(false),
  // La carpeta de archivo, cuando no es la que marca el servidor con \Archive (en un Exchange, «Archive» vacía mientras
  // Outlook archiva en «Archivo»). Con ella, esa es la de archivo para la PWA y para Claude, y la marcada deja de serlo.
  archiveFolder: z.string().min(1).optional(),
  // Color de la cuenta en la PWA; si falta, por orden: rojo, morado, amarillo…
  color: z.enum(["red", "purple", "yellow", "blue", "green", "teal"]).optional(),
  // Fuente del cuerpo de lo que se escribe. Por defecto, la del Outlook nuevo (Aptos 12 pt): sin ella, Outlook
  // enseña el borrador en Times New Roman.
  font: z
    .object({ family: z.string(), size: z.string() })
    .default({ family: DEFAULT_FONT_FAMILY, size: "12pt" }),
});
export type Account = z.infer<typeof Account>;

export const AccountList = z
  .array(Account)
  .refine((list) => new Set(list.map((a) => a.id)).size === list.length, "hay ids de cuenta repetidos");

const Settings = z.object({
  accounts: AccountList.default([]),
  http: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().default(8080),
    })
    .default({ host: "127.0.0.1", port: 8080 }),
});
export type Settings = z.infer<typeof Settings>;

export function dataDir(): string {
  return process.env.MAIL_DATA_DIR ?? join(homedir(), ".local", "share", "carta");
}

/** Lo que se puede volver a bajar (copia local, subidas temporales): /cache en el contenedor, fuera de la copia. */
export function cacheDir(): string {
  return process.env.MAIL_CACHE_DIR ?? join(dataDir(), "cache");
}

/** Dirección pública del servicio, para las direcciones de subida que se dan a Claude. */
export function publicUrl(): string {
  return (process.env.MAIL_PUBLIC_URL ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
}

/** Dirección pública de la imagen de seguimiento (tracking.ts); sin MAIL_TRACKING_URL, no hay seguimiento. */
export function trackingConfig(): { url: string; host: string; port: number } | null {
  const url = (process.env.MAIL_TRACKING_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || /["'<>\s?#]/.test(url)) {
    console.warn(`MAIL_TRACKING_URL no es una dirección válida («${url}»): el seguimiento queda desactivado`);
    return null;
  }
  if (url.startsWith("http:") && !/^(localhost|127\.0\.0\.1)$/.test(new URL(url).hostname)) {
    console.warn("MAIL_TRACKING_URL tiene que ser https: el seguimiento queda desactivado");
    return null;
  }
  return { url, host: process.env.MAIL_TRACKING_HOST ?? "127.0.0.1", port: Number(process.env.MAIL_TRACKING_PORT ?? 8081) };
}

export function loadSettings(dir = dataDir()): Settings {
  const path = join(dir, "accounts.json");
  let raw: unknown = {};
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      throw new Error(`No se puede leer ${path}: ${(err as Error).message}`);
    }
  }
  const parsed = Settings.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${path} no es válido:\n${z.prettifyError(parsed.error)}`);
  }
  const settings = parsed.data;
  // En el contenedor, el puerto y la interfaz los fija el entorno (compose.yaml), no el fichero.
  if (process.env.MAIL_HTTP_HOST) settings.http.host = process.env.MAIL_HTTP_HOST;
  if (process.env.MAIL_HTTP_PORT) settings.http.port = Number(process.env.MAIL_HTTP_PORT);
  return settings;
}

/** Valida y guarda la lista de cuentas en accounts.json, conservando el resto del fichero. */
export function saveAccounts(dir: string, accounts: unknown): Account[] {
  const parsed = AccountList.safeParse(accounts);
  if (!parsed.success) throw new Error(`Cuentas no válidas:\n${z.prettifyError(parsed.error)}`);
  const path = join(dir, "accounts.json");
  const current = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...current, accounts: parsed.data }, null, 2) + "\n", { mode: 0o640 });
  renameSync(tmp, path);
  return parsed.data;
}

export function findAccount(settings: Settings, id: string): Account {
  const account = settings.accounts.find((a) => a.id === id);
  if (!account) {
    const known = settings.accounts.map((a) => a.id).join(", ");
    throw new Error(`No hay ninguna cuenta «${id}». Cuentas: ${known}`);
  }
  return account;
}
