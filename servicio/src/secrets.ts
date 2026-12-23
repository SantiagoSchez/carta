// Almacén de secretos: un fichero JSON con permisos 0600 en el directorio de datos, que escribe el propio
// servicio (las contraseñas que se dan de alta desde la app y el refresh token de Microsoft, que rota en cada
// renovación). Antes que el fichero se mira el entorno: la clave «mcp.token» se lee de MAIL_MCP_TOKEN, que con
// Docker llega de .env (nunca en el repo).
//
// Claves: "<cuenta>.password", "<cuenta>.refresh_token", "mcp.token", "admin.token".

import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SecretStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** «gmail.password» → MAIL_GMAIL_PASSWORD. */
export function envName(key: string): string {
  return `MAIL_${key.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

export class FileSecretStore implements SecretStore {
  private readonly path: string;

  constructor(dir: string) {
    this.path = join(dir, "secrets.json");
  }

  private read(): Record<string, string> {
    if (!existsSync(this.path)) return {};
    return JSON.parse(readFileSync(this.path, "utf8")) as Record<string, string>;
  }

  get(key: string): string | undefined {
    // Los refresh tokens los reescribe el servicio en cada renovación: uno fijado en el entorno se quedaría viejo.
    const fromEnv = key.endsWith(".refresh_token") ? undefined : process.env[envName(key)];
    return fromEnv || this.read()[key];
  }

  delete(key: string): void {
    const data = this.read();
    if (!(key in data)) return;
    delete data[key];
    this.write(data);
  }

  set(key: string, value: string): void {
    this.write({ ...this.read(), [key]: value });
  }

  private write(data: Record<string, string>): void {
    // Se escribe a un temporal y se renombra, para no dejar el fichero a medias (el refresh token de Microsoft
    // cambia en cada renovación: perderlo obliga a volver a iniciar sesión).
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

export function requireSecret(store: SecretStore, key: string, hint: string): string {
  const value = store.get(key);
  if (!value) throw new Error(`Falta el secreto «${key}». ${hint}`);
  return value;
}
