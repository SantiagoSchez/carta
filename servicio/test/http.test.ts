import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSettings } from "../src/config.js";
import { resolveAttachments } from "../src/drafts.js";
import { createHttpServer } from "../src/http.js";
import { FileSecretStore } from "../src/secrets.js";
import { APP_VERSION, UpdateChecker } from "../src/updates.js";
import { Uploads } from "../src/uploads.js";
import { KEY_MS, viewKeyValid } from "../src/viewkeys.js";
import { Auth } from "../src/auth.js";
import type { ServerContext } from "../src/http.js";
import { encodeId } from "../src/messages.js";
import { Prefs } from "../src/prefs.js";
import { Store } from "../src/store.js";
import { Scheduled } from "../src/scheduled.js";
import { Snoozer } from "../src/snooze.js";
import { Syncer } from "../src/sync.js";

function serverContext(dir: string): ServerContext {
  const secrets = new FileSecretStore(dir);
  const ctx = { settings: loadSettings(dir), secrets, dataDir: dir, uploads: new Uploads(dir), store: new Store(":memory:"), prefs: new Prefs(dir), auth: new Auth(dir, secrets), updates: new UpdateChecker(dir) } as ServerContext;
  ctx.syncer = new Syncer({ store: ctx.store, secrets, settings: () => ctx.settings });
  ctx.scheduled = new Scheduled(ctx);
  return ctx;
}

const MCP = "token-mcp";
const ADMIN = "token-admin";
let dir: string;
let base: string;
let ctx: ServerContext;
let close: () => void;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "mail-http-"));
  ctx = serverContext(dir);
  const server = createHttpServer(ctx, { mcpToken: MCP, adminToken: ADMIN, commit: "abc123", webDir: join(dir, "web") });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

const api = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(base + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
  });

describe("enlaces firmados para ver adjuntos", () => {
  it("abren sin sesión ese fichero y ningún otro, hasta que caducan", async () => {
    const [a, b] = [ctx.uploads.put("a.pdf", Buffer.from("%PDF-a")), ctx.uploads.put("b.pdf", Buffer.from("%PDF-b"))];
    const path = `/api/uploads/${a.id}`;
    const signed = await api("/api/view-keys", { method: "POST", token: ADMIN, body: JSON.stringify({ paths: [path, "/api/mailboxes"] }) });
    const { keys } = (await signed.json()) as { keys: Record<string, string> };
    expect(Object.keys(keys)).toEqual([path]);
    const key = encodeURIComponent(keys[path]!);
    const ok = await api(`${path}?key=${key}`);
    expect([ok.status, ok.headers.get("content-type"), await ok.text()]).toEqual([200, "application/pdf", "%PDF-a"]);
    for (const other of [path, `${path}?key=${key}x`, `/api/uploads/${b.id}?key=${key}`, `/api/mailboxes?key=${key}`]) expect((await api(other)).status).toBe(401);
    expect((await api(`${path}?key=${key}`, { method: "DELETE" })).status).toBe(401);
    expect((await api("/api/view-keys", { method: "POST", body: JSON.stringify({ paths: [path] }) })).status).toBe(401);
    expect(viewKeyValid(path, keys[path]!, Date.now() + KEY_MS + 1)).toBe(false);
  });
});

