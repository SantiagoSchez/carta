import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { loadSettings, saveAccounts } from "../src/config.js";
import { createHttpServer, type ServerContext } from "../src/http.js";
import { decodeId, encodeId } from "../src/messages.js";
import { Prefs } from "../src/prefs.js";
import { FileSecretStore } from "../src/secrets.js";
import { Store, type StoredMessage } from "../src/store.js";
import { Scheduled } from "../src/scheduled.js";
import { Syncer } from "../src/sync.js";
import { Uploads } from "../src/uploads.js";

const folder = (path: string, specialUse?: string, ...flags: string[]) => ({ path, specialUse, delimiter: "/", flags: new Set(flags) });

// Un servidor IMAP de mentira que apunta lo que se le pide.
const imap = vi.hoisted(() => ({ list: [] as unknown[], calls: [] as unknown[][], createError: null as Error | null, mails: [] as { uid: number; labels: Set<string> }[], addOk: true }));
vi.mock("../src/imap.js", async (orig) => {
  const run = async (_a: unknown, _s: unknown, fn: (c: unknown) => Promise<unknown>) =>
    fn({
      mailbox: { uidValidity: 7n, exists: 3 },
      status: async () => ({ messages: 0 }),
      fetch: async function* () {
        yield* imap.mails;
      },
      mailboxDelete: async (path: string) => (imap.calls.push(["delete", path]), { path }),
      list: async () => imap.list,
      getMailboxLock: async () => ({ release: () => undefined }),
      messageMove: async (uids: string, to: string) => {
        imap.calls.push(["move", uids, to]);
        return { uidValidity: 8n, uidMap: new Map(uids.split(",").map((u) => [Number(u), Number(u) + 100])) };
      },
      messageFlagsAdd: async (uids: string, labels: string[]) => (imap.calls.push(["add", uids, labels]), imap.addOk),
      messageFlagsRemove: async (uids: string, labels: string[]) => (imap.calls.push(["remove", uids, labels]), true),
      mailboxCreate: async (path: string) => {
        if (imap.createError) throw imap.createError;
        imap.calls.push(["create", path]);
        return { path, created: true };
      },
    });
  return { ...(await orig<typeof import("../src/imap.js")>()), withImap: run, withConnection: run };
});

const ALL = "[Gmail]/Todos";
const msg = (over: Partial<StoredMessage>): StoredMessage => ({
  account: "estudio", folder: "INBOX", uidValidity: "7", uid: 1, messageId: null, inReplyTo: null, references: null,
  date: Date.now(), from: { name: "Ana", address: "ana@x.example" }, to: [], cc: [], subject: "Obra",
  seen: false, flagged: false, answered: false, draft: false, labels: [], size: 1, snippet: "", bodyText: "",
  bodyHtml: null, attachments: [], inline: [], ...over,
});
const idOf = (m: StoredMessage) => encodeId({ account: m.account, folder: m.folder, uidValidity: m.uidValidity, uid: m.uid });

