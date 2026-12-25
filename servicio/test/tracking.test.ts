import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, trackingConfig } from "../src/config.js";
import { sendFromPwa, type Outgoing, type Transport } from "../src/outgoing.js";
import { Prefs } from "../src/prefs.js";
import type { PwaContext } from "../src/pwa.js";
import { Store, type StoredMessage } from "../src/store.js";
import { clientOf, createPixelServer, Tracking } from "../src/tracking.js";
import { Uploads } from "../src/uploads.js";
import { axisTop, byHour, duration, overTime, slice, stateOf, summarize, type TrackedMail, type TrackingReport } from "../web/src/tracking.js";

const PX = "https://px.example.com";
const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const estudio = Account.parse({ id: "estudio", address: "alex@estudio.example", fromName: "Alex", imap: { host: "i.example" }, smtp: { host: "s.example" }, auth: { type: "password" }, gmail: true });

let ctx: PwaContext;
let tracking: Tracking;
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "tracking-"));
  tracking = new Tracking(dir, PX);
  ctx = { settings: { accounts: [estudio] }, secrets: { get: () => undefined }, dataDir: dir, uploads: new Uploads(dir), store: new Store(":memory:"), syncer: { syncSoon: () => undefined }, prefs: new Prefs(dir), tracking } as unknown as PwaContext;
});
afterEach(() => tracking.close());

const mail = (over: Partial<Outgoing> = {}): Outgoing => ({ account: "estudio", to: ["Ana <ana@cliente.example>"], cc: [], bcc: [], subject: "Informe", html: "<div>Hola</div>", attachments: [], ...over });
async function sendIt(input: Outgoing): Promise<string> {
  let raw = Buffer.alloc(0);
  const transport: Transport = async () => ({ sendMail: async (m) => void (raw = m.raw) });
  await sendFromPwa(ctx, input, transport, async () => undefined);
  return (await simpleParser(raw)).html || "";
}
const codeIn = (html: string) => /\/([A-Za-z0-9_-]{22})\.gif/.exec(html)?.[1];

describe("enviar con seguimiento", () => {
  it("solo si se pide, con un código distinto en cada correo y al final", async () => {
    expect(await sendIt(mail())).not.toContain(PX);
    expect(await sendIt(mail({ track: true, pgp: { sign: false, encrypt: false } }))).toMatch(/Hola<\/div><img src="https:\/\/px\.example\.com\/[\w-]{22}\.gif"[^>]*><\/body>/);
    await sendIt(mail({ track: true }));
    const list = tracking.list();
    expect(list).toHaveLength(2);
    expect(new Set(list.map((m) => m.code)).size).toBe(2);
    expect(list[0]).toMatchObject({ account: "estudio", subject: "Informe", to: ['"Ana" <ana@cliente.example>'], opens: [] });
  });

  it("si no sale, no queda apuntado", async () => {
    const fails: Transport = async () => ({ sendMail: async () => Promise.reject(new Error("no")) });
    await expect(sendFromPwa(ctx, mail({ track: true }), fails)).rejects.toThrow();
    expect(tracking.list()).toEqual([]);
  });

  it("lo citado pierde las imágenes propias, y solo esas", async () => {
    const code = codeIn(await sendIt(mail({ track: true })))!;
    const other = '<img src="https://otro.example/AAAAAAAAAAAAAAAAAAAAAA.gif">';
    const html = await sendIt(mail({ html: `<p>Sí</p><blockquote><img width="1" src="${PX}/${code}.gif">${other}</blockquote>` }));
    expect(html).not.toContain(code);
    expect(html).toContain(other);
    // También si la dirección pública ha cambiado.
    const moved = new Tracking(ctx.dataDir, "https://nueva.example");
    expect(moved.strip(`a<img src="${PX}/${code}.gif">b`)).toBe("ab");
    moved.close();
  });
});

