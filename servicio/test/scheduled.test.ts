import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Account } from "../src/config.js";
import type { Outgoing, Transport } from "../src/outgoing.js";
import { Prefs } from "../src/prefs.js";
import type { PwaContext } from "../src/pwa.js";
import { Scheduled, type ScheduledDeps } from "../src/scheduled.js";
import { Store } from "../src/store.js";
import { Uploads } from "../src/uploads.js";
import { presets, toInput, when } from "../web/src/schedule.js";

const MIN = 60_000;
const estudio = Account.parse({
  id: "estudio",
  address: "alex@estudio.example",
  fromName: "Alex",
  imap: { host: "imap.estudio.example" },
  smtp: { host: "smtp.estudio.example", port: 465, secure: true },
  auth: { type: "password" },
  gmail: true,
});

let ctx: PwaContext;
let sent: Buffer[];
let current: Scheduled | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.parse("2026-12-26T10:00:00Z") });
  const dir = mkdtempSync(join(tmpdir(), "scheduled-"));
  ctx = {
    settings: { accounts: [estudio] },
    secrets: { get: () => undefined },
    dataDir: dir,
    uploads: new Uploads(dir),
    store: new Store(":memory:"),
    syncer: { syncSoon: () => undefined },
    prefs: new Prefs(dir),
  } as unknown as PwaContext;
  sent = [];
});
afterEach(async () => {
  await current?.stop();
  vi.useRealTimers();
});

const works: Transport = async () => ({ sendMail: async (m) => void sent.push(m.raw) });
const failsWith = (error: object): Transport => async () => ({ sendMail: async () => Promise.reject(Object.assign(new Error("fallo"), error)) });
function open(deps: ScheduledDeps & { smtp?: Transport } = {}, start = true): Scheduled {
  current = new Scheduled(ctx, { transport: () => (a) => (deps.smtp ?? works)(a), after: async () => undefined, removeDraft: async () => true, ...deps });
  if (start) current.start();
  return current;
}
/** Avanza el reloj a pasos, dejando que termine de verdad (disco, flujos) lo que empiece en cada uno. */
async function pass(ms: number) {
  const settle = async () => {
    do await new Promise((r) => setImmediate(r));
    while ((current as unknown as { busy: Set<string> }).busy.size);
  };
  for (let left = ms; left > 0; left -= 30_000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 30_000));
    await settle();
  }
}
const mail = (over: Partial<Outgoing> = {}): Outgoing => ({ account: "estudio", to: ["ana@cliente.example"], cc: [], bcc: [], subject: "Informe", html: "<div>Hola, Ana</div>", attachments: [], ...over });
const dirs = () => readdirSync(join(ctx.dataDir, "scheduled"));

