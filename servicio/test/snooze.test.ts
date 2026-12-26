import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prefs } from "../src/prefs.js";
import type { PwaContext } from "../src/pwa.js";
import { Snoozer } from "../src/snooze.js";
import { Store, type StoredMessage } from "../src/store.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-12-26T10:00:00Z");

function msg(over: Partial<StoredMessage>): StoredMessage {
  return {
    account: "estudio", folder: "INBOX", uidValidity: "7", uid: 1, messageId: null, inReplyTo: null, references: null,
    date: NOW - 48 * HOUR, from: { name: "Ana", address: "ana@cliente.example" }, to: [], cc: [], subject: "",
    seen: true, flagged: false, answered: false, draft: false, labels: [], size: 100, snippet: "", bodyText: "",
    bodyHtml: null, attachments: [], inline: [], ...over,
  };
}
const old = msg({ uid: 1, subject: "Presupuesto", messageId: "<a@x>" });
const recent = msg({ uid: 2, subject: "Reciente", messageId: "<b@x>", date: NOW - HOUR, seen: false });
const reply = (over: Partial<StoredMessage> = {}) => msg({ uid: 3, subject: "RE: Presupuesto", messageId: "<c@x>", inReplyTo: "<a@x>", date: Date.now(), ...over });
const gmail = msg({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 5, subject: "Factura", messageId: "<g@x>", labels: ["\\Inbox"] });

let dir: string;
let ctx: PwaContext;
let marked: string[];
let current: Snoozer | undefined;

const setSeen = (m: StoredMessage, seen: boolean) => ctx.store.updateFlags(m.account, m.folder, [{ ...get(m), seen }]);
const mark = async (_: PwaContext, m: StoredMessage): Promise<unknown> => {
  setSeen(m, false);
  return marked.push(m.messageId!);
};
function open(markUnread = mark): Snoozer {
  current?.stop();
  ctx.prefs = new Prefs(dir);
  ctx.store.setSnoozes(ctx.prefs.snoozes());
  current = new Snoozer(ctx, { markUnread });
  current.start();
  return current;
}
const get = (m: StoredMessage) => ctx.store.get(m)!;
const subjects = (view: "inbox" | "snoozed", q?: string) => ctx.store.list({ view, q }).map((c) => c.subject);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  dir = mkdtempSync(join(tmpdir(), "snooze-"));
  const store = new Store(":memory:");
  store.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 1 });
  store.setFolder({ account: "estudio", path: "Archivo", specialUse: "\\Archive", uidValidity: "7", lastSync: 1 });
  store.setFolder({ account: "estudio", path: "Enviados", specialUse: "\\Sent", uidValidity: "7", lastSync: 1 });
  store.setFolder({ account: "gmail", path: "[Gmail]/Todos", specialUse: "\\All", uidValidity: "9", lastSync: 1 });
  store.insert([old, recent, gmail]);
  marked = [];
  ctx = { settings: { accounts: [{ id: "estudio", address: "alex@estudio.example" }, { id: "gmail", address: "alex@correo.example" }] }, store, dataDir: dir } as unknown as PwaContext;
});
afterEach(() => {
  current?.stop();
  vi.useRealTimers();
});

