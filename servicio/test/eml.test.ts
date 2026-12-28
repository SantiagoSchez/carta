import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Auth } from "../src/auth.js";
import { loadSettings, saveAccounts } from "../src/config.js";
import { createHttpServer, type ServerContext } from "../src/http.js";
import { encodeId } from "../src/messages.js";
import { Prefs } from "../src/prefs.js";
import { emlFilename } from "../src/pwa.js";
import { FileSecretStore } from "../src/secrets.js";
import { Store } from "../src/store.js";
import { Scheduled } from "../src/scheduled.js";
import { Syncer } from "../src/sync.js";
import { Uploads } from "../src/uploads.js";

const RAW_EML = Buffer.from(
  "From: Ana <ana@ejemplo.es>\r\n" +
    "To: Alex <s@estudio.example>\r\n" +
    "Subject: =?UTF-8?Q?Reuni=C3=B3n?=\r\n" +
    "Message-ID: <msg-1@ejemplo.es>\r\n" +
    "Content-Type: text/plain; charset=utf-8\r\n" +
    "\r\n" +
    "Hola, adjunto el acta.\r\n",
  "utf8",
);

const mockImap = vi.hoisted(() => ({
  uidValidity: 42n,
  source: null as Buffer | null,
  downloads: [] as string[][],
}));

vi.mock("../src/imap.js", async (orig) => {
  const actual = await orig<typeof import("../src/imap.js")>();
  return {
    ...actual,
    withImap: vi.fn(async (_account, _secrets, fn: (client: unknown) => Promise<unknown>) => {
      const client = {
        mailbox: { uidValidity: mockImap.uidValidity },
        getMailboxLock: async () => ({ release: () => undefined }),
        downloadMany: async (_uid: string, parts: string[]) => {
          mockImap.downloads.push(parts);
          return Object.fromEntries(parts.map((p) => [p, { meta: {}, content: Buffer.from(`img${p}`) }]));
        },
        fetchOne: async () => (mockImap.source ? { uid: 7, source: mockImap.source } : false),
      };
      return fn(client);
    }),
  };
});

describe("emlFilename", () => {
  it("limpia caracteres no válidos y garantiza extensión .eml", () => {
    expect(emlFilename("Factura diciembre 2026")).toBe("Factura diciembre 2026.eml");
    expect(emlFilename('Re: Reunión: año/mes?*"<>|')).toBe("Re Reunión año mes.eml");
    expect(emlFilename("   ")).toBe("correo.eml");
    expect(emlFilename("...")).toBe("correo.eml");
    expect(emlFilename("informe.eml")).toBe("informe.eml");
    expect(emlFilename("a".repeat(150)).length).toBe(104);
  });
});

describe("GET /api/messages/:id/eml", () => {
  const ADMIN = "token-admin";
  let dir: string;
  let base: string;
  let close: () => void;
  let msgId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "mail-eml-"));
    saveAccounts(dir, [
      {
        id: "estudio",
        name: "Estudio",
        address: "s@estudio.example",
        fromName: "Alex",
        imap: { host: "ex.mail.ovh.net" },
        auth: { type: "password" },
      },
    ]);
    const secrets = new FileSecretStore(dir);
    const store = new Store(":memory:");
    store.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "42", lastSync: Date.now() });
    store.insert([
      {
        account: "estudio",
        folder: "INBOX",
        uidValidity: "42",
        uid: 7,
        messageId: "<msg-1@ejemplo.es>",
        inReplyTo: null,
        references: null,
        date: Date.UTC(2026, 11, 22, 10, 0, 0),
        from: { name: "Ana", address: "ana@ejemplo.es" },
        to: [{ name: "Alex", address: "s@estudio.example" }],
        cc: [],
        subject: "Reunión: Q4/2026",
        seen: true,
        flagged: false,
        answered: false,
        draft: false,
        labels: [],
        size: RAW_EML.length,
        snippet: "Hola, adjunto el acta.",
        bodyText: "Hola, adjunto el acta.",
        bodyHtml: '<img src="cid:logo@ejemplo.es"><img src="cid:foto@ejemplo.es">',
        attachments: [],
        inline: [
          { part: "2", filename: "logo.png", contentType: "image/png", size: 10, cid: "logo@ejemplo.es" },
          { part: "3", filename: "foto.png", contentType: "image/png", size: 10, cid: "foto@ejemplo.es" },
        ],
      },
    ]);
    msgId = encodeId({ account: "estudio", folder: "INBOX", uidValidity: "42", uid: 7 });
    const ctx = {
      settings: loadSettings(dir),
      secrets,
      dataDir: dir,
      uploads: new Uploads(dir),
      store,
      prefs: new Prefs(dir),
      auth: new Auth(dir, secrets),
    } as ServerContext;
    ctx.syncer = new Syncer({ store: ctx.store, secrets, settings: () => ctx.settings });
    ctx.scheduled = new Scheduled(ctx);
    const server = createHttpServer(ctx, { adminToken: ADMIN, commit: "abc123", webDir: join(dir, "web") });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });

  afterAll(() => {
    close?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it("exige autenticación", async () => {
    const res = await fetch(`${base}/api/messages/${encodeURIComponent(msgId)}/eml`);
    expect(res.status).toBe(401);
  });

  it("descarga el RFC 5322 completo con Content-Type message/rfc822 y nombre .eml", async () => {
    mockImap.uidValidity = 42n;
    mockImap.source = RAW_EML;
    const res = await fetch(`${base}/api/messages/${encodeURIComponent(msgId)}/eml`, {
      headers: { Authorization: `Bearer ${ADMIN}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("message/rfc822");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="Reunion Q4 2026.eml"; filename*=UTF-8''${encodeURIComponent("Reunión Q4 2026.eml")}`,
    );
    expect(Buffer.from(await res.arrayBuffer())).toEqual(RAW_EML);
  });

  it("sirve las imágenes incrustadas con una sola petición al servidor de correo", async () => {
    mockImap.uidValidity = 42n;
    const get = (part: string) => fetch(`${base}/api/messages/${encodeURIComponent(msgId)}/parts/${part}`, { headers: { Authorization: `Bearer ${ADMIN}` } });
    const [a, b] = await Promise.all([get("2"), get("3")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.headers.get("content-type")).toBe("image/png");
    expect(a.headers.get("cache-control")).toBe("private, max-age=86400");
    expect([await a.text(), await b.text()]).toEqual(["img2", "img3"]);
    expect(mockImap.downloads).toEqual([["2", "3"]]);
  });

  it("devuelve 409 si cambió UIDVALIDITY y 404 si el correo ya no existe", async () => {
    mockImap.uidValidity = 99n;
    mockImap.source = RAW_EML;
    const conflict = await fetch(`${base}/api/messages/${encodeURIComponent(msgId)}/eml`, {
      headers: { Authorization: `Bearer ${ADMIN}` },
    });
    expect(conflict.status).toBe(409);

    mockImap.uidValidity = 42n;
    mockImap.source = null;
    const missing = await fetch(`${base}/api/messages/${encodeURIComponent(msgId)}/eml`, {
      headers: { Authorization: `Bearer ${ADMIN}` },
    });
    expect(missing.status).toBe(404);
  });
});
