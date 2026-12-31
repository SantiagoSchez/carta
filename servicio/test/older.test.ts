// Correos más antiguos que la ventana: se piden por tandas, y la sincronización los respeta.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../src/config.js";
import { hasOlder, loadOlder, olderTargets, scopeCriteria } from "../src/older.js";
import type { SecretStore } from "../src/secrets.js";
import { Store } from "../src/store.js";
import { Syncer } from "../src/sync.js";

const DAY = 86_400_000;
interface Mail { uid: number; days: number; flagged?: boolean; labels?: string[] }
const imap = vi.hoisted(() => ({ boxes: {} as Record<string, unknown[]>, list: [] as unknown[], fail: false, refuse: false, searches: 0 }));
const dateOf = (m: Mail) => new Date(Math.floor(Date.now() / DAY) * DAY - m.days * DAY + 3_600_000);

vi.mock("../src/imap.js", async (orig) => ({
  ...(await orig<typeof import("../src/imap.js")>()),
  withConnection: async (_a: unknown, _s: unknown, fn: (c: unknown) => Promise<unknown>) => {
    if (imap.fail) throw new Error("sin red");
    let open = "";
    const box = () => imap.boxes[open] as Mail[];
    const expand = (r: string | number[]) => (Array.isArray(r) ? r : r.split(",").flatMap((p) => { const [a, b] = p.split(":").map(Number); return Array.from({ length: (b ?? a!) - a! + 1 }, (_, i) => a! + i); }));
    const client = {
      mailbox: { uidValidity: 7n },
      fetchAll: async (range: string) => Array.fromAsync(client.fetch(range)),
      list: async () => imap.list,
      getMailboxLock: async (path: string) => ((open = path), { release: () => undefined }),
      search: async (q: { since?: Date; before?: Date; flagged?: boolean; gmraw?: string; uid?: string }) => {
        imap.searches++;
        if (imap.refuse) return false;
        const day = (d: Date) => Math.floor(d.getTime() / DAY);
        const uids = q.uid ? new Set(expand(q.uid)) : null;
        return box()
          .filter((m) => (!q.since || day(dateOf(m)) >= day(q.since)) && (!q.before || day(dateOf(m)) < day(q.before)))
          .filter((m) => (!q.flagged || m.flagged) && (!uids || uids.has(m.uid)))
          .filter((m) => !q.gmraw || (q.gmraw === "in:inbox" ? m.labels?.includes("\\Inbox") : m.labels?.some((l) => q.gmraw!.includes(`"${l}"`))))
          .map((m) => m.uid);
      },
      fetch: async function* (range: string | number[]) {
        const want = new Set(expand(range));
        for (const m of box()) {
          if (want.has(m.uid)) yield { uid: m.uid, flags: new Set(m.flagged ? ["\\Flagged"] : []), labels: new Set(m.labels ?? []), internalDate: dateOf(m), size: 10, envelope: { messageId: `<${open}-${m.uid}@x.example>`, subject: `n${m.uid}` }, bodyStructure: { type: "text/plain", part: "1", size: 1 }, source: Buffer.from("Subject: x\r\n\r\nhola") };
        }
      },
    };
    return fn(client);
  },
}));

const box = (path: string, specialUse?: string) => ({ path, specialUse, delimiter: "/", flags: new Set<string>() });
const acc = (id: string, gmail = false) => ({ id, address: `${id}@x.example`, gmail }) as unknown as Account;
const secrets = {} as SecretStore;
let store: Store;
const sync = (...accounts: Account[]) => new Syncer({ store, secrets, settings: () => ({ accounts }) as never }).syncAll();
const uids = (folder: string, account = "a") => store.uids(account, folder).sort((x, y) => x - y);

beforeEach(() => {
  store = new Store(":memory:");
  imap.fail = false;
  imap.refuse = false;
  imap.list = [box("INBOX"), box("Obras"), box("Drafts", "\\Drafts")];
  imap.boxes = { INBOX: [], Obras: [], Drafts: [] };
});