let dir: string;
let base: string;
let ctx: ServerContext;
let close: () => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "mail-folders-"));
  const common = { fromName: "Alex", imap: { host: "imap.example" }, auth: { type: "password" } };
  saveAccounts(dir, [
    { ...common, id: "estudio", address: "alex@estudio.example" },
    { ...common, id: "gmail", address: "alex@gmail.example", gmail: true },
  ]);
  const secrets = new FileSecretStore(dir);
  ctx = { settings: loadSettings(dir), secrets, dataDir: dir, uploads: new Uploads(dir), store: new Store(":memory:"), prefs: new Prefs(dir), auth: new Auth(dir, secrets) } as ServerContext;
  ctx.syncer = new Syncer({ store: ctx.store, secrets, settings: () => ctx.settings });
  ctx.scheduled = new Scheduled(ctx);
  vi.spyOn(ctx.syncer, "syncSoon").mockImplementation(() => undefined);
  const f = (account: string, path: string, specialUse: string | null) => ctx.store.setFolder({ account, path, specialUse, uidValidity: "7", lastSync: 1 });
  f("estudio", "INBOX", "\\Inbox");
  f("estudio", "Enviados", "\\Sent");
  f("estudio", "Borradores", "\\Drafts");
  f("estudio", "Clientes", null);
  f("gmail", ALL, "\\All");
  f("gmail", "[Gmail]/Papelera", "\\Trash");
  imap.calls = [];
  imap.createError = null;
  const server = createHttpServer(ctx, { adminToken: "t", commit: "x" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterEach(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (path: string, body?: unknown) => {
  const res = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json()) as Record<string, any> };
};

describe("mover a una carpeta", () => {
  const LIST = [folder("INBOX", "\\Inbox"), folder("Enviados", "\\Sent"), folder("Papelera", "\\Trash"), folder("Clientes"), folder("Calendario"), folder("Padre", undefined, "\\Noselect")];

  it("mueve las copias del hilo que están en esa carpeta, no lo enviado, y se puede deshacer", async () => {
    imap.list = LIST;
    const a = msg({ uid: 1, messageId: "<a@x>" });
    const sent = msg({ folder: "Enviados", uid: 5, messageId: "<b@x>", inReplyTo: "<a@x>" });
    const c = msg({ uid: 2, messageId: "<c@x>", inReplyTo: "<b@x>" });
    ctx.store.insert([a, sent, c]);
    const r = await call(`/api/messages/${idOf(c)}/move`, { to: "Clientes", thread: true });
    expect(r.status).toBe(200);
    expect(imap.calls).toEqual([["move", "1,2", "Clientes"]]);
    expect(ctx.store.uids("estudio", "INBOX")).toEqual([]);
    expect(ctx.store.uids("estudio", "Enviados")).toEqual([5]);
    expect(r.data.undo.moves).toEqual([{ account: "estudio", from: "Clientes", to: "INBOX", uidValidity: "8", uids: [101, 102], messageIds: ["<a@x>", "<c@x>"] }]);
  });

  it("rechaza la carpeta en la que ya está, las que no existen y las que no son para guardar correos", async () => {
    imap.list = LIST;
    const a = msg({ uid: 1 });
    const d = msg({ folder: "Borradores", uid: 9, draft: true });
    ctx.store.insert([a, d]);
    const status = async (m: StoredMessage, to: string) => (await call(`/api/messages/${idOf(m)}/move`, { to })).status;
    expect(await status(a, "INBOX")).toBe(400);
    expect(await status(a, "Nada")).toBe(404);
    for (const to of ["Papelera", "Enviados", "Calendario", "Padre"]) expect(await status(a, to)).toBe(400);
    expect(await status(d, "Clientes")).toBe(400);
    expect(imap.calls).toEqual([]);
  });

  it("en Gmail pone la etiqueta y quita la bandeja y la etiqueta de origen, y deshacerlo devuelve cada una", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder(ALL, "\\All"), folder("Viajes"), folder("Obras")];
    const g1 = msg({ account: "gmail", folder: ALL, uid: 10, gmThreadId: "9", labels: ["Obras", "\\Inbox"] });
    const g2 = msg({ account: "gmail", folder: ALL, uid: 11, gmThreadId: "9", labels: ["Viajes", "\\Sent"] });
    const draft = msg({ account: "gmail", folder: ALL, uid: 12, gmThreadId: "9", labels: ["\\Draft"], draft: true });
    ctx.store.insert([g1, g2, draft]);
    const r = await call(`/api/messages/${idOf(g1)}/move`, { to: "Viajes", thread: true, label: "Obras" });
    expect(r.status).toBe(200);
    expect(imap.calls).toEqual([
      ["add", "10", ["Viajes"]],
      ["remove", "10", ["\\Inbox"]],
      ["remove", "10", ["Obras"]],
    ]);
    expect(ctx.store.get(decodeId(idOf(g1)))!.labels).toEqual(["Viajes"]);
    expect(ctx.store.get(decodeId(idOf(g2)))!.labels).toEqual(["Viajes", "\\Sent"]);

    imap.calls = [];
    expect((await call("/api/undo", r.data.undo)).status).toBe(200);
    expect(imap.calls).toEqual([
      ["remove", "10", ["Viajes"]],
      ["add", "10", ["\\Inbox"]],
      ["add", "10", ["Obras"]],
    ]);
  });
});

