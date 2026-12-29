// Servidor HTTP del servicio.
//
//   GET  /health, /api/version          públicos (el despliegue se comprueba con /api/version)
//   GET  /api/session                   público: ¿hay sesión? ¿hay contraseña?
//   POST /api/login {password}, /api/logout   sesión de la PWA (cookie)
//   POST /mcp                           MCP (Streamable HTTP, sin estado), con el token MAIL_MCP_TOKEN
//   PUT  /upload/:id                    sube un adjunto a una dirección de un solo uso (prepare_attachment_upload):
//                                       sin token, vale la dirección
//   GET  /download/:id                  baja un adjunto que ofreció get_attachment del MCP: sin token, vale la
//                                       dirección, durante una hora
//   /api/…                              con sesión de la PWA o con el token MAIL_ADMIN_TOKEN:
//     PUT  /api/auth/password           {password, current}: con sesión hace falta la actual; con el token, no
//     las de la PWA (pwa.ts): buzones, correos, marcas, adjuntos, sincronización
//     GET  /api/updates                 versión en marcha y la última publicada (updates.ts)
//     PUT  /api/updates                 {enabled} busca o no versiones nuevas; {dismissed: "1.2.0"} cierra su aviso
//     GET  /api/deploy                  resultado del último despliegue (despliegue.json, lo escribe quien despliega)
//     GET  /api/logs?lines=N            últimas líneas del registro
//     GET  /api/accounts                cuentas y qué secretos tienen
//     PUT  /api/accounts                guarda la lista de cuentas {accounts: […]}
//     PUT  /api/accounts/:id/password   {password}
//     POST /api/accounts/:id/check      prueba la conexión IMAP
//     POST /api/accounts/:id/oauth/start   → {url} para iniciar sesión en Microsoft
//     POST /api/accounts/:id/oauth/redeem  {url: "https://localhost/?code=…"}
//     GET|PUT /api/signatures/:id/:kind    firma HTML (kind: new | reply), {html}
//   el resto                            la PWA (web/dist), con vuelta a index.html para sus rutas
//
// El token del MCP no abre /api (ni, más adelante, el envío), y el de administración no abre el MCP.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { clearCookie, sessionCookie, sessionToken, type Auth } from "./auth.js";
import { authorizeUrl, redeem, refreshTokenKey } from "./auth/microsoft.js";
import { findAccount, loadSettings, saveAccounts } from "./config.js";
import { withConnection } from "./imap.js";
import { recentLogs } from "./logbuf.js";
import { createMcpServer, type Context } from "./mcp.js";
import { searchMessages } from "./messages.js";
import { handlePwa, type PwaContext } from "./pwa.js";
import { mergeFolder } from "./folders.js";
import { APP_VERSION, type UpdateChecker } from "./updates.js";
import { embedImages } from "./signatures.js";
import { browserUrl, Twb } from "./twb.js";
import { UploadError } from "./uploads.js";
import { viewKeyValid } from "./viewkeys.js";
import { field, HttpError, readJson, send, tokenMatches } from "./web.js";

export interface HttpOptions {
  /** Sin token, el MCP queda cerrado con 503: el servicio arranca igual y pasa la comprobación del despliegue. */
  mcpToken?: string;
  adminToken?: string;
  commit: string;
  /** Carpeta con la PWA construida; por defecto, web/dist junto al código. */
  webDir?: string;
}

export interface ServerContext extends PwaContext {
  auth: Auth;
  updates: UpdateChecker;
}

async function handleMcp(ctx: Context, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") {
    // Sin estado: no hay sesiones que abrir (GET) ni que cerrar (DELETE).
    return send(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  }
  const body = await readJson(req, 5 * 1024 * 1024);
  const mcp = createMcpServer(ctx);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res, body);
}

const SIGNATURE_KINDS = new Set(["new", "reply"]);

