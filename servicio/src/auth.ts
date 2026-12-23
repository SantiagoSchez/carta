// Login de la PWA: una contraseña (su hash scrypt, en secrets.json como «pwa.password_hash») y sesiones de 90 días
// con cookie HttpOnly, Secure y SameSite=Strict. De cada sesión se guarda solo el hash del token, en
// <data>/sessions.json, para que sobrevivan a los despliegues; se alargan al usarlas.

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { SecretStore } from "./secrets.js";

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));

export const COOKIE = "mail_session";
export const SESSION_DAYS = 90;
const SESSION_MS = SESSION_DAYS * 86_400_000;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60_000;
export const MIN_PASSWORD = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return timingSafeEqual(key, expected);
}

interface Session {
  created: number;
  expires: number;
  agent: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export class Auth {
  private readonly path: string;
  private failures: number[] = [];

  constructor(
    dataDir: string,
    private readonly secrets: SecretStore,
  ) {
    this.path = join(dataDir, "sessions.json");
  }

  passwordSet(): boolean {
    return !!this.secrets.get("pwa.password_hash");
  }

  async setPassword(password: string): Promise<void> {
    if (password.length < MIN_PASSWORD) throw new Error(`La contraseña tiene que tener al menos ${MIN_PASSWORD} caracteres`);
    this.secrets.set("pwa.password_hash", await hashPassword(password));
    // Cambiar la contraseña cierra todas las sesiones.
    this.write({});
  }

  async checkPassword(password: string): Promise<boolean> {
    const hash = this.secrets.get("pwa.password_hash");
    return !!hash && (await verifyPassword(password, hash));
  }

  /** Milisegundos que faltan para poder volver a intentarlo, o 0. */
  lockedFor(now = Date.now()): number {
    this.failures = this.failures.filter((t) => now - t < LOCKOUT_MS);
    return this.failures.length >= MAX_FAILURES ? LOCKOUT_MS - (now - this.failures[0]!) : 0;
  }

  /** Comprueba la contraseña y, si vale, abre una sesión y devuelve su token. */
  async login(password: string, agent: string): Promise<string | null> {
    if (!(await this.checkPassword(password))) {
      this.failures.push(Date.now());
      return null;
    }
    this.failures = [];
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.write({ ...this.read(now), [sha256(token)]: { created: now, expires: now + SESSION_MS, agent: agent.slice(0, 200) } });
    return token;
  }

  logout(token: string): void {
    const sessions = this.read();
    delete sessions[sha256(token)];
    this.write(sessions);
  }

  /** ¿Es válida la sesión? La alarga si hace más de un día que no se alargaba. */
  valid(token: string | undefined, now = Date.now()): boolean {
    if (!token) return false;
    const sessions = this.read(now);
    const s = sessions[sha256(token)];
    if (!s) return false;
    if (s.expires - now < SESSION_MS - 86_400_000) {
      s.expires = now + SESSION_MS;
      this.write(sessions);
    }
    return true;
  }

  private read(now = Date.now()): Record<string, Session> {
    if (!existsSync(this.path)) return {};
    const all = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, Session>;
    return Object.fromEntries(Object.entries(all).filter(([, s]) => s.expires > now));
  }

  private write(sessions: Record<string, Session>): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(sessions), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

export function sessionToken(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return undefined;
}

export function sessionCookie(token: string): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
}

export function clearCookie(): string {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
