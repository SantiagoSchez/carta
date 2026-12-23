import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Account } from "../src/config.js";

// El correo, sin IMAP: un PDF, una imagen pequeña y un texto.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
vi.mock("../src/messages.js", async (orig) => ({
  ...(await orig<typeof import("../src/messages.js")>()),
  fetchParsed: vi.fn(async () => ({
    flags: new Set(),
    parsed: {
      attachments: [
        { filename: "Factura.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.7"), size: 8, contentDisposition: "attachment" },
        { filename: "foto.png", contentType: "image/png", content: png, size: png.length, contentDisposition: "attachment" },
        { filename: "notas.txt", contentType: "text/plain", content: Buffer.from("hola, Alex"), size: 14, contentDisposition: "attachment" },
      ],
    },
  })),
}));

const { createMcpServer } = await import("../src/mcp.js");
const { encodeId } = await import("../src/messages.js");
const { Uploads } = await import("../src/uploads.js");
const { FileSecretStore } = await import("../src/secrets.js");

const dir = mkdtempSync(join(tmpdir(), "mail-mcp-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const uploads = new Uploads(dir);
const estudio = Account.parse({ id: "estudio", address: "s@estudio.example", fromName: "S", imap: { host: "h" }, auth: { type: "password" } });
const server = createMcpServer({ settings: { accounts: [estudio] } as never, secrets: new FileSecretStore(dir), dataDir: dir, uploads });
const client = new Client({ name: "prueba", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), client.connect(b)]);
const id = encodeId({ account: "estudio", folder: "INBOX", uidValidity: "1", uid: 7 });

type Content = { type: string; text?: string; data?: string; mimeType?: string }[];
const call = async (args: Record<string, unknown>) => (await client.callTool({ name: "get_attachment", arguments: args })) as { content: Content; isError?: boolean };

describe("get_attachment", () => {
  it("deja un PDF para bajarlo con curl, sin pasar su contenido", async () => {
    const r = await call({ id, filename: "factura.pdf" });
    const out = JSON.parse(r.content[0]!.text!);
    expect(out).toMatchObject({ filename: "Factura.pdf", contentType: "application/pdf", size: 8 });
    expect(out.command).toContain(out.download_url);
    expect(r.content).toHaveLength(1);
    const file = uploads.download(out.download_url.split("/").pop());
    expect(readFileSync(file.path, "utf8")).toBe("%PDF-1.7");
  });

  it("una imagen pequeña va también en la respuesta; un texto, en «text»", async () => {
    const img = await call({ id, filename: "foto.png" });
    expect(img.content[1]).toEqual({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
    const txt = await call({ id, filename: "notas.txt" });
    expect(JSON.parse(txt.content[0]!.text!).text).toBe("hola, Alex");
  });

  it("si no está, dice cuáles tiene", async () => {
    const r = await call({ id, filename: "otro.docx" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("Factura.pdf, foto.png, notas.txt");
  });
});