async function handleAdmin(ctx: ServerContext, req: IncomingMessage, path: string, url: URL): Promise<unknown> {
  const method = req.method ?? "GET";
  const parts = path.split("/").filter(Boolean).slice(1).map(decodeURIComponent); // sin «api»
  const [resource = "", id = "", ...rest] = parts;
  // «PUT /accounts/uni/password» → «PUT /accounts/:id/password»; «/signatures/uni/new» → «/signatures/:id/:kind».
  let route = `${method} /${parts.join("/")}`;
  if (resource === "accounts" && id) route = [`${method} /accounts/:id`, ...rest].join("/");
  if (resource === "signatures" && id) route = `${method} /signatures/:id/:kind`;

  switch (route) {
    case "GET /deploy": {
      const file = join(ctx.dataDir, "despliegue.json");
      if (!existsSync(file)) throw new HttpError(404, "Aún no hay ningún despliegue registrado");
      return JSON.parse(readFileSync(file, "utf8"));
    }
    case "GET /updates":
      return ctx.updates.info;
    case "PUT /updates": {
      const body = (await readJson(req, 10_000)) as { enabled?: unknown; dismissed?: unknown } | undefined;
      if (typeof body?.enabled === "boolean") await ctx.updates.setEnabled(body.enabled);
      else if (typeof body?.dismissed === "string") ctx.updates.dismiss(body.dismissed);
      else throw new HttpError(400, "Falta «enabled» o «dismissed»");
      return ctx.updates.info;
    }
    case "GET /logs":
      return { lines: recentLogs(Number(url.searchParams.get("lines") ?? 200)) };
    case "GET /accounts":
      return {
        accounts: ctx.settings.accounts,
        secrets: Object.fromEntries(
          ctx.settings.accounts.map((a) => [
            a.id,
            a.auth.type === "password"
              ? { password: !!ctx.secrets.get(`${a.id}.password`) }
              : { connected: !!ctx.secrets.get(refreshTokenKey(a)) },
          ]),
        ),
      };
    case "PUT /accounts": {
      const accounts = (await readJson(req)) as { accounts?: unknown } | undefined;
      try {
        saveAccounts(ctx.dataDir, accounts?.accounts);
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
      ctx.settings = loadSettings(ctx.dataDir);
      console.log(`Cuentas guardadas: ${ctx.settings.accounts.map((a) => a.id).join(", ") || "(ninguna)"}`);
      ctx.syncer.requestSync();
      return { accounts: ctx.settings.accounts };
    }
    case "PUT /accounts/:id/password": {
      const account = findAccountOr404(ctx, id);
      if (account.auth.type !== "password") throw new HttpError(400, `«${id}» no usa contraseña`);
      ctx.secrets.set(`${id}.password`, field(await readJson(req), "password"));
      console.log(`Contraseña de «${id}» guardada`);
      ctx.syncer.requestSync();
      return { ok: true };
    }
    case "POST /accounts/:id/check": {
      const account = findAccountOr404(ctx, id);
      const folders = await withConnection(account, ctx.secrets, async (c) => (await c.list()).length);
      const last = await searchMessages(account, ctx.secrets, { limit: 1 });
      return { ok: true, folders, lastMessage: last[0]?.date ?? null };
    }
    case "POST /accounts/:id/folders/merge": {
      // {from, into?}: pasa los correos de «from» a «into» y borra «from» si queda vacía (ver folders.ts).
      const account = findAccountOr404(ctx, id);
      const body = (await readJson(req, 10_000)) as { from?: unknown; into?: unknown } | undefined;
      const from = typeof body?.from === "string" ? body.from : "";
      if (!from) throw new HttpError(400, "Falta «from»");
      const into = typeof body?.into === "string" && body.into ? body.into : undefined;
      const result = await mergeFolder(account, ctx.secrets, from, into);
      console.log(`Carpeta «${result.from}» de «${id}»: ${result.moved} correos a «${result.into ?? "-"}», ${result.deleted ? "borrada" : `quedan ${result.left}`}`);
      ctx.syncer.requestSync();
      return result;
    }
    case "POST /accounts/:id/oauth/start":
      return { url: authorizeUrl(findAccountOr404(ctx, id), ctx.dataDir) };
    case "POST /accounts/:id/oauth/redeem": {
      const account = findAccountOr404(ctx, id);
      const user = await redeem(account, field(await readJson(req), "url"), ctx.dataDir, ctx.secrets);
      console.log(`Sesión de Microsoft iniciada en «${id}» como ${user}`);
      ctx.syncer.requestSync();
      return { ok: true, user };
    }
    case "GET /signatures/:id/:kind":
    case "PUT /signatures/:id/:kind": {
      findAccountOr404(ctx, id);
      const kind = rest[0] ?? "";
      if (!SIGNATURE_KINDS.has(kind)) throw new HttpError(404, "La firma es «new» o «reply»");
      const dir = join(ctx.dataDir, "signatures", id);
      const file = join(dir, `${kind}.html`);
      if (method === "GET") return { html: existsSync(file) ? readFileSync(file, "utf8") : null };
      const html = (await readJson(req) as { html?: unknown } | undefined)?.html;
      if (html === null || html === "") {
        rmSync(file, { force: true });
        return { ok: true, deleted: true };
      }
      if (typeof html !== "string") throw new HttpError(400, "Falta «html»");
      try {
        embedImages(html, dir, id); // que se pueda componer antes de guardarla
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.tmp`, html);
      renameSync(`${file}.tmp`, file);
      return { ok: true };
    }
  }
  throw new HttpError(404, "not found");
}

function findAccountOr404(ctx: Context, id: string) {
  try {
    return findAccount(ctx.settings, id);
  } catch (err) {
    throw new HttpError(404, (err as Error).message);
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// La PWA no carga nada de fuera. Las imágenes y estilos remotos se permiten aquí solo porque el iframe del correo
// hereda esta política: el propio iframe los bloquea con la suya hasta que se pide «Mostrar imágenes».
// `frame` es la dirección de twb, cuyo diálogo se enseña en un iframe.
const appCsp = (frame?: string) => [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https:",
  "img-src 'self' data: blob: https: http:",
  "font-src 'self' data: https:",
  "connect-src 'self'",
  `frame-src 'self'${frame ? ` ${frame}` : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function serveStatic(webDir: string, path: string, res: ServerResponse, csp: string) {
  const root = normalize(webDir);
  let file = normalize(join(root, decodeURIComponent(path)));
  if (!file.startsWith(root + sep) && file !== root) return send(res, 404, { error: "not found" });
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // Rutas de la PWA (sin extensión): su index.html. Un fichero que falta, 404.
    if (extname(path)) return send(res, 404, { error: "not found" });
    file = join(root, "index.html");
    if (!existsSync(file)) return send(res, 404, { error: "La PWA no está construida (npm run build:web)" });
  }
  const immutable = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  createReadStream(file).pipe(res);
}

async function handleAuth(ctx: ServerContext, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path === "/api/login" && req.method === "POST") {
    const wait = ctx.auth.lockedFor();
    if (wait) {
      send(res, 429, { error: `Demasiados intentos: espera ${Math.ceil(wait / 60_000)} minutos` }, { "Retry-After": String(Math.ceil(wait / 1000)) });
      return true;
    }
    if (!ctx.auth.passwordSet()) {
      send(res, 409, { error: "Aún no hay contraseña de la PWA: fíjala con la API de administración (PUT /api/auth/password)" });
      return true;
    }
    const token = await ctx.auth.login(field(await readJson(req, 10_000), "password"), req.headers["user-agent"] ?? "");
    if (!token) {
      console.warn("Intento de entrar en la PWA con una contraseña incorrecta");
      send(res, 401, { error: "Contraseña incorrecta" });
    } else send(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(token) });
    return true;
  }
  if (path === "/api/logout" && req.method === "POST") {
    const token = sessionToken(req);
    if (token) ctx.auth.logout(token);
    send(res, 200, { ok: true }, { "Set-Cookie": clearCookie() });
    return true;
  }
  return false;
}

export function createHttpServer(ctx: ServerContext, opts: HttpOptions): Server {
  const webDir = opts.webDir ?? join(dirname(fileURLToPath(import.meta.url)), "..", "web", "dist");
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/health") return send(res, 200, { ok: true });
      if (path === "/api/version") return send(res, 200, { commit: opts.commit, version: APP_VERSION });
      const upload = /^\/upload\/([^/]+)$/.exec(path);
      if (upload) {
        if (req.method !== "PUT" && req.method !== "POST") return send(res, 405, { error: "Usa PUT (curl -T)" });
        const up = await ctx.uploads.receive(upload[1]!, req);
        console.log(`Adjunto subido: ${up.filename} (${up.size} bytes)`);
        return send(res, 200, { upload_id: up.id, filename: up.filename, size: up.size });
      }
      const download = /^\/download\/([^/]+)$/.exec(path);
      if (download) {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Usa GET" });
        const file = ctx.uploads.download(download[1]!);
        res.writeHead(200, {
          "Content-Type": file.contentType,
          "Content-Length": file.size,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        if (req.method === "HEAD") return res.end();
        createReadStream(file.path).pipe(res);
        return;
      }
      if (path === "/mcp") {
        if (!opts.mcpToken) return send(res, 503, { error: "MAIL_MCP_TOKEN no está configurado" });
        if (!tokenMatches(req, opts.mcpToken)) return send(res, 401, { error: "unauthorized" });
        return await handleMcp(ctx, req, res);
      }
      if (path.startsWith("/api/")) {
        const admin = tokenMatches(req, opts.adminToken);
        const session = !admin && ctx.auth.valid(sessionToken(req));
        if (path === "/api/session") {
          return send(res, 200, { authenticated: admin || session, passwordSet: ctx.auth.passwordSet() });
        }
        if (await handleAuth(ctx, req, res, path)) return;
        const viewing = req.method === "GET" && viewKeyValid(path, url.searchParams.get("key"));
        if (!admin && !session && !viewing) return send(res, 401, { error: "unauthorized" });
        // Con la cookie, lo que cambia algo tiene que venir de la PWA (SameSite=Strict ya lo cubre; esto es un cinturón).
        if (session && req.method !== "GET" && req.headers["x-mail-client"] !== "pwa") {
          return send(res, 403, { error: "Falta la cabecera X-Mail-Client" });
        }
        if (path === "/api/auth/password" && req.method === "PUT") {
          const body = await readJson(req, 10_000);
          if (session && !(await ctx.auth.checkPassword(field(body, "current")))) return send(res, 403, { error: "La contraseña actual no es esa" });
          try {
            await ctx.auth.setPassword(field(body, "password"));
          } catch (err) {
            return send(res, 400, { error: (err as Error).message });
          }
          console.log("Contraseña de la PWA cambiada: se han cerrado todas las sesiones");
          return send(res, 200, { ok: true }, session ? { "Set-Cookie": clearCookie() } : {});
        }
        if (await handlePwa(ctx, req, res, path, url)) return;
        return send(res, 200, await handleAdmin(ctx, req, path, url));
      }
      if (req.method === "GET" || req.method === "HEAD") return serveStatic(webDir, url.pathname, res, appCsp(new Twb(ctx.secrets).configured().configured ? browserUrl(ctx.prefs.twbBrowserUrl()) : undefined));
      send(res, 404, { error: "not found" });
    } catch (err) {
      if (err instanceof HttpError || err instanceof UploadError) {
        if (!res.headersSent) send(res, err.status, { error: err.message });
        return;
      }
      console.error(`${req.method} ${path}:`, err);
      if (!res.headersSent) send(res, 500, { error: (err as Error).message });
      else res.destroy();
    }
  });
}

export function startHttp(ctx: ServerContext, opts: HttpOptions): Server {
  const { host, port } = ctx.settings.http;
  const server = createHttpServer(ctx, opts);
  server.listen(port, host, () => console.log(`carta ${opts.commit.slice(0, 12)} escuchando en http://${host}:${port}`));
  return server;
}