describe("posponer por la API", () => {
  it("pospone una conversación de la bandeja, y con null la devuelve", async () => {
    ctx.snoozer = new Snoozer(ctx);
    ctx.store.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 1 });
    ctx.store.insert([
      {
        account: "estudio", folder: "INBOX", uidValidity: "7", uid: 900, messageId: "<pospuesto@x.example>", inReplyTo: null, references: null, date: Date.now(), from: null, to: [], cc: [],
        subject: "Pospuesto", seen: true, flagged: false, answered: false, draft: false, labels: [], size: 1, snippet: "", bodyText: "", bodyHtml: null, attachments: [], inline: [],
      },
    ]);
    const id = encodeURIComponent(encodeId({ account: "estudio", folder: "INBOX", uidValidity: "7", uid: 900 }));
    const post = (body: unknown, token = ADMIN) => api(`/api/messages/${id}/snoozed`, { method: "POST", token, body: JSON.stringify(body) });
    const listed = async () => ((await (await api("/api/messages?view=snoozed", { token: ADMIN })).json()) as { messages: { subject: string }[] }).messages.map((m) => m.subject);
    try {
      const at = new Date(Date.now() + 3_600_000).toISOString();
      expect((await post({ at }, MCP)).status).toBe(401);
      expect((await post({})).status).toBe(400);
      expect(await (await post({ at })).json()).toEqual({ ok: true, snoozedUntil: at });
      expect(await listed()).toEqual(["Pospuesto"]);
      expect(await (await post({ at: null })).json()).toEqual({ ok: true, snoozedUntil: null });
      expect(await listed()).toEqual([]);
    } finally {
      ctx.store.delete("estudio", "INBOX", [900]);
    }
  });
});

describe("correos programados por la API", () => {
  it("se programan, se cambian de hora y se eliminan", async () => {
    const { settings } = ctx;
    ctx.settings = { ...settings, accounts: [{ ...account, smtp: { host: "smtp.estudio.example", port: 465, secure: true } }] } as unknown as typeof settings;
    const call = (method: string, path = "", body?: unknown) => api(`/api/scheduled${path}`, { method, token: ADMIN, ...(body ? { body: JSON.stringify(body) } : {}) });
    try {
      const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
      const mail = { account: "estudio", to: ["ana@cliente.example"], subject: "Informe", html: "<p>Hola</p>" };
      expect((await call("POST", "", mail)).status).toBe(400);
      const { id } = (await (await call("POST", "", { ...mail, at: at(1) })).json()) as { id: string };
      const later = at(2);
      expect((await call("PUT", `/${id}`, { at: later })).status).toBe(200);
      expect(((await (await call("GET")).json()) as { items: unknown[] }).items).toMatchObject([{ id, at: later, state: "waiting" }]);
      expect(((await (await api("/api/mailboxes", { token: ADMIN })).json()) as { scheduled: unknown }).scheduled).toEqual({ total: 1, failed: 0 });
      expect((await api("/api/scheduled")).status).toBe(401);
      expect((await api("/api/scheduled", { token: MCP })).status).toBe(401);
      expect((await call("DELETE", `/${id}`)).status).toBe(200);
      expect((await call("DELETE", `/${id}`)).status).toBe(404);
    } finally {
      ctx.settings = settings;
    }
  });
});

const account = {
  id: "estudio",
  name: "Estudio",
  address: "s@estudio.example",
  fromName: "Alex",
  imap: { host: "ex.mail.ovh.net" },
  auth: { type: "password" },
};

describe("público", () => {
  it("/api/version responde sin token y sin cuentas (primer despliegue)", async () => {
    const res = await api("/api/version");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ commit: "abc123", version: APP_VERSION });
  });
});

describe("tokens", () => {
  it("la API pide el token de administración, y el del MCP no la abre", async () => {
    expect((await api("/api/accounts")).status).toBe(401);
    expect((await api("/api/accounts", { token: MCP })).status).toBe(401);
    expect((await api("/api/accounts", { token: ADMIN })).status).toBe(200);
  });

  it("el MCP pide su token, y el de administración no lo abre", async () => {
    expect((await api("/mcp", { method: "POST", token: ADMIN, body: "{}" })).status).toBe(401);
  });
});

describe("sin tokens", () => {
  it("arranca igual: /api/version responde, el MCP queda cerrado con 503 y la API pide sesión", async () => {
    const server = createHttpServer(serverContext(dir), { commit: "def456" });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(`${url}/api/version`)).json()).toEqual({ commit: "def456", version: APP_VERSION });
      expect((await fetch(`${url}/mcp`, { method: "POST", body: "{}" })).status).toBe(503);
      expect((await fetch(`${url}/api/accounts`)).status).toBe(401);
    } finally {
      server.close();
    }
  });
});