it("un HTML hostil no bloquea el servidor al quitar las imágenes propias", async () => {
  const code = codeIn(await sendIt(mail({ track: true })))!;
  const own = `${PX}/${code}.gif`;
  const MB = 1024 * 1024;
  const fill = (s: string) => s.repeat(Math.ceil((2 * MB) / s.length));
  const start = performance.now();
  for (const html of [fill("<img ") + ".gif", fill("<img src=/AAAAAAAAAAAAAAAAAAAAAA.gif "), fill(`${own} `), fill("<") + own, fill(`<img src="${own}"`), fill(".gif")]) tracking.strip(html);
  expect(performance.now() - start).toBeLessThan(3000);
  expect(tracking.strip(`a<IMG src="${own}">b<img src='${own}' alt="">c<a href="${own}">d</a>`)).toBe(`abc<a href="${own}">d</a>`);
});

describe("aperturas", () => {
  const reg = (code: string, at: number) => tracking.register({ code, account: "estudio", messageId: "<a@x>", subject: "s", to: [] }, at);
  const code = "abcdefghijklmnopqrstuv";

  it("reconoce el programa, sin contar las automáticas ni las de nada más enviar", () => {
    expect(clientOf("Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)")).toEqual({ client: "Gmail", automatic: false });
    expect(clientOf("Mozilla/5.0")).toEqual({ client: "Apple Mail", automatic: true });
    expect(clientOf("")).toMatchObject({ automatic: true });
    expect(clientOf(FIREFOX)).toEqual({ client: "Windows", automatic: false });
    reg(code, 0);
    tracking.record(code, FIREFOX, 3_000);
    tracking.record(code, FIREFOX, 60_000);
    tracking.record(code, FIREFOX, 70_000); // la misma apertura
    tracking.record(code, FIREFOX, 200_000);
    expect(tracking.list()[0]!.opens.map((o) => [o.at, o.automatic])).toEqual([[3_000, true], [60_000, false], [200_000, false]]);
  });

  it("tiene un tope por correo", () => {
    reg(code, 0);
    for (let i = 1; i <= 600; i++) tracking.record(code, FIREFOX, i * 60_000);
    expect(tracking.list()[0]!.opens).toHaveLength(500);
  });
});

describe("el puerto público", () => {
  it("da la misma imagen exista o no el código, y nada más", async () => {
    const server = createPixelServer(tracking);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (path: string, method = "GET") => {
      const r = await fetch(base + path, { method, headers: { "User-Agent": FIREFOX } });
      return [r.status, r.headers.get("content-type"), r.headers.get("cache-control")?.includes("no-store"), Buffer.from(await r.arrayBuffer()).toString("hex")] as const;
    };
    try {
      const code = codeIn(await sendIt(mail({ track: true })))!;
      tracking.sent(code, Date.now() - 60_000);
      const good = await get(`/${code}.gif`);
      expect(good.slice(0, 3)).toEqual([200, "image/gif", true]);
      expect(good[3].startsWith("474946383961")).toBe(true);
      expect(await get("/AAAAAAAAAAAAAAAAAAAAAA.gif")).toEqual(good);
      for (const path of ["/", "/api/mailboxes", "/api/version", "/health", "/..%2f..%2fetc", `/x/${code}.gif`]) expect(await get(path)).toEqual([404, null, undefined, ""]);
      expect((await get(`/${code}.gif`, "HEAD"))[3]).toBe("");
      expect((await get(`/${code}.gif`, "POST"))[0]).toBe(405);
      expect(tracking.list()[0]!.opens).toEqual([{ at: expect.any(Number), client: "Windows", automatic: false }]);
      const test = tracking.startTest();
      expect(tracking.tested(test.id)).toBe(false);
      await get(test.url.slice(PX.length));
      expect(tracking.tested(test.id)).toBe(true);
    } finally {
      server.close();
    }
  });

  it("solo con una dirección válida", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const [value, url] of [["", undefined], ["px.example.com", undefined], ['https://a"b.example', undefined], ["javascript:alert(1)", undefined], ["http://px.example.com", undefined], ["http://127.0.0.1:8081", "http://127.0.0.1:8081"], ["https://px.example.com/", PX]] as const) {
        vi.stubEnv("MAIL_TRACKING_URL", value);
        expect(trackingConfig()?.url).toBe(url);
      }
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });
});

