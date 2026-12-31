import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Avatars, imageType, logoDomain, MAX_IMAGE_BYTES } from "../src/avatars.js";
import { createHttpServer, type ServerContext } from "../src/http.js";
import { Prefs } from "../src/prefs.js";

const DAY = 24 * 3600_000;
const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(40, 1)]);
const ICO = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0]), Buffer.alloc(40, 2)]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "carta-avatars-"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

type Reply = () => Response;
const image = (data: Buffer): Reply => () => new Response(new Uint8Array(data));
const status = (code: number, body = "x"): Reply => () => new Response(body, { status: code });
const down: Reply = () => {
  throw new Error("sin red");
};

/** Los dos servicios, con lo que contesta cada uno. */
function web(replies: { gravatar?: Reply; logo?: Reply }) {
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => ((new URL(String(input)).hostname === "gravatar.com" ? replies.gravatar : replies.logo) ?? status(404))());
}
const urls = (f: ReturnType<typeof web>) => f.mock.calls.map((c) => String(c[0]));
const avatars = (fetchFn: ReturnType<typeof web>, opts: { maxBytes?: number; maxFiles?: number } = {}) => new Avatars(dir, () => true, { fetchFn, ...opts });

describe("logoDomain", () => {
  it("da el dominio principal, también con sufijos de dos partes", () => {
    expect(logoDomain("ana@empresa.example")).toBe("empresa.example");
    expect(logoDomain("aviso@a1b2.boletin.empresa.example")).toBe("empresa.example");
    expect(logoDomain("ana@correo.empresa.co.uk")).toBe("empresa.co.uk");
    expect(logoDomain("ana@correo.empresa.com.es")).toBe("empresa.com.es");
  });

  it("no da ninguno si es de correo personal o de una red local", () => {
    for (const d of ["gmail.com", "outlook.com", "hotmail.es", "yahoo.co.uk", "icloud.com", "proton.me", "servidor.local", "servidor", "192.168.1.1", "co.uk"]) expect(logoDomain(`ana@${d}`), d).toBeNull();
  });
});

describe("imageType", () => {
  it("reconoce los mapas de bits, y nada más", () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(ICO)).toBe("image/x-icon");
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    for (const s of ["", "<svg xmlns='http://www.w3.org/2000/svg'/>", "<!doctype html>", "RIFF\0\0\0\0WAVE"]) expect(imageType(Buffer.from(s)), s).toBeNull();
  });
});