describe("subidas de adjuntos", () => {
  it("sube un fichero sin token a una dirección de un solo uso y deja adjuntarlo", async () => {
    const uploads = new Uploads(dir);
    const { id } = uploads.create("../../informe final.pdf");
    expect((await api(`/upload/${id}`, { method: "PUT", body: "%PDF-1.7 contenido" })).status).toBe(200);
    expect((await api(`/upload/${id}`, { method: "PUT", body: "otra vez" })).status).toBe(409);
    expect((await api(`/upload/${"x".repeat(32)}`, { method: "PUT", body: "x" })).status).toBe(404);
    const up = uploads.get(id);
    expect(up.filename).toBe("informe final.pdf"); // sin rutas
    expect(readFileSync(up.path, "utf8")).toBe("%PDF-1.7 contenido");

    const { attachments, names } = await resolveAttachments(
      [{ upload_id: id }, { filename: "a.txt", content_base64: Buffer.from("hola").toString("base64") }],
      { settings: loadSettings(dir), secrets: new FileSecretStore(dir), uploads },
    );
    expect(names).toEqual(["informe final.pdf", "a.txt"]);
    expect(attachments[0]?.path).toBe(up.path);
  });

  it("no deja adjuntar una subida reservada que aún no se ha subido", async () => {
    const uploads = new Uploads(dir);
    const { id } = uploads.create("x.txt");
    expect(() => uploads.get(id)).toThrow(/aún no se ha subido/);
  });

  it("ofrece un adjunto para bajarlo sin token durante una hora, y solo lo ofrecido", async () => {
    const uploads = new Uploads(dir);
    const { id } = uploads.offer("Factura diciembre.pdf", Buffer.from("%PDF-1.7 factura"), "application/pdf");
    const res = await fetch(`${base}/download/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''Factura%20diciembre.pdf");
    expect(await res.text()).toBe("%PDF-1.7 factura");
    expect((await fetch(`${base}/download/${id}`)).status).toBe(200); // se puede repetir mientras vale

    // Una subida de Claude no se puede bajar por esta vía, ni una dirección inventada, ni una caducada.
    const { id: upload } = uploads.create("mio.txt");
    expect((await fetch(`${base}/download/${upload}`)).status).toBe(404);
    expect((await fetch(`${base}/download/${"x".repeat(32)}`)).status).toBe(404);
    expect(() => uploads.download(id, Date.now() + 61 * 60_000)).toThrow(/caducado/);
  });

  it("borra a las 24 horas lo subido", () => {
    const uploads = new Uploads(dir);
    const { id } = uploads.create("viejo.txt");
    uploads.cleanup(Date.now() + 25 * 60 * 60_000);
    expect(() => uploads.get(id)).toThrow(/No existe/);
  });
});

describe("cuentas y firmas", () => {
  it("guarda cuentas, rechaza las no válidas y la contraseña queda en un fichero 0600", async () => {
    const bad = await api("/api/accounts", { method: "PUT", token: ADMIN, body: JSON.stringify({ accounts: [{ id: "X" }] }) });
    expect(bad.status).toBe(400);

    const put = await api("/api/accounts", { method: "PUT", token: ADMIN, body: JSON.stringify({ accounts: [account] }) });
    expect(put.status).toBe(200);
    const pw = await api("/api/accounts/estudio/password", { method: "PUT", token: ADMIN, body: JSON.stringify({ password: "x" }) });
    expect(pw.status).toBe(200);

    const got = (await (await api("/api/accounts", { token: ADMIN })).json()) as { accounts: { id: string }[]; secrets: unknown };
    expect(got.accounts.map((a) => a.id)).toEqual(["estudio"]);
    expect(got.secrets).toEqual({ estudio: { password: true } });
    expect(JSON.stringify(got)).not.toContain('"x"'); // la contraseña nunca se devuelve
    expect(statSync(join(dir, "secrets.json")).mode & 0o777).toBe(0o600);
  });

  it("guarda y lee una firma, y rechaza la que enlaza imágenes que no existen", async () => {
    const html = '<p>Alex</p><img src="data:image/png;base64,iVBORw0KGgo=">';
    expect((await api("/api/signatures/estudio/new", { method: "PUT", token: ADMIN, body: JSON.stringify({ html }) })).status).toBe(200);
    expect(await (await api("/api/signatures/estudio/new", { token: ADMIN })).json()).toEqual({ html });
    const bad = await api("/api/signatures/estudio/reply", { method: "PUT", token: ADMIN, body: JSON.stringify({ html: '<img src="no.png">' }) });
    expect(bad.status).toBe(400);
    expect((await api("/api/signatures/estudio/otra", { token: ADMIN })).status).toBe(404);
    expect((await api("/api/signatures/nadie/new", { token: ADMIN })).status).toBe(404);
  });

  it("sirve el resultado del despliegue que escribe el servidor", async () => {
    expect((await api("/api/deploy", { token: ADMIN })).status).toBe(404);
    writeFileSync(join(dir, "despliegue.json"), JSON.stringify({ commit: "abc123", estado: "ok" }));
    expect(await (await api("/api/deploy", { token: ADMIN })).json()).toEqual({ commit: "abc123", estado: "ok" });
  });
});

describe("login de la PWA", () => {
  const login = (password: string) => api("/api/login", { method: "POST", body: JSON.stringify({ password }) });
  const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  const withCookie = (cookie: string, path: string, init: RequestInit = {}) =>
    fetch(base + path, { ...init, headers: { "Content-Type": "application/json", Cookie: cookie, ...(init.headers as Record<string, string>) } });

  it("sin contraseña fijada no deja entrar, y la fija el token de administración", async () => {
    expect(await (await api("/api/session")).json()).toEqual({ authenticated: false, passwordSet: false });
    expect((await login("lo-que-sea-largo")).status).toBe(409);
    const short = await api("/api/auth/password", { method: "PUT", token: ADMIN, body: JSON.stringify({ password: "corta" }) });
    expect(short.status).toBe(400);
    const set = await api("/api/auth/password", { method: "PUT", token: ADMIN, body: JSON.stringify({ password: "una contraseña larga" }) });
    expect(set.status).toBe(200);
  });

  it("con la contraseña buena da una cookie segura que abre la API", async () => {
    expect((await login("otra")).status).toBe(401);
    const res = await login("una contraseña larga");
    expect(res.status).toBe(200);
    const header = res.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^mail_session=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=7776000$/);
    const cookie = cookieOf(res);
    expect(await (await withCookie(cookie, "/api/session")).json()).toEqual({ authenticated: true, passwordSet: true });
    expect((await withCookie(cookie, "/api/mailboxes")).status).toBe(200);
    expect((await withCookie("mail_session=inventada", "/api/mailboxes")).status).toBe(401);
  });

  it("con la cookie, lo que cambia algo pide la cabecera de la PWA", async () => {
    const cookie = cookieOf(await login("una contraseña larga"));
    expect((await withCookie(cookie, "/api/sync", { method: "POST" })).status).toBe(403);
    expect((await withCookie(cookie, "/api/sync", { method: "POST", headers: { "X-Mail-Client": "pwa" } })).status).toBe(200);
  });

  it("cerrar sesión invalida la cookie", async () => {
    const cookie = cookieOf(await login("una contraseña larga"));
    await withCookie(cookie, "/api/logout", { method: "POST", headers: { "X-Mail-Client": "pwa" } });
    expect((await withCookie(cookie, "/api/mailboxes")).status).toBe(401);
  });

  it("cambiar la contraseña con sesión pide la actual y cierra todas las sesiones", async () => {
    const cookie = cookieOf(await login("una contraseña larga"));
    const h = { "X-Mail-Client": "pwa" };
    const wrong = await withCookie(cookie, "/api/auth/password", { method: "PUT", headers: h, body: JSON.stringify({ current: "no", password: "nueva contraseña larga" }) });
    expect(wrong.status).toBe(403);
    const okRes = await withCookie(cookie, "/api/auth/password", { method: "PUT", headers: h, body: JSON.stringify({ current: "una contraseña larga", password: "nueva contraseña larga" }) });
    expect(okRes.status).toBe(200);
    expect((await withCookie(cookie, "/api/mailboxes")).status).toBe(401);
    expect((await login("nueva contraseña larga")).status).toBe(200);
  });
});

describe("la PWA estática", () => {
  it("sirve index.html para sus rutas, con una CSP estricta, y 404 para ficheros que no existen", async () => {
    mkdirSync(join(dir, "web", "assets"), { recursive: true });
    writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>Correo</title>");
    writeFileSync(join(dir, "web", "assets", "app-123.js"), "console.log(1)");
    const page = await fetch(`${base}/bandeja/uni`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Correo</title>");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(page.headers.get("cache-control")).toBe("no-cache");
    expect(page.headers.get("content-security-policy")).toContain("frame-src 'self';");
    const asset = await fetch(`${base}/assets/app-123.js`);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${base}/assets/no-existe.js`)).status).toBe(404);
    expect((await fetch(`${base}/..%2f..%2fetc%2fpasswd`)).status).not.toBe(200);
  });

  it("con twb conectado, su política deja enseñar el diálogo de la dirección de Ajustes", async () => {
    ctx.secrets.set("twb.token", "twbt_x");
    const put = (url: unknown) => api("/api/twb/browser-url", { method: "PUT", token: ADMIN, body: JSON.stringify({ url }) });
    const policy = async () => (await fetch(`${base}/bandeja`)).headers.get("content-security-policy");
    expect(await (await put("twb.example.com/panel")).json()).toMatchObject({ configured: true, browserUrl: "https://twb.example.com" });
    expect(await policy()).toContain("frame-src 'self' https://twb.example.com;");
    expect((await put("no vale")).status).toBe(400);
    expect((await put(7)).status).toBe(400);
    expect(await policy()).toContain("https://twb.example.com;");
    expect((await put("")).status).toBe(200);
    expect(await policy()).not.toContain("twb.example.com");
    ctx.secrets.delete("twb.token");
  });
});