describe("acciones sobre varias conversaciones", () => {
  const LIST = [folder("INBOX", "\\Inbox"), folder("Enviados", "\\Sent"), folder("Papelera", "\\Trash"), folder("Clientes"), folder(ALL, "\\All")];
  const batch = (body: object) => call("/api/batch", body);

  it("elimina las de la misma carpeta en una sola orden, sin lo enviado, y se deshace de una vez", async () => {
    imap.list = LIST;
    const a = msg({ uid: 1, messageId: "<a@x>" });
    const a2 = msg({ uid: 2, messageId: "<a2@x>", inReplyTo: "<a@x>" });
    const sent = msg({ folder: "Enviados", uid: 5, messageId: "<s@x>", inReplyTo: "<a@x>" });
    const b = msg({ uid: 3, messageId: "<b@x>", subject: "Otra" });
    const other = msg({ uid: 4, messageId: "<c@x>", subject: "Se queda" });
    ctx.store.insert([a, a2, sent, b, other]);
    const r = await batch({ ids: [idOf(a2), idOf(b)], action: "trash", thread: true });
    expect(r.status).toBe(200);
    expect(r.data.failed).toEqual([]);
    expect(imap.calls).toEqual([["move", "1,2,3", "Papelera"]]);
    expect(ctx.store.uids("estudio", "INBOX")).toEqual([4]);
    expect(ctx.store.uids("estudio", "Enviados")).toEqual([5]);
    expect(r.data.undo.moves).toMatchObject([{ from: "Papelera", to: "INBOX", uids: [101, 102, 103] }]);
  });

  it("con varias cuentas, si una falla las demás siguen y se dice cuáles", async () => {
    // Sin carpeta de archivo, en «estudio» no se puede; en Gmail basta con quitar la etiqueta.
    imap.list = LIST;
    const a = msg({ uid: 1 });
    const g = msg({ account: "gmail", folder: ALL, uid: 10, gmThreadId: "9", labels: ["\\Inbox"] });
    ctx.store.insert([a, g]);
    const gone = idOf(msg({ uid: 77 }));
    const { data } = await batch({ ids: [idOf(a), idOf(g), gone], action: "archive", thread: true });
    expect(data.done).toEqual([idOf(g)]);
    expect(data.failed.flatMap((f: { ids: string[] }) => f.ids).sort()).toEqual([idOf(a), gone].sort());
    expect(imap.calls).toEqual([["remove", "10", ["\\Inbox"]]]);
    expect(ctx.store.uids("estudio", "INBOX")).toEqual([1]);
    expect(data.undo.labels).toHaveLength(1);
  });

  it("marca como leídas solo las que no lo están, con su hilo", async () => {
    const a = msg({ uid: 1, messageId: "<a@x>" });
    const a2 = msg({ uid: 2, messageId: "<a2@x>", inReplyTo: "<a@x>" });
    const b = msg({ uid: 3, subject: "Otra", seen: true });
    ctx.store.insert([a, a2, b]);
    expect((await batch({ ids: [idOf(a2), idOf(b)], action: "seen", thread: true })).data.failed).toEqual([]);
    expect(imap.calls).toHaveLength(1);
    expect(String(imap.calls[0]![1]).split(",").sort()).toEqual(["1", "2"]);
    expect(ctx.store.get(decodeId(idOf(a)))!.seen).toBe(true);
  });

  it("rechaza lo que no entiende", async () => {
    expect((await batch({ ids: [], action: "trash" })).status).toBe(400);
    expect((await batch({ ids: ["x"], action: "quemar" })).status).toBe(400);
    expect((await batch({ ids: ["x"], action: "move" })).status).toBe(400);
  });
});

describe("crear carpetas", () => {
  it("la crea dentro de otra y sale en la barra lateral sin esperar a la sincronización", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder("Clientes")];
    expect(await call("/api/folders", { account: "estudio", name: " Año nuevo ", parent: "Clientes" })).toEqual({ status: 200, data: { ok: true, path: "Clientes/Año nuevo" } });
    await call("/api/folders", { account: "gmail", name: "Viajes" });
    const { accounts } = (await call("/api/mailboxes")).data;
    expect(accounts[0].folders.map((f: { path: string }) => f.path)).toContain("Clientes/Año nuevo");
    expect(accounts[1].labels).toEqual(["Viajes"]);
  });

  it("rechaza nombres repetidos, con el separador o vacíos, y dice lo que responde el servidor", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder("Clientes")];
    const status = async (body: object) => (await call("/api/folders", { account: "estudio", ...body })).status;
    expect(await status({ name: "clientes" })).toBe(409);
    expect(await status({ name: "a/b" })).toBe(400);
    expect(await status({ name: "  " })).toBe(400);
    expect(await status({ name: "x", parent: "Nada" })).toBe(404);
    imap.createError = Object.assign(new Error("Command failed"), { responseText: "Cuota superada" });
    const r = await call("/api/folders", { account: "estudio", name: "x" });
    expect(r.status).toBe(502);
    expect(r.data.error).toContain("Cuota superada");
  });
});