describe("Avatars", () => {
  it("desactivado, no pide nada", async () => {
    const fetchFn = web({ gravatar: image(PNG) });
    expect(await new Avatars(dir, () => false, { fetchFn }).find("ana@empresa.example")).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("si se desactiva mientras esperan, las que faltan no salen", async () => {
    let on = true;
    const fetchFn = vi.fn(async () => {
      on = false;
      return new Response("", { status: 404 });
    });
    const a = new Avatars(dir, () => on, { fetchFn });
    await Promise.allSettled(Array.from({ length: 20 }, (_, i) => a.find(`p${i}@empresa.example`)));
    expect(fetchFn.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it("primero la foto, con el SHA-256 de la dirección en minúsculas", async () => {
    const fetchFn = web({ gravatar: image(PNG), logo: image(ICO) });
    expect(await avatars(fetchFn).find("Ana@Empresa.example")).toMatchObject({ kind: "photo", type: "image/png", data: PNG });
    const hash = createHash("sha256").update("ana@empresa.example").digest("hex");
    expect(urls(fetchFn)).toEqual([`https://gravatar.com/avatar/${hash}?s=128&d=404&r=g`]);
    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
  });

  it("sin foto, el logotipo del dominio, que se pide una vez para todas sus direcciones", async () => {
    const fetchFn = web({ logo: image(ICO) });
    const a = avatars(fetchFn);
    const found = await Promise.all(["ana@empresa.example", "luis@ventas.empresa.example"].map((x) => a.find(x)));
    expect(found.map((f) => f?.kind)).toEqual(["logo", "logo"]);
    expect(urls(fetchFn).filter((u) => !u.includes("gravatar"))).toEqual(["https://icons.duckduckgo.com/ip3/empresa.example.ico"]);
  });

  it("de un proveedor personal solo busca la foto", async () => {
    const fetchFn = web({ logo: image(ICO) });
    expect(await avatars(fetchFn).find("ana@gmail.com")).toBeNull();
    expect(urls(fetchFn).every((u) => u.startsWith("https://gravatar.com/"))).toBe(true);
  });

  it("recuerda lo que hay y lo que no, también al reiniciar, hasta que caduca", async () => {
    const fetchFn = web({ logo: image(ICO) });
    await avatars(fetchFn).find("ana@empresa.example");
    await avatars(fetchFn).find("ana@empresa.example");
    expect(fetchFn).toHaveBeenCalledTimes(2);
    // A los ocho días se vuelve a mirar si ya hay foto; el logotipo aún vale.
    await avatars(fetchFn).find("ana@empresa.example", Date.now() + 8 * DAY);
    expect(urls(fetchFn).map((u) => new URL(u).hostname)).toEqual(["gravatar.com", "icons.duckduckgo.com", "gravatar.com"]);
  });

  it("la imagen genérica del 404 de DuckDuckGo no se enseña", async () => {
    const fetchFn = web({ logo: () => new Response(new Uint8Array(PNG), { status: 404 }) });
    expect(await avatars(fetchFn).find("ana@empresa.example")).toBeNull();
  });

  it("un fallo no es un «no hay»: no se guarda y se vuelve a pedir", async () => {
    for (const reply of [down, status(500), status(429)]) await expect(avatars(web({ gravatar: status(404), logo: reply })).find("ana@empresa.example")).rejects.toMatchObject({ status: 503 });
    expect(await avatars(web({ logo: image(ICO) })).find("ana@empresa.example")).toMatchObject({ kind: "logo" });
  });

  it("si falla Gravatar, el logotipo vale mientras tanto", async () => {
    expect(await avatars(web({ gravatar: down, logo: image(ICO) })).find("ana@empresa.example")).toMatchObject({ kind: "logo", provisional: true });
  });

  it("sin red, vale lo guardado aunque haya caducado", async () => {
    await avatars(web({ gravatar: image(PNG) })).find("ana@empresa.example");
    expect(await avatars(web({ gravatar: down, logo: down })).find("ana@empresa.example", Date.now() + 90 * DAY)).toMatchObject({ kind: "photo" });
  });

  it("tras varios fallos seguidos deja de llamar un rato", async () => {
    const fetchFn = web({ gravatar: down });
    const a = avatars(fetchFn);
    for (let i = 0; i < 10; i++) await a.find(`p${i}@gmail.com`).catch(() => undefined);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("rechaza lo que no es un mapa de bits y lo demasiado grande", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    const replies: Reply[] = [
      image(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
      () => new Response("<!doctype html>", { headers: { "Content-Type": "image/png" } }),
      image(Buffer.alloc(0)),
      image(big),
      () => new Response(new Uint8Array(PNG), { headers: { "Content-Length": String(MAX_IMAGE_BYTES + 1) } }),
    ];
    for (const [i, reply] of replies.entries()) expect(await avatars(web({ gravatar: reply })).find(`p${i}@gmail.com`)).toBeNull();
  });

  it("al pasarse del tope, quita lo más antiguo", async () => {
    const a = avatars(web({ gravatar: image(PNG) }), { maxBytes: PNG.length * 2 });
    await a.find("p0@gmail.com");
    const [first] = readdirSync(dir);
    utimesSync(join(dir, first!), 1, 1);
    for (const p of ["p1", "p2"]) await a.find(`${p}@gmail.com`);
    await a.prune();
    expect(readdirSync(dir)).toHaveLength(2);
    expect(readdirSync(dir)).not.toContain(first);
  });
});

describe("/api/avatars", () => {
  it("pide sesión, no hace nada desactivada y sirve la imagen con su tipo", async () => {
    const prefs = new Prefs(dir);
    const fetchFn = web({ logo: image(ICO) });
    const ctx = { prefs, auth: { valid: () => false }, avatars: new Avatars(join(dir, "avatars"), () => prefs.senderImages(), { fetchFn }) } as unknown as ServerContext;
    const server = createHttpServer(ctx, { adminToken: "admin", commit: "x", webDir: dir });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const call = (path = "", init: RequestInit = {}, token = "admin") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/avatars${path}`, { ...init, headers: { Authorization: `Bearer ${token}` } });
    try {
      expect((await call("/ana%40empresa.example", {}, "otro")).status).toBe(401);
      expect((await call("/ana%40empresa.example")).status).toBe(404);
      expect(fetchFn).not.toHaveBeenCalled();

      expect((await call("", { method: "PUT", body: JSON.stringify({ enabled: true }) })).status).toBe(200);
      expect(new Prefs(dir).senderImages()).toBe(true);
      const res = await call("/ana%40empresa.example");
      expect(res.status).toBe(200);
      expect(Object.fromEntries(["content-type", "x-avatar-kind", "x-content-type-options"].map((h) => [h, res.headers.get(h)]))).toEqual({ "content-type": "image/x-icon", "x-avatar-kind": "logo", "x-content-type-options": "nosniff" });
      expect(Buffer.from(await res.arrayBuffer())).toEqual(ICO);
      expect((await call("/ana%40gmail.com")).status).toBe(204);
      const before = fetchFn.mock.calls.length;
      for (const bad of ["ana", "ana%40..%2F..%2Fx", "ana%40empresa.example%2Fx", "ana%40empresa.example%3Fx"]) expect((await call(`/${bad}`)).status, bad).toBe(400);
      expect(fetchFn).toHaveBeenCalledTimes(before);
    } finally {
      server.close();
    }
  });
});