describe("posponer", () => {
  it("sale de la bandeja y de sus números, y a su hora vuelve arriba y sin leer", async () => {
    const s = open();
    s.snooze(get(recent), NOW + 3 * HOUR);
    s.snooze(get(old), NOW + 2 * HOUR);
    expect(subjects("inbox")).toEqual(["Factura"]);
    expect(subjects("snoozed")).toEqual(["Presupuesto", "Reciente"]);
    expect(ctx.store.list({ view: "snoozed" })[0]!.snoozedUntil).toBe(new Date(NOW + 2 * HOUR).toISOString());
    expect(ctx.store.counts().estudio).toMatchObject({ totals: { snoozed: 2 } });
    expect(ctx.store.counts().estudio!.views.inbox).toBeUndefined();
    // Buscando se sigue encontrando.
    expect(subjects("inbox", "presupuesto")).toEqual(["Presupuesto"]);

    await vi.advanceTimersByTimeAsync(2 * HOUR - 1000);
    expect(subjects("snoozed")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(subjects("snoozed")).toEqual(["Reciente"]);
    expect(marked).toEqual(["<a@x>"]);
    s.cancel(get(recent));
    // Va delante de otro más reciente, por la hora a la que ha vuelto.
    const inbox = ctx.store.list({ view: "inbox" });
    expect(inbox.map((c) => c.subject)).toEqual(["Presupuesto", "Reciente", "Factura"]);
    expect(inbox.map((c) => !!c.returnedAt)).toEqual([true, false, false]);
  });

  it("al leerla después de volver, va a su sitio por su fecha", async () => {
    open().snooze(get(old), NOW + HOUR);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    const top = ctx.store.list({ view: "inbox" })[0]!;
    // Mientras está arriba, la fecha que lleva es la del correo.
    expect([top.subject, top.date]).toEqual(["Presupuesto", new Date(old.date).toISOString()]);
    open();
    await vi.advanceTimersByTimeAsync(1000);
    expect(subjects("inbox")[0]).toBe("Presupuesto");
    expect(marked).toEqual(["<a@x>"]);
    setSeen(old, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(subjects("inbox")[0]).toBe("Reciente");
    expect(ctx.prefs.snoozes()).toEqual([]);
  });

  it("vale para Gmail y sobrevive a un reinicio, aunque su hora pase con el servidor parado", async () => {
    open().snooze(get(gmail), NOW + HOUR);
    expect(subjects("inbox")).toEqual(["Reciente", "Presupuesto"]);
    current!.stop();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(subjects("snoozed")).toEqual(["Factura"]);
    open();
    await vi.advanceTimersByTimeAsync(10);
    expect(subjects("inbox")[0]).toBe("Factura");
    expect(marked).toEqual(["<g@x>"]);
  });

  it("una respuesta de otra persona la devuelve antes; la mía, no", async () => {
    open().snooze(get(old), NOW + 24 * HOUR);
    await vi.advanceTimersByTimeAsync(HOUR);
    ctx.store.insert([reply({ uid: 9, folder: "Enviados", messageId: "<mia@x>", from: { name: "Alex", address: "alex@estudio.example" } })]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(subjects("snoozed")).toHaveLength(1);
    ctx.store.insert([reply()]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(subjects("snoozed")).toEqual([]);
    expect(subjects("inbox")[0]).toBe("RE: Presupuesto");
    expect(ctx.prefs.snoozes()).toEqual([]);
  });

  it("si se archiva mientras tanto, a su hora no pasa nada", async () => {
    open().snooze(get(old), NOW + HOUR);
    ctx.store.delete("estudio", "INBOX", [1]);
    ctx.store.insert([{ ...old, folder: "Archivo", uid: 40 }]);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(marked).toEqual([]);
    expect(ctx.prefs.snoozes()).toEqual([]);
  });

  it("vuelve aunque no se pueda marcar como no leída, y lo reintenta", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let fail = true;
    open(async (_, m) => {
      if (fail) throw new Error("sin conexión");
      return mark(_, m);
    }).snooze(get(old), NOW + HOUR);
    await vi.advanceTimersByTimeAsync(HOUR + 100);
    // Aún consta como leída, pero nadie la ha leído: sigue arriba.
    await vi.advanceTimersByTimeAsync(1000);
    expect(subjects("inbox")[0]).toBe("Presupuesto");
    expect(marked).toEqual([]);
    fail = false;
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(marked).toEqual(["<a@x>"]);
    log.mockRestore();
  });

  it("cambia la hora sin duplicarla, y rechaza lo que no se puede posponer", () => {
    const s = open();
    s.snooze(get(old), NOW + HOUR);
    s.snooze(get(old), NOW + 2 * HOUR);
    expect(ctx.prefs.snoozes().map((x) => x.at)).toEqual([NOW + 2 * HOUR]);
    expect(() => s.snooze(get(old), NOW - 1)).toThrow("ya ha pasado");
    expect(() => s.snooze(get(old), NaN)).toThrow("Falta la hora");
    const filed = { ...recent, folder: "Archivo", uid: 41, messageId: "<z@x>" };
    ctx.store.insert([filed]);
    expect(() => s.snooze(get(filed), NOW + HOUR)).toThrow("bandeja de entrada");
  });
});
