// OAuth de Microsoft con el flujo de código de autorización y PKCE, como cliente público.
//
// Iniciar sesión son dos pasos sin nada interactivo:
//   1. authorizeUrl() da la dirección que se abre en el navegador;
//   2. el navegador acaba en https://localhost/?code=... (una página que no carga) y esa dirección se pasa a
//      redeem(), que guarda el refresh token.
// Después, accessToken() renueva el token de acceso cuando hace falta y guarda el refresh token nuevo que
// Microsoft devuelve en cada renovación.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Account } from "../config.js";
import type { SecretStore } from "../secrets.js";

// Un solo token con audiencia outlook.office.com vale para IMAP y para SMTP.
export const MICROSOFT_SCOPES = [
  "https://outlook.office.com/IMAP.AccessAsUser.All",
  "https://outlook.office.com/SMTP.Send",
  "offline_access",
  "openid",
  "profile",
];

type OAuthConfig = Extract<Account["auth"], { type: "microsoft-oauth" }>;

interface Pending {
  account: string;
  verifier: string;
  state: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

function oauthConfig(account: Account): OAuthConfig {
  if (account.auth.type !== "microsoft-oauth") {
    throw new Error(`La cuenta «${account.id}» no usa OAuth de Microsoft`);
  }
  return account.auth;
}

function endpoint(cfg: OAuthConfig, kind: "authorize" | "token"): string {
  return `https://login.microsoftonline.com/${cfg.tenant}/oauth2/v2.0/${kind}`;
}

export function refreshTokenKey(account: Account): string {
  return `${account.id}.refresh_token`;
}

export function authorizeUrl(account: Account, dataDir: string): string {
  const cfg = oauthConfig(account);
  const pending: Pending = {
    account: account.id,
    verifier: b64url(randomBytes(48)),
    state: b64url(randomBytes(16)),
  };
  writeFileSync(join(dataDir, "oauth-pending.json"), JSON.stringify(pending), { mode: 0o600 });
  const query = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: "code",
    redirect_uri: cfg.redirectUri,
    response_mode: "query",
    scope: MICROSOFT_SCOPES.join(" "),
    state: pending.state,
    code_challenge: b64url(createHash("sha256").update(pending.verifier).digest()),
    code_challenge_method: "S256",
    prompt: "select_account",
    login_hint: account.address,
  });
  return `${endpoint(cfg, "authorize")}?${query}`;
}

async function tokenRequest(cfg: OAuthConfig, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(endpoint(cfg, "token"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, scope: MICROSOFT_SCOPES.join(" "), ...form }),
  });
  const body = (await res.json()) as TokenResponse;
  if (!res.ok || !body.access_token) {
    throw new Error(`Microsoft ha rechazado el token (${res.status}): ${body.error ?? ""} ${body.error_description ?? ""}`.trim());
  }
  return body;
}

/** Canjea la dirección final del navegador y guarda el refresh token. Devuelve la cuenta con la que se entró. */
export async function redeem(account: Account, redirected: string, dataDir: string, secrets: SecretStore): Promise<string> {
  const cfg = oauthConfig(account);
  const pendingPath = join(dataDir, "oauth-pending.json");
  if (!existsSync(pendingPath)) throw new Error("No hay ningún inicio de sesión empezado: primero, la dirección.");
  const pending = JSON.parse(readFileSync(pendingPath, "utf8")) as Pending;
  rmSync(pendingPath);
  if (pending.account !== account.id) {
    throw new Error(`El inicio de sesión empezado es de la cuenta «${pending.account}», no de «${account.id}»`);
  }
  const params = new URL(redirected).searchParams;
  if (params.get("error")) {
    throw new Error(`Microsoft ha devuelto un error: ${params.get("error")} ${params.get("error_description") ?? ""}`);
  }
  if (params.get("state") !== pending.state) throw new Error("La dirección no corresponde al último inicio de sesión.");
  const tok = await tokenRequest(cfg, {
    grant_type: "authorization_code",
    code: params.get("code") ?? "",
    redirect_uri: cfg.redirectUri,
    code_verifier: pending.verifier,
  });
  if (!tok.refresh_token) throw new Error("Microsoft no ha devuelto refresh token (¿falta offline_access?)");
  secrets.set(refreshTokenKey(account), tok.refresh_token);
  cache.set(account.id, { token: tok.access_token!, expires: Date.now() + (tok.expires_in ?? 0) * 1000 });
  return idTokenUser(tok.id_token) ?? account.address;
}

function idTokenUser(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as {
      preferred_username?: string;
    };
    return claims.preferred_username;
  } catch {
    return undefined;
  }
}

const cache = new Map<string, { token: string; expires: number }>();
const inflight = new Map<string, Promise<string>>();

/** Token de acceso vigente para IMAP/SMTP, renovado si caduca en menos de cinco minutos. */
export async function accessToken(account: Account, secrets: SecretStore): Promise<string> {
  const cached = cache.get(account.id);
  if (cached && cached.expires - Date.now() > 5 * 60_000) return cached.token;
  // Una sola renovación a la vez por cuenta: dos en paralelo gastarían el mismo refresh token.
  let pending = inflight.get(account.id);
  if (!pending) {
    pending = renew(account, secrets).finally(() => inflight.delete(account.id));
    inflight.set(account.id, pending);
  }
  return pending;
}

async function renew(account: Account, secrets: SecretStore): Promise<string> {
  const cfg = oauthConfig(account);
  const refresh = secrets.get(refreshTokenKey(account));
  if (!refresh) {
    throw new Error(`La cuenta «${account.id}» no tiene sesión iniciada: carta auth url ${account.id}`);
  }
  let tok: TokenResponse;
  try {
    tok = await tokenRequest(cfg, { grant_type: "refresh_token", refresh_token: refresh });
  } catch (err) {
    throw new Error(
      `No se ha podido renovar la sesión de «${account.id}»; hay que volver a conectarla ` +
        `(carta auth url ${account.id}). ${(err as Error).message}`,
    );
  }
  if (tok.refresh_token && tok.refresh_token !== refresh) secrets.set(refreshTokenKey(account), tok.refresh_token);
  cache.set(account.id, { token: tok.access_token!, expires: Date.now() + (tok.expires_in ?? 0) * 1000 });
  return tok.access_token!;
}
