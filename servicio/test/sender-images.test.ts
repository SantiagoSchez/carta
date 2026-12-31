import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reply = (status: number) => ({ status, ok: status < 400, blob: async () => ({}), headers: new Headers({ "X-Avatar-Kind": "photo" }) });
let fetchFn: ReturnType<typeof vi.fn<(path: string) => Promise<ReturnType<typeof reply>>>>;
let mod: typeof import("../web/src/senderImages.js");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  fetchFn = vi.fn(async (_path: string) => reply(200));
  vi.stubGlobal("fetch", fetchFn);
  vi.stubGlobal("Image", class { decode = async () => undefined; });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  mod = await import("../web/src/senderImages.js");
  mod.enableSenderImages(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const settle = () => vi.advanceTimersByTimeAsync(1);

describe("imágenes de los remitentes en el navegador", () => {
  it("pide una sola vez cada dirección y avisa al llegar", async () => {
    const seen = vi.fn();
    mod.onSenderImage(seen);
    for (let i = 0; i < 5; i++) mod.askSenderImage("ana@empresa.example");
    expect(mod.senderImage("ana@empresa.example")).toBeUndefined();
    await settle();
    mod.askSenderImage("ana@empresa.example");
    expect(fetchFn.mock.calls).toEqual([["/api/avatars/ana%40empresa.example", { credentials: "same-origin" }]]);
    expect(mod.senderImage("ana@empresa.example")).toEqual({ url: "blob:x", kind: "photo" });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("desactivadas, ni las pide ni las enseña", async () => {
    mod.askSenderImage("ana@empresa.example");
    await settle();
    mod.enableSenderImages(false);
    expect(mod.senderImage("ana@empresa.example")).toBeNull();
    mod.askSenderImage("luis@empresa.example");
    await settle();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("pide pocas a la vez, y todas al final", async () => {
    let now = 0;
    let most = 0;
    fetchFn.mockImplementation(async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 10));
      now--;
      return reply(204);
    });
    for (let i = 0; i < 12; i++) mod.askSenderImage(`p${i}@empresa.example`);
    await vi.advanceTimersByTimeAsync(200);
    expect([most, fetchFn.mock.calls.length, mod.senderImage("p0@empresa.example")]).toEqual([3, 12, null]);
  });

  it("si el servidor no ha podido saberlo, lo intenta otra vez pasado un rato", async () => {
    fetchFn.mockResolvedValueOnce(reply(503));
    mod.askSenderImage("ana@empresa.example");
    await settle();
    mod.askSenderImage("ana@empresa.example");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(mod.senderImage("ana@empresa.example")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    mod.askSenderImage("ana@empresa.example");
    await settle();
    expect(mod.senderImage("ana@empresa.example")).not.toBeUndefined();
  });
});