describe("cargar más antiguos", () => {
  it("trae tandas de unos 50 por días enteros hasta acabar, y otra vuelta no los borra", async () => {
    // Uno al día desde hace 1 hasta hace 210.
    imap.boxes.INBOX = Array.from({ length: 210 }, (_, i) => ({ uid: 210 - i, days: i + 1 }));
    const a = acc("a");
    await sync(a);
    const start = uids("INBOX").length;
    expect(start).toBeGreaterThanOrEqual(89);
    expect(start).toBeLessThanOrEqual(91);
    const r = await loadOlder(store, secrets, [a], { view: "inbox" });
    expect(r).toMatchObject({ loaded: 50, more: true, failed: [] });
    // Seguidos, sin huecos: los más recientes de los que faltaban.
    expect(uids("INBOX")).toEqual(Array.from({ length: start + 50 }, (_, i) => 210 - start - 50 + 1 + i));
    await sync(a);
    expect(uids("INBOX")).toHaveLength(start + 50);
    await loadOlder(store, secrets, [a], { view: "inbox" });
    const last = await loadOlder(store, secrets, [a], { view: "inbox" });
    expect(last.more).toBe(false);
    expect(uids("INBOX")).toHaveLength(210);
    // Uno que se borra en el servidor sí se va.
    imap.boxes.INBOX = (imap.boxes.INBOX as Mail[]).filter((m) => m.uid !== 5);
    await sync(a);
    expect(uids("INBOX")).toHaveLength(209);
  });

  it("un día con más de una tanda entra entero, y salta los años sin correo", async () => {
    imap.boxes.INBOX = [...Array.from({ length: 70 }, (_, i) => ({ uid: 100 + i, days: 1200 })), { uid: 1, days: 2000 }];
    const a = acc("a");
    await sync(a);
    expect(await loadOlder(store, secrets, [a], { view: "inbox" })).toMatchObject({ loaded: 70, more: true });
    expect(await loadOlder(store, secrets, [a], { view: "inbox" })).toMatchObject({ loaded: 1, more: false });
  });

  it("solo toca lo que se pide: las otras carpetas siguen con su ventana, y los borradores no lo ofrecen", async () => {
    imap.boxes.INBOX = [{ uid: 1, days: 300 }];
    imap.boxes.Obras = [{ uid: 2, days: 300 }, { uid: 3, days: 400, flagged: true }];
    const a = acc("a");
    await sync(a);
    await loadOlder(store, secrets, [a], { account: "a", folder: "Obras" });
    expect([uids("INBOX"), uids("Obras")]).toEqual([[], [2, 3]]);
    expect(hasOlder(store, olderTargets(store, [a], { view: "drafts" }))).toBe(false);
    expect(hasOlder(store, olderTargets(store, [a], { view: "inbox" }))).toBe(true);
  });

  it("Marcados trae los marcados de todas las carpetas", async () => {
    imap.boxes.INBOX = [{ uid: 1, days: 300 }, { uid: 2, days: 300, flagged: true }];
    imap.boxes.Obras = [{ uid: 3, days: 400, flagged: true }];
    const a = acc("a");
    await sync(a);
    expect(await loadOlder(store, secrets, [a], { view: "flagged" })).toMatchObject({ loaded: 2, more: false });
    await sync(a);
    expect([uids("INBOX"), uids("Obras")]).toEqual([[2], [3]]);
  });

  it("en Gmail, una etiqueta trae los suyos de \\All y sobreviven a la siguiente vuelta", async () => {
    const ALL = "[Gmail]/Todos";
    imap.list = [box("INBOX"), box(ALL, "\\All"), box("Obras/Norte")];
    imap.boxes = { [ALL]: [{ uid: 1, days: 300, labels: ["Obras/Norte"] }, { uid: 2, days: 300, labels: ["\\Inbox"] }, { uid: 3, days: 300 }] };
    const g = acc("g", true);
    await sync(g);
    await loadOlder(store, secrets, [g], { account: "g", label: "Obras/Norte" });
    await sync(g);
    expect(uids(ALL, "g")).toEqual([1]);
    await loadOlder(store, secrets, [g], { view: "inbox" });
    // Al archivarlo deja la bandeja, pero sigue en la copia.
    store.keep("g", ALL, [2]);
    (imap.boxes[ALL] as Mail[])[1]!.labels = [];
    await sync(g);
    expect(uids(ALL, "g")).toEqual([1, 2]);
    store.removeLabel("g", "Obras/Norte");
    expect(store.olderScopes("g", ALL).map((s) => s.scope)).toEqual(["\\Inbox"]);
    expect(store.list({ account: "g", label: "Obras/Norte" })).toEqual([]);
    expect(scopeCriteria("Obras/Norte (2)")).toEqual({ gmraw: '{label:"Obras/Norte (2)" label:obras-norte--2-}' });
  });

  it("si el servidor rechaza la búsqueda, es un error: ni vacía la carpeta ni da por pedido nada", async () => {
    imap.boxes.INBOX = [{ uid: 1, days: 1 }, { uid: 2, days: 300 }];
    const a = acc("a");
    await sync(a);
    imap.refuse = true;
    const syncer = new Syncer({ store, secrets, settings: () => ({ accounts: [a] }) as never });
    await syncer.syncAll();
    expect(uids("INBOX")).toEqual([1]);
    expect(syncer.statuses().a).toMatchObject({ state: "error", lastError: expect.stringContaining("INBOX: El servidor ha rechazado la búsqueda") });
    expect(await loadOlder(store, secrets, [a], { view: "inbox" })).toMatchObject({ loaded: 0, more: true, failed: [{ account: "a" }] });
  });

  it("si el servidor no responde lo dice, y no da por pedido nada", async () => {
    imap.boxes.INBOX = [{ uid: 1, days: 300 }];
    const a = acc("a");
    await sync(a);
    imap.fail = true;
    expect(await loadOlder(store, secrets, [a], { view: "inbox" })).toEqual({ loaded: 0, more: true, failed: [{ account: "a", error: "sin red" }] });
  });
});