describe("imágenes de fuera (dirección exacta y dominio)", () => {
  it("admite direcciones exactas, dominios y excepciones bloqueadas con prioridad", async () => {
    const prefs = new Prefs(mkdtempSync(join(tmpdir(), "prefs-remote-")));
    prefs.setRemoteImages("Ana@Ejemplo.es", true);
    prefs.setRemoteImages("universidad.example", true);
    prefs.setRemoteImages("@estudio.example", true);
    expect(prefs.remoteImages()).toEqual(["*@estudio.example", "*@universidad.example", "ana@ejemplo.es"]);
    expect(prefs.remoteRuleFor("ana@ejemplo.es")).toBe("ana@ejemplo.es");
    expect(prefs.remoteRuleFor("rector@UNIVERSIDAD.EXAMPLE")).toBe("*@universidad.example");
    expect(prefs.allowsRemote("s@estudio.example")).toBe(true);
    expect(prefs.allowsRemote("nadie@otro.es")).toBe(false);

    // Excepción bloqueada tiene prioridad sobre *@universidad.example
    prefs.setBlockedRemoteImages("Boletin@UNIVERSIDAD.example", true);
    expect(prefs.remoteStatusFor("boletin@universidad.example")).toEqual({ allowed: false, rule: "boletin@universidad.example", blocked: true });
    expect(prefs.allowsRemote("boletin@universidad.example")).toBe(false);
    expect(prefs.allowsRemote("rector@universidad.example")).toBe(true);
    // Quitar la excepción devuelve el permiso heredado del dominio
    prefs.setBlockedRemoteImages("boletin@universidad.example", false);
    expect(prefs.allowsRemote("boletin@universidad.example")).toBe(true);

    prefs.setRemoteImages("*@universidad.example", false);
    expect(prefs.allowsRemote("rector@universidad.example")).toBe(false);

    const add = await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "*@universidad.example", allowed: true }) });
    expect(add.status).toBe(200);
    expect(await add.json()).toEqual({ addresses: ["*@universidad.example"], blocked: [], all: false });

    const block = await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "boletin@universidad.example", blocked: true }) });
    expect(block.status).toBe(200);
    expect(await block.json()).toEqual({ addresses: ["*@universidad.example"], blocked: ["boletin@universidad.example"], all: false });

    // Permitidas las de todos, no cuentan las reglas ni las excepciones, que se conservan
    const all = await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ all: true }) });
    expect(await all.json()).toEqual({ addresses: ["*@universidad.example"], blocked: ["boletin@universidad.example"], all: true });
    expect(new Prefs(dir).allRemoteImages()).toBe(true);
    for (const from of ["boletin@universidad.example", "nadie@otro.example", undefined]) expect(ctx.prefs.remoteStatusFor(from)).toEqual({ allowed: true, rule: null, blocked: false });
    // En Correo no deseado siguen bloqueadas, salvo las de una regla
    expect(ctx.prefs.remoteStatusFor("nadie@otro.example", true)).toEqual({ allowed: false, rule: null, blocked: false });
    expect(ctx.prefs.remoteStatusFor("rector@universidad.example", true)).toEqual({ allowed: true, rule: "*@universidad.example", blocked: false });
    const before = ctx.settings;
    ctx.settings = { ...before, accounts: [{ id: "imagenes", address: "alex@estudio.example" }] } as unknown as typeof before;
    for (const [path, specialUse, uid] of [["Entrada", "\\Inbox", 901], ["Spam", "\\Junk", 902]] as const) {
      ctx.store.setFolder({ account: "imagenes", path, specialUse, uidValidity: "1", lastSync: 1 });
      ctx.store.insert([
        {
          account: "imagenes", folder: path, uidValidity: "1", uid, messageId: `<${uid}@otro.example>`, inReplyTo: null, references: null, date: Date.now(), from: { name: "", address: "nadie@otro.example" }, to: [], cc: [],
          subject: path, seen: true, flagged: false, answered: false, draft: false, labels: [], size: 1, snippet: "", bodyText: "", bodyHtml: "<p>x</p>", attachments: [], inline: [],
        },
      ]);
      const id = encodeId({ account: "imagenes", folder: path, uidValidity: "1", uid });
      const res = (await (await api(`/api/messages/${encodeURIComponent(id)}`, { token: ADMIN })).json()) as { conversation: { remoteImages: boolean }[] };
      expect(res.conversation.map((m) => m.remoteImages), path).toEqual([path === "Entrada"]);
    }
    ctx.settings = before;
    expect((await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ all: "sí" }) })).status).toBe(400);
    await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ all: false }) });
    expect(ctx.prefs.remoteStatusFor("boletin@universidad.example").blocked).toBe(true);
    expect(ctx.prefs.allowsRemote("nadie@otro.example")).toBe(false);

    // Las excepciones bloqueadas requieren dirección exacta, no comodín
    const badBlock = await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "*@universidad.example", blocked: true }) });
    expect(badBlock.status).toBe(400);

    const bad = await api("/api/remote-images", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "no-es-valido", allowed: true }) });
    expect(bad.status).toBe(400);
  });
});

