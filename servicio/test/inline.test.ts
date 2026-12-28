import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../src/mcp.js";
import type { PartRef, StoredMessage } from "../src/store.js";

const imap = vi.hoisted(() => ({ calls: [] as string[][], uidValidity: 42n, fail: false, missing: "" }));

vi.mock("../src/imap.js", async (orig) => ({
  ...(await orig<typeof import("../src/imap.js")>()),
  withImap: async (_a: unknown, _s: unknown, fn: (c: unknown) => Promise<unknown>) =>
    fn({
      mailbox: { uidValidity: imap.uidValidity },
      getMailboxLock: async () => ({ release: () => undefined }),
      downloadMany: async (_uid: string, parts: string[]) => {
        imap.calls.push(parts);
        await new Promise((r) => setTimeout(r, 5));
        if (imap.fail) throw new Error("se cortó");
        return Object.fromEntries(parts.filter((p) => p !== imap.missing).map((p) => [p, { meta: {}, content: Buffer.from(`img${p}`) }]));
      },
    }),
}));

const { inlineBatch, inlinePart } = await import("../src/inline.js");

const ctx = { settings: { accounts: [{ id: "estudio" }] }, secrets: {} } as unknown as Context;
const img = (part: string, size = 1000): PartRef => ({ part, filename: `${part}.png`, contentType: "image/png", size, cid: `Img${part}@x.example` });
const mail = (inline: PartRef[], html = inline.map((p) => `<img src="cid:${p.cid}">`).join("")) => ({ bodyHtml: html, inline }) as StoredMessage;
let uid = 0;
const newRef = () => ({ account: "estudio", folder: "INBOX", uidValidity: "42", uid: ++uid });

beforeEach(() => Object.assign(imap, { calls: [], uidValidity: 42n, fail: false, missing: "" }));

describe("imágenes incrustadas", () => {
  it("las pide todas en una sola petición, también las que llegan un poco después", async () => {
    const ref = newRef();
    const msg = mail([img("2"), img("3"), img("4")]);
    const [a, b] = await Promise.all([inlinePart(ctx, ref, msg, "2"), inlinePart(ctx, ref, msg, "3")]);
    const c = await inlinePart(ctx, ref, msg, "4");
    expect([a, b, c].map(String)).toEqual(["img2", "img3", "img4"]);
    expect(imap.calls).toEqual([["2", "3", "4"]]);
  });

  it("no las guarda una vez entregadas", async () => {
    const ref = newRef();
    const msg = mail([img("2")]);
    await inlinePart(ctx, ref, msg, "2");
    await inlinePart(ctx, ref, msg, "2");
    expect(imap.calls).toHaveLength(2);
  });

  it("deja aparte las grandes, las que no salen en el cuerpo y las que pasan del total", async () => {
    const big = img("9", 3 * 1024 * 1024);
    expect(inlineBatch(mail([img("2"), big])).map((p) => p.part)).toEqual(["2"]);
    expect(inlineBatch(mail([img("2"), img("3")], '<img src="CID:img2%40x.example">')).map((p) => p.part)).toEqual(["2"]);
    expect(inlineBatch(mail(["2", "3", "4", "5", "6"].map((p) => img(p, 2 * 1024 * 1024))))).toHaveLength(4);
    expect(await inlinePart(ctx, newRef(), mail([big]), "9")).toBeNull();
    expect(imap.calls).toEqual([]);
  });

  it("si falla, el siguiente intento vuelve a pedirlas", async () => {
    const ref = newRef();
    const msg = mail([img("2"), img("3")]);
    imap.fail = true;
    await expect(inlinePart(ctx, ref, msg, "2")).rejects.toThrow("se cortó");
    imap.fail = false;
    expect(String(await inlinePart(ctx, ref, msg, "3"))).toBe("img3");
  });

  it("404 si falta una en el servidor, sin afectar a las demás, y 409 si la carpeta cambió", async () => {
    const ref = newRef();
    const msg = mail([img("2"), img("3")]);
    imap.missing = "3";
    const [ok, ko] = await Promise.allSettled([inlinePart(ctx, ref, msg, "2"), inlinePart(ctx, ref, msg, "3")]);
    expect(ok.status).toBe("fulfilled");
    expect(ko).toMatchObject({ status: "rejected", reason: { status: 404 } });
    imap.uidValidity = 99n;
    await expect(inlinePart(ctx, newRef(), msg, "2")).rejects.toMatchObject({ status: 409 });
  });
});