describe("envío programado", () => {
  it("sale a su hora, con sus adjuntos aunque la subida ya no esté, y no antes", async () => {
    const s = open();
    const up = ctx.uploads.put("informe.pdf", Buffer.from("%PDF-1"));
    const item = await s.schedule(mail({ attachments: [{ upload: up.id }], thread: { inReplyTo: "<a@x.example>", references: null } }), Date.now() + 30 * 60 * MIN);
    expect(item).toMatchObject({ state: "waiting", subject: "Informe", snippet: "Hola, Ana", attachments: ["informe.pdf"], to: ["ana@cliente.example"] });
    // La limpieza mira la fecha del fichero en el disco, que es la de verdad y no la del reloj simulado.
    ctx.uploads.cleanup(vi.getRealSystemTime() + 25 * 60 * MIN);
    expect(() => ctx.uploads.get(up.id)).toThrow();
    await pass(30 * 60 * MIN - 1000);
    expect(sent).toHaveLength(0);
    await pass(2000);
    expect(sent).toHaveLength(1);
    const parsed = await simpleParser(sent[0]!);
    expect(parsed.attachments.map((a) => [a.filename, a.content.toString()])).toEqual([["informe.pdf", "%PDF-1"]]);
    expect(parsed.inReplyTo).toBe("<a@x.example>");
    expect(parsed.date!.getTime()).toBeGreaterThanOrEqual(Date.parse("2026-12-27T16:00:00Z") - 1000);
    expect(s.counts()).toEqual({ total: 0, failed: 0 });
    expect(dirs()).toEqual([]);
  });

  it("si el servidor estaba parado a su hora, sale al volver", async () => {
    const s = open();
    await s.schedule(mail(), Date.now() + 10 * MIN);
    await s.stop();
    await pass(60 * MIN);
    expect(sent).toHaveLength(0);
    open();
    await pass(10);
    expect(sent).toHaveLength(1);
  });

  it("si se paró a medio enviar, no lo repite y lo dice", async () => {
    const s = open({}, false);
    const { id } = await s.schedule(mail(), Date.now() + MIN);
    const path = join(ctx.dataDir, "scheduled", id, "mail.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), state: "sending" }));
    const back = open();
    await pass(24 * 60 * MIN);
    expect(sent).toHaveLength(0);
    expect(back.list()[0]).toMatchObject({ state: "failed", error: expect.stringContaining("no se sabe si salió") });
  });

  it("reintenta si no se llega al servidor o lo rechaza por ahora", async () => {
    for (const error of [{ code: "ETIMEDOUT", command: "CONN" }, { responseCode: 451, command: "DATA" }]) {
      sent = [];
      let tries = 0;
      const s = open({ smtp: async (a) => (++tries < 3 ? failsWith(error)(a) : works(a)) });
      await s.schedule(mail(), Date.now() + MIN);
      await pass(MIN + 10);
      expect(s.list()[0]).toMatchObject({ state: "waiting", error: "fallo", retryAt: expect.any(String) });
      await pass(7 * MIN);
      expect([tries, sent.length, s.counts().total]).toEqual([3, 1, 0]);
      await s.stop();
    }
  });

  it("no reintenta un rechazo definitivo ni una conexión que se corta después de enviar", async () => {
    for (const error of [{ responseCode: 550, command: "RCPT TO" }, { code: "ETIMEDOUT", command: "DATA" }]) {
      let tries = 0;
      const s = open({ smtp: async (a) => (tries++, failsWith(error)(a)) });
      const { id } = await s.schedule(mail(), Date.now() + MIN);
      await pass(5 * 60 * MIN);
      expect([tries, s.counts()]).toEqual([1, { total: 1, failed: 1 }]);
      s.remove(id);
      await s.stop();
    }
  });

  it("al programar quita el borrador, y al editar vuelve a Borradores con todo", async () => {
    const removed: unknown[] = [];
    const saved: Outgoing[] = [];
    const s = open({
      removeDraft: async (_c, _a, r) => (removed.push(r), true),
      saveDraft: async (_c, input) => (saved.push(input), { draftId: "nuevo", messageId: "<n@x>" }),
    });
    const up = ctx.uploads.put("a.txt", Buffer.from("hola"));
    const { id } = await s.schedule(mail({ bcc: ["b@x.example"], attachments: [{ upload: up.id }], replaces: { id: null, messageId: "<viejo@x>" } }), Date.now() + 60 * MIN);
    expect(removed).toEqual([{ id: null, messageId: "<viejo@x>" }]);
    expect(await s.toDraft(id)).toEqual({ draftId: "nuevo", messageId: "<n@x>" });
    expect(saved[0]).toMatchObject({ to: ["ana@cliente.example"], bcc: ["b@x.example"], html: "<div>Hola, Ana</div>" });
    expect(saved[0]!.replaces).toBeUndefined();
    expect(readFileSync(ctx.uploads.get((saved[0]!.attachments[0] as { upload: string }).upload).path, "utf8")).toBe("hola");
    await pass(120 * MIN);
    expect([sent.length, dirs().length]).toEqual([0, 0]);
  });

  it("si no se puede guardar el borrador, sigue programado", async () => {
    const s = open({ saveDraft: async () => Promise.reject(new Error("sin conexión")) });
    const { id } = await s.schedule(mail(), Date.now() + 60 * MIN);
    await expect(s.toDraft(id)).rejects.toThrow("sin conexión");
    await pass(61 * MIN);
    expect(sent).toHaveLength(1);
  });

  it("cambia la hora, se elimina y se envía ya, una sola vez", async () => {
    const s = open();
    const a = await s.schedule(mail(), Date.now() + 10 * MIN);
    const b = await s.schedule(mail(), Date.now() + 20 * MIN);
    const c = await s.schedule(mail(), Date.now() + 30 * MIN);
    s.reschedule(a.id, Date.now() + 40 * MIN);
    expect(s.list().map((x) => x.id)).toEqual([b.id, c.id, a.id]);
    s.remove(b.id);
    const first = s.sendNow(c.id);
    await expect(s.sendNow(c.id)).rejects.toThrow("saliendo ahora mismo");
    await first;
    expect(sent).toHaveLength(1);
    await pass(60 * MIN);
    expect(sent).toHaveLength(2);
    expect(() => s.remove(a.id)).toThrow("ya no está programado");
  });

  it("no acepta horas pasadas, correos sin destinatario ni marcados para cifrar", async () => {
    const s = open();
    const later = Date.now() + 60 * MIN;
    await expect(s.schedule(mail(), Date.now() - 5 * MIN)).rejects.toThrow("ya ha pasado");
    await expect(s.schedule(mail(), NaN)).rejects.toThrow("Falta la hora");
    await expect(s.schedule(mail({ to: [] }), later)).rejects.toThrow("Falta a quién");
    await expect(s.schedule(mail({ pgp: { encrypt: true } }), later)).rejects.toThrow("cifrar");
    expect(existsSync(join(ctx.dataDir, "scheduled"))).toBe(false);
  });
});

describe("horas que se ofrecen", () => {
  const labels = (d: Date) => presets(d).map((p) => `${p.label}: ${toInput(p.date)}`);
  it("según el día y la hora", () => {
    expect(labels(new Date(2026, 11, 23, 10))).toEqual([
      "Esta tarde: 2026-12-23T18:00",
      "Mañana por la mañana: 2026-12-24T08:00",
      "Mañana por la tarde: 2026-12-24T15:00",
      "El lunes por la mañana: 2026-12-28T08:00",
    ]);
    expect(labels(new Date(2026, 11, 23, 1))[0]).toBe("Esta mañana: 2026-12-23T08:00");
    // Un domingo por la noche: el lunes ya es mañana.
    expect(labels(new Date(2026, 11, 27, 22))).toEqual(["Mañana por la mañana: 2026-12-28T08:00", "Mañana por la tarde: 2026-12-28T15:00"]);
    expect(labels(new Date(2026, 11, 28, 22)).at(-1)).toBe("El lunes por la mañana: 2027-01-04T08:00");
  });
  it("y cómo se dicen", () => {
    const now = new Date(2026, 11, 30, 10);
    expect(when(new Date(2026, 11, 30, 18), now)).toBe("hoy a las 18:00");
    expect(when(new Date(2026, 11, 31, 1, 5), now)).toBe("mañana a la 1:05");
    expect(when(new Date(2027, 0, 4, 8), now)).toMatch(/^el lunes, 4 de enero de 2027, a las 8:00$/);
  });
});