describe("reglas de correo deseado y no deseado", () => {
  it("guarda remitentes y dominios deseados/no deseados con prioridad de dirección exacta y API /api/spam-rules", async () => {
    const prefs = new Prefs(mkdtempSync(join(tmpdir(), "prefs-spam-")));
    expect(prefs.setSpamRule("Boletin@Ejemplo.es", "junk")).toEqual({ rule: "boletin@ejemplo.es", prev: "none" });
    expect(prefs.spamVerdict("boletin@ejemplo.es")).toBe("junk");
    // Pasar el mismo remitente a deseado lo saca de no deseados y devuelve el estado anterior para deshacer.
    expect(prefs.setSpamRule("boletin@ejemplo.es", "trusted")).toEqual({ rule: "boletin@ejemplo.es", prev: "junk" });
    expect(prefs.junkSenders()).toEqual([]);
    expect(prefs.trustedSenders()).toEqual(["boletin@ejemplo.es"]);
    // Regla de dominio: la dirección exacta tiene prioridad sobre el dominio.
    prefs.setSpamRule("ejemplo.es", "junk");
    expect(prefs.spamVerdict("otro@ejemplo.es")).toBe("junk");
    expect(prefs.spamVerdict("boletin@ejemplo.es")).toBe("trusted");
    // Quitar la regla.
    expect(prefs.setSpamRule("boletin@ejemplo.es", "none")).toEqual({ rule: "boletin@ejemplo.es", prev: "trusted" });
    expect(prefs.spamVerdict("boletin@ejemplo.es")).toBe("junk");

    const addTrusted = await api("/api/spam-rules", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "amigo@universidad.example", kind: "trusted" }) });
    expect(addTrusted.status).toBe(200);
    expect(await addTrusted.json()).toEqual({ trusted: ["amigo@universidad.example"], junk: [] });

    const addJunk = await api("/api/spam-rules", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "spam.test", kind: "junk" }) });
    expect(addJunk.status).toBe(200);
    expect(await addJunk.json()).toEqual({ trusted: ["amigo@universidad.example"], junk: ["*@spam.test"] });

    const badKind = await api("/api/spam-rules", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "amigo@universidad.example", kind: "otro" }) });
    expect(badKind.status).toBe(400);

    const clear = await api("/api/spam-rules", { method: "PUT", token: ADMIN, body: JSON.stringify({ address: "amigo@universidad.example", kind: "none" }) });
    expect(clear.status).toBe(200);
    expect(await clear.json()).toEqual({ trusted: [], junk: ["*@spam.test"] });
  });
});