it("los enviados de la copia, con sus respuestas de otros", () => {
  const store = ctx.store;
  store.setFolder({ account: "estudio", path: "Sent", specialUse: "\\Sent", uidValidity: "1", lastSync: 1 });
  store.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "1", lastSync: 1 });
  const m = (over: Partial<StoredMessage>): StoredMessage => ({
    account: "estudio", folder: "Sent", uidValidity: "1", uid: 1, messageId: null, inReplyTo: null, references: null, date: 1, from: { name: "", address: "Alex@estudio.example" }, to: [], cc: [], subject: "",
    seen: true, flagged: false, answered: false, draft: false, labels: [], size: 1, snippet: "", bodyText: "", bodyHtml: null, attachments: [], inline: [], ...over,
  });
  store.insert([
    m({ uid: 1, messageId: "<1@x>", date: 10 }),
    m({ uid: 2, messageId: "<2@x>", date: 20 }),
    m({ uid: 3, messageId: "<3@x>", inReplyTo: "<2@x>", date: 30 }), // mía, no cuenta como respuesta
    m({ uid: 1, folder: "INBOX", messageId: "<4@y>", inReplyTo: "<1@x>", date: 40, from: { name: "Ana", address: "ana@cliente.example" } }),
  ]);
  expect(store.sent(["alex@estudio.example"]).map((x) => [x.messageId, x.at, x.replied])).toEqual([["<1@x>", 10, true], ["<2@x>", 20, false], ["<3@x>", 30, false]]);
});

describe("los números del panel", () => {
  const now = +new Date(2026, 11, 24, 12);
  const at = (d: number, h = 10) => +new Date(2026, 11, d, h);
  const m = (sentAt: number, opens: [number, boolean?][] = [], account = "a"): TrackedMail => ({ code: String(sentAt), account, id: null, subject: "", to: [], sentAt, replied: false, opens: opens.map(([t, automatic = false]) => ({ at: t, client: "Gmail", automatic })) });
  const report: TrackingReport = {
    enabled: true, url: PX, byDefault: false,
    sent: [{ account: "a", at: at(24), replied: true }, { account: "b", at: at(20), replied: false }, { account: "a", at: +new Date(2026, 9, 1), replied: false }],
    mails: [m(at(24), [[at(24, 11)]]), m(at(20), [[at(20, 13)], [at(21)]], "b"), m(at(19), [[at(19, 11), true]]), m(at(18))],
  };

  it("filtra por periodo y cuenta, y resume", () => {
    expect(summarize(slice(report, 7, "", now))).toEqual({ sent: 2, replied: 1, tracked: 4, opened: 2, firstOpen: 2 * 3_600_000 });
    expect(summarize(slice(report, 7, "b", now))).toMatchObject({ sent: 1, tracked: 1, opened: 1 });
    expect(summarize(slice(report, 0, "", now)).sent).toBe(3);
    expect(report.mails.map(stateOf)).toEqual(["opened", "opened", "maybe", "unopened"]);
  });

  it("reparte por días, semanas, meses y horas sin perder ninguno", () => {
    const days = overTime([at(24), at(20), at(20)], slice(report, 7, "", now).from, now);
    expect(days.map((d) => d.value)).toEqual([0, 0, 2, 0, 0, 0, 1]);
    const times = report.sent.map((x) => x.at);
    for (const from of [new Date(2026, 9, 1), new Date(2025, 0, 1)]) expect(overTime(times, from, now).reduce((n, b) => n + b.value, 0)).toBe(3);
    expect(byHour([at(24, 9), at(20, 9), at(1, 0)]).filter((b) => b.value).map((b) => [b.label, b.value])).toEqual([["0h", 1], ["9h", 2]]);
  });

  it("ejes y tiempos legibles", () => {
    expect([0, 1, 3, 5, 7, 9, 11, 37, 90, 130].map(axisTop)).toEqual([2, 2, 4, 6, 8, 10, 20, 40, 100, 200]);
    expect([20_000, 5 * 60_000, 3 * 3_600_000, 72 * 3_600_000].map(duration)).toEqual(["menos de 1 min", "5 min", "3 h", "3 días"]);
  });
});