describe("borrar carpetas", () => {
  const del = async (body: object) => {
    const res = await fetch(`${base}/api/folders`, { method: "DELETE", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: (await res.json()) as Record<string, any> };
  };

  it("lleva sus correos a la papelera y la quita de la copia", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder("Papelera", "\\Trash"), folder("Clientes")];
    ctx.store.insert([msg({ folder: "Clientes", uid: 4 })]);
    expect(await del({ account: "estudio", path: "Clientes" })).toEqual({ status: 200, data: { ok: true, moved: 3 } });
    expect(imap.calls).toEqual([["move", "1:*", "Papelera"], ["delete", "Clientes"]]);
    expect(ctx.store.folder("estudio", "Clientes")).toBeNull();
    expect(ctx.store.uids("estudio", "Clientes")).toEqual([]);
  });

  it("en Gmail solo borra la etiqueta: los correos se quedan", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder(ALL, "\\All"), folder("Obras")];
    ctx.store.addLabel("gmail", "Obras");
    const m = msg({ account: "gmail", folder: ALL, uid: 10, labels: ["Obras", "\\Inbox"] });
    ctx.store.insert([m]);
    expect((await del({ account: "gmail", path: "Obras" })).status).toBe(200);
    expect(imap.calls).toEqual([["delete", "Obras"]]);
    expect(ctx.store.get(decodeId(idOf(m)))!.labels).toEqual(["\\Inbox"]);
    expect(ctx.store.labels("gmail")).toEqual([]);
  });

  it("en Gmail, los que no tienen otra etiqueta vuelven a la bandeja; si falla, no se borra", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder(ALL, "\\All"), folder("Obras")];
    // Abierta la etiqueta, Gmail no la incluye entre las de sus correos.
    imap.mails = [{ uid: 1, labels: new Set(["\\Important"]) }, { uid: 2, labels: new Set(["Viajes"]) }, { uid: 3, labels: new Set(["\\Inbox"]) }, { uid: 4, labels: new Set(["\\Sent"]) }];
    const old = Date.now() - 200 * 86_400_000;
    const loose = msg({ account: "gmail", folder: ALL, uid: 10, date: old, labels: ["Obras", "\\Important"] });
    const other = msg({ account: "gmail", folder: ALL, uid: 11, labels: ["Obras", "Viajes"] });
    ctx.store.insert([loose, other]);
    imap.addOk = false;
    expect((await del({ account: "gmail", path: "Obras", toInbox: true })).status).toBe(502);
    imap.addOk = true;
    imap.calls = [];
    expect((await del({ account: "gmail", path: "Obras", toInbox: true })).data).toEqual({ ok: true, moved: 1 });
    expect(imap.calls).toEqual([["add", "1", ["\\Inbox"]], ["delete", "Obras"]]);
    expect(ctx.store.get(decodeId(idOf(loose)))!.labels).toEqual(["\\Important", "\\Inbox"]);
    expect(ctx.store.get(decodeId(idOf(other)))!.labels).toEqual(["Viajes"]);
    expect(ctx.store.kept("gmail", ALL)).toContain(10);
  });

  it("no borra las del sistema ni las que tienen otras dentro", async () => {
    imap.list = [folder("INBOX", "\\Inbox"), folder("Papelera", "\\Trash"), folder("Enviados", "\\Sent"), folder("Archivo", "\\Archive"), folder("Calendario"), folder("Clientes"), folder("Clientes/Norte")];
    for (const path of ["INBOX", "Papelera", "Enviados", "Archivo", "Calendario", "Clientes"]) expect((await del({ account: "estudio", path })).status).toBe(400);
    expect((await del({ account: "estudio", path: "Nada" })).status).toBe(404);
    expect(imap.calls).toEqual([]);
  });
});

describe("adjuntos del editor", () => {
  it("los enseña con su tipo y aislados, y pide sesión", async () => {
    const pdf = ctx.uploads.put("Informe año.pdf", Buffer.from("%PDF-1.7"));
    const svg = ctx.uploads.put("logo.svg", Buffer.from("<svg/>"));
    const html = ctx.uploads.put("pagina.html", Buffer.from("<script>1</script>"));
    const get = (id: string, q = "") => fetch(`${base}/api/uploads/${id}${q}`, { headers: { Authorization: "Bearer t" } });
    const p = await get(pdf.id);
    expect(p.headers.get("content-type")).toBe("application/pdf");
    expect(p.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Informe%20a%C3%B1o.pdf");
    expect(await p.text()).toBe("%PDF-1.7");
    expect((await get(svg.id)).headers.get("content-security-policy")).toContain("sandbox");
    expect((await get(html.id)).headers.get("content-type")).toBe("application/octet-stream");
    expect((await get(pdf.id, "?download=1")).headers.get("content-disposition")).toMatch(/^attachment/);
    expect((await get("x".repeat(32))).status).toBe(404);
    expect((await fetch(`${base}/api/uploads/${pdf.id}`)).status).toBe(401);
  });
});