describe("botones de twb", () => {
  it("guarda askContext en /api/twb/actions y valida el contexto en /run", async () => {
    const put = await api("/api/twb/actions", {
      method: "PUT",
      token: ADMIN,
      body: JSON.stringify({
        actions: [{ id: "borrador", name: "Borrador", host: "h1", temp: true, prompt: "Prepara borrador {url}", askContext: true }],
      }),
    });
    expect(put.status).toBe(200);
    const saved = (await put.json()) as { actions: { id: string; askContext: boolean }[] };
    expect(saved.actions).toHaveLength(1);
    expect(saved.actions[0]).toMatchObject({ id: "borrador", askContext: true });

    const badCtx = await api("/api/twb/actions/borrador/run", {
      method: "POST",
      token: ADMIN,
      body: JSON.stringify({ id: "msg-1", context: 123 }),
    });
    expect(badCtx.status).toBe(400);
  });
});

describe("enviar borrador por HTTP", () => {
  it("POST /api/messages/:id/send cierra paso al token del MCP y rechaza correos que no son borradores", async () => {
    ctx.store.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "1", lastSync: 1 });
    ctx.store.insert([
      {
        account: "estudio",
        folder: "INBOX",
        uidValidity: "1",
        uid: 77,
        messageId: "<m77@x.es>",
        inReplyTo: null,
        references: null,
        date: Date.now(),
        from: { name: "Ana", address: "ana@x.es" },
        to: [{ name: "Alex", address: "s@estudio.example" }],
        cc: [],
        subject: "Recibido",
        seen: true,
        flagged: false,
        answered: false,
        draft: false,
        labels: [],
        size: 100,
        snippet: "hola",
        bodyText: "hola",
        bodyHtml: null,
        attachments: [],
        inline: [],
      },
    ]);
    const id = encodeId({ account: "estudio", folder: "INBOX", uidValidity: "1", uid: 77 });
    expect((await api(`/api/messages/${encodeURIComponent(id)}/send`, { method: "POST", token: MCP })).status).toBe(401);
    const res = await api(`/api/messages/${encodeURIComponent(id)}/send`, { method: "POST", token: ADMIN });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Desde aquí solo se pueden enviar borradores" });
  });
});
