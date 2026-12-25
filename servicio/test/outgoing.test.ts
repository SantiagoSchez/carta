import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";
import { Account } from "../src/config.js";
import { encodeId } from "../src/messages.js";
import { cleanHtml, composeStart, draftOwner, embedBodyImages, forwardSubject, parseAddresses, replyRecipients, saveDraftFromPwa, sendDraftFromPwa, sendFromPwa, type ImapRunner, type Transport } from "../src/outgoing.js";
import { Pgp } from "../src/pgp.js";
import { FileSecretStore } from "../src/secrets.js";
import { Prefs } from "../src/prefs.js";
import type { PwaContext } from "../src/pwa.js";
import { Store, type StoredMessage } from "../src/store.js";
import { Uploads } from "../src/uploads.js";

const gmail = Account.parse({
  id: "gmail",
  address: "yo@gmail.com",
  fromName: "Alex",
  imap: { host: "imap.gmail.com" },
  smtp: { host: "smtp.gmail.com", port: 465, secure: true },
  auth: { type: "password" },
  gmail: true,
});

const outlook = Account.parse({
  id: "uni",
  address: "alex@universidad.example",
  fromName: "Alex",
  imap: { host: "outlook.office365.com" },
  smtp: { host: "smtp.office365.com", port: 587, secure: false },
  auth: { type: "microsoft-oauth" },
  gmail: false,
});

function msg(over: Partial<StoredMessage>): StoredMessage {
  return {
    account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 1, messageId: null, inReplyTo: null, references: null,
    date: Date.parse("2026-12-01T10:00:00Z"), from: { name: "Ana", address: "ana@x.es" }, to: [], cc: [], subject: "",
    seen: true, flagged: false, answered: false, draft: false, labels: ["\\Inbox"], size: 100, snippet: "", bodyText: "",
    bodyHtml: null, attachments: [], inline: [], ...over,
  };
}

function context(...messages: StoredMessage[]): PwaContext {
  const dir = mkdtempSync(join(tmpdir(), "outgoing-"));
  const store = new Store(":memory:");
  store.setFolder({ account: "gmail", path: "[Gmail]/Todos", specialUse: "\\All", uidValidity: "9", lastSync: 1 });
  store.insert(messages);
  return {
    settings: { accounts: [gmail] } as unknown as PwaContext["settings"],
    secrets: { get: () => undefined } as unknown as PwaContext["secrets"],
    dataDir: dir,
    uploads: new Uploads(dir),
    store,
    syncer: { requestSync: () => undefined, syncSoon: () => undefined } as unknown as PwaContext["syncer"],
    prefs: new Prefs(dir),
  };
}

function capture(): { transport: Transport; sent: { envelope: { from: string; to: string[] }; raw: Buffer }[] } {
  const sent: { envelope: { from: string; to: string[] }; raw: Buffer }[] = [];
  return { sent, transport: async () => ({ sendMail: async (m) => void sent.push(m) }) };
}

const original = msg({
  uid: 4,
  messageId: "<orig@x.es>",
  references: "<root@x.es>",
  subject: "Reunión",
  to: [{ name: "Alex", address: "yo@gmail.com" }, { name: "Bea", address: "bea@x.es" }],
  cc: [{ name: "", address: "carlos@x.es" }],
  bodyHtml: '<html><head><style>p{margin:0}</style></head><body><p>Hola</p><img src="cid:logo@x"></body></html>',
  inline: [{ part: "2", filename: "logo.png", contentType: "image/png", size: 3, cid: "logo@x" }],
});
const originalId = encodeId({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 4 });

describe("destinatarios de una respuesta", () => {
  it("responde al remitente o a Reply-To, y a todos sin las direcciones propias", () => {
    expect(replyRecipients(original, [], ["yo@gmail.com"], false)).toEqual({ to: ['"Ana" <ana@x.es>'], cc: [] });
    expect(replyRecipients(original, [{ name: "", address: "lista@x.es" }], ["yo@gmail.com"], false).to).toEqual(["lista@x.es"]);
    expect(replyRecipients(original, [], ["YO@gmail.com"], true)).toEqual({ to: ['"Ana" <ana@x.es>'], cc: ['"Bea" <bea@x.es>', "carlos@x.es"] });
  });

  it("al responder a uno propio, escribe otra vez a sus destinatarios", () => {
    const sent = msg({ from: { name: "Yo", address: "yo@gmail.com" }, to: [{ name: "Bea", address: "bea@x.es" }] });
    expect(replyRecipients(sent, [], ["yo@gmail.com"], false).to).toEqual(['"Bea" <bea@x.es>']);
  });
});

describe("cuerpo del correo", () => {
  it("quita scripts, marcos, manejadores y javascript:", () => {
    const html = cleanHtml('<div onclick="x()" contenteditable="true">a<script>alert(1)</script><iframe src="//e"></iframe><a href="javascript:x()">l</a></div>');
    expect(html).toBe('<div>a<a href="#">l</a></div>');
  });

  it("cambia las imágenes pegadas y las de correos citados por partes cid:, y deja las de fuera", async () => {
    const asked: unknown[] = [];
    const { html, inline } = await embedBodyImages(
      '<img src="data:image/png;base64,iVBORw0K"><img src="/api/messages/abc/parts/2"><img src="https://x.es/a.png"><img src="data:image/png;base64,iVBORw0K">',
      "gmail.com",
      async (wanted) => {
        asked.push(...wanted);
        return new Map([["abc/2", { content: Buffer.from("png"), filename: "logo.png", contentType: "image/png" }]]);
      },
    );
    expect(asked).toEqual([{ message: "abc", part: "2" }]);
    expect(inline).toHaveLength(2);
    expect(html.match(/cid:/g)).toHaveLength(3);
    expect(html).toContain('src="https://x.es/a.png"');
  });

  it("lee direcciones con nombre, en listas y con punto y coma, y omite las incompletas en borradores", () => {
    expect(parseAddresses(['"Ana" <ana@x.es>; bea@x.es', "carlos@x.es"], "Para").map((a) => a.address)).toEqual(["ana@x.es", "bea@x.es", "carlos@x.es"]);
    expect(() => parseAddresses(["ana"], "Para")).toThrow("Para: «ana» no es una dirección de correo");
    expect(parseAddresses(["ana", "bea@x.es"], "Para", false).map((a) => a.address)).toEqual(["bea@x.es"]);
  });

  it("pone RV: al reenviar, salvo que ya lo lleve", () => {
    expect(forwardSubject("Acta")).toBe("RV: Acta");
    expect(forwardSubject("Fwd: Acta")).toBe("Fwd: Acta");
  });
});

describe("abrir el editor", () => {
  it("responde con RE:, la cita de Outlook y las imágenes del original servidas por la PWA", async () => {
    const ctx = context(original);
    // Sin conexión IMAP no hay Reply-To: se responde al remitente.
    const start = await composeStart(ctx, "reply", originalId);
    expect(start.subject).toBe("RE: Reunión");
    expect(start.to).toEqual(['"Ana" <ana@x.es>']);
    expect(start.replyTo).toBe(originalId);
    expect(start.html).toContain("<b>De:</b> Ana &lt;ana@x.es&gt;");
    expect(start.html).toContain(`/api/messages/${originalId}/parts/2`);
    expect(start.html).toContain("<style>p{margin:0}</style>");
  });

  it("reenvía con RV: y los adjuntos del original", async () => {
    const withFile = msg({ ...original, attachments: [{ part: "3", filename: "acta.pdf", contentType: "application/pdf", size: 9 }] });
    const start = await composeStart(context(withFile), "forward", originalId);
    expect(start.subject).toBe("RV: Reunión");
    expect(start.to).toEqual([]);
    expect(start.attachments).toEqual([{ ref: { message: originalId, part: "3" }, filename: "acta.pdf", size: 9, contentType: "application/pdf" }]);
  });
});

describe("enviar", () => {
  it("envía en su hilo, con el CCO en el sobre pero no en las cabeceras", async () => {
    const ctx = context(original);
    const { transport, sent } = capture();
    const r = await sendFromPwa(
      ctx,
      { account: "gmail", to: ['"Ana" <ana@x.es>'], cc: [], bcc: ["oculto@x.es"], subject: "RE: Reunión", html: '<div>Vale</div><img src="data:image/png;base64,iVBORw0K">', replyTo: originalId, attachments: [] },
      transport,
      async () => undefined,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.envelope).toEqual({ from: "yo@gmail.com", to: ["ana@x.es", "oculto@x.es"] });
    const parsed = await simpleParser(sent[0]!.raw, { keepCidLinks: true });
    expect(parsed.messageId).toBe(r.messageId);
    expect(parsed.inReplyTo).toBe("<orig@x.es>");
    expect(parsed.references).toEqual(["<root@x.es>", "<orig@x.es>"]);
    expect(parsed.bcc).toBeUndefined();
    expect(parsed.html).toMatch(/src="cid:img1\./);
    expect(parsed.attachments.map((a) => a.contentType)).toEqual(["image/png"]);
    expect(parsed.text).toContain("Vale");
  });

  it("no envía sin destinatarios ni con una dirección mal escrita", async () => {
    const { transport, sent } = capture();
    const base = { account: "gmail", cc: [], bcc: [], subject: "x", html: "<div>x</div>", attachments: [] };
    await expect(sendFromPwa(context(), { ...base, to: [] }, transport)).rejects.toThrow("Falta a quién enviarlo");
    await expect(sendFromPwa(context(), { ...base, to: ["ana"] }, transport)).rejects.toThrow("no es una dirección");
    expect(sent).toHaveLength(0);
  });

  it("si el servidor SMTP lo rechaza, lo dice", async () => {
    const failing: Transport = async () => ({ sendMail: async () => Promise.reject(Object.assign(new Error("x"), { response: "535 5.7.8 Authentication failed" })) });
    await expect(sendFromPwa(context(), { account: "gmail", to: ["ana@x.es"], cc: [], bcc: [], subject: "x", html: "x", attachments: [] }, failing)).rejects.toThrow(
      "No se ha enviado: 535 5.7.8 Authentication failed",
    );
  });
});

describe("contactos", () => {
  it("reúne remitentes y destinatarios, pesa más a quien se escribe y se queda con el nombre más reciente", () => {
    const store = new Store(":memory:");
    store.setFolder({ account: "gmail", path: "[Gmail]/Todos", specialUse: "\\All", uidValidity: "9", lastSync: 1 });
    store.insert([
      msg({ uid: 1, from: { name: "Ana López", address: "Ana@x.es" }, date: 1 }),
      msg({ uid: 2, from: { name: "Ana", address: "ana@x.es" }, date: 2 }),
      msg({ uid: 3, from: { name: "Yo", address: "yo@gmail.com" }, to: [{ name: "Bea", address: "bea@x.es" }], date: 3 }),
    ]);
    const list = store.contacts(["yo@gmail.com"]);
    expect(list.find((c) => c.address === "ana@x.es")).toEqual({ address: "ana@x.es", name: "Ana", score: 2, last: 2 });
    expect(list.find((c) => c.address === "bea@x.es")?.score).toBe(5);
  });
});

describe("borradores en Outlook/Exchange", () => {
  it("indexa el borrador recién guardado al vuelo, pide syncSoon y redirige ids sustituidos", async () => {
    const dir = mkdtempSync(join(tmpdir(), "outlook-drafts-"));
    const store = new Store(":memory:");
    store.setFolder({ account: "uni", path: "INBOX", specialUse: "\\Inbox", uidValidity: "10", lastSync: 1 });
    store.setFolder({ account: "uni", path: "Borradores", specialUse: "\\Drafts", uidValidity: "20", lastSync: 1 });
    const orig = msg({
      account: "uni",
      folder: "INBOX",
      uidValidity: "10",
      uid: 1,
      messageId: "<orig-uni@x.es>",
      subject: "Convocatoria",
      from: { name: "Ana", address: "ana@universidad.example" },
      to: [{ name: "Alex", address: "alex@universidad.example" }],
      labels: [],
    });
    store.insert([orig]);
    const origId = encodeId({ account: "uni", folder: "INBOX", uidValidity: "10", uid: 1 });

    const syncSoonCalls: [string, number | undefined][] = [];
    const ctx: PwaContext = {
      settings: { accounts: [outlook] } as unknown as PwaContext["settings"],
      secrets: { get: () => undefined } as unknown as PwaContext["secrets"],
      dataDir: dir,
      uploads: new Uploads(dir),
      store,
      syncer: {
        requestSync: () => {
          throw new Error("no debería usar requestSync con enfriamiento");
        },
        syncSoon: (id: string, delay?: number) => void syncSoonCalls.push([id, delay]),
      } as unknown as PwaContext["syncer"],
      prefs: new Prefs(dir),
    };

    // Servidor IMAP simulado para Borradores: el primer APPEND devuelve UIDPLUS; el segundo omite uid (como algunos Exchange).
    const serverDrafts = new Map<number, { raw: Buffer; messageId: string; subject: string; inReplyTo: string | null }>();
    let nextUid = 100;
    const runImap: ImapRunner = async (_acc, _sec, fn) => {
      const client = {
        mailbox: { uidValidity: 20n },
        list: async () => [
          { path: "INBOX", flags: new Set() },
          { path: "Borradores", flags: new Set() }, // sin SPECIAL-USE explícito
        ],
        append: async (_folder: string, raw: Buffer) => {
          const uid = ++nextUid;
          const parsed = await simpleParser(raw);
          serverDrafts.set(uid, { raw, messageId: parsed.messageId ?? "", subject: parsed.subject ?? "", inReplyTo: parsed.inReplyTo ?? null });
          // El segundo guardado simula un servidor que no devuelve APPENDUID.
          return uid === 101 ? { uid, uidValidity: 20n } : { uidValidity: 20n };
        },
        getMailboxLock: async () => ({ release: () => undefined }),
        search: async () => [...serverDrafts.keys()],
        fetchAll: async (range: string) => {
          const uid = Number(range);
          const item = serverDrafts.get(uid);
          if (!item) return [];
          return [
            {
              uid,
              envelope: {
                messageId: item.messageId,
                inReplyTo: item.inReplyTo ?? undefined,
                subject: item.subject,
                from: [{ name: "Alex", address: "alex@universidad.example" }],
                to: [{ name: "Ana", address: "ana@universidad.example" }],
              },
              flags: new Set(["\\Draft", "\\Seen"]),
              internalDate: new Date(),
              size: item.raw.length,
              bodyStructure: { type: "text/html", part: "1" },
            },
          ];
        },
        fetch: async function* (range: string) {
          for (const part of range.split(",")) {
            const uid = Number(part);
            const item = serverDrafts.get(uid);
            if (!item) continue;
            yield {
              uid,
              source: item.raw,
              envelope: { messageId: item.messageId },
            };
          }
        },
      } as unknown as ImapFlow;
      return fn(client);
    };

    const removedOld: unknown[] = [];
    const removeOld = async (c: PwaContext, _acc: Account, rep: { id?: string | null; messageId?: string | null } | undefined) => {
      removedOld.push(rep);
      if (rep?.id) {
        const ref = { account: "uni", folder: "Borradores", uid: 101 };
        c.store.delete(ref.account, ref.folder, [ref.uid]);
      }
      return true;
    };

    // 1) Primer guardado de un borrador de respuesta.
    const r1 = await saveDraftFromPwa(
      ctx,
      {
        account: "uni",
        to: ["ana@universidad.example"],
        cc: [],
        bcc: [],
        subject: "RE: Convocatoria",
        html: "<div>Primera versión</div>",
        replyTo: origId,
        attachments: [],
      },
      runImap,
      removeOld,
    );
    expect(r1.draftId).toBeTruthy();
    expect(syncSoonCalls).toHaveLength(1);
    // Ya está en la copia local sin esperar a la sincronización periódica, y el hilo en INBOX marca hasDraft.
    expect(store.list({ view: "drafts", threads: false }).map((d) => d.snippet)).toEqual(["Primera versión"]);
    expect(store.list({ view: "inbox" })[0]?.hasDraft).toBe(true);

    // 2) Segundo guardado sustituyendo al primero (incluso sin APPENDUID y tras archivar/quitar el original).
    store.delete("uni", "INBOX", [1]);
    const r2 = await saveDraftFromPwa(
      ctx,
      {
        account: "uni",
        to: ["ana@universidad.example", "direccion-incompleta"],
        cc: [],
        bcc: [],
        subject: "RE: Convocatoria",
        html: "<div>Segunda versión completa</div>",
        replyTo: origId,
        thread: { inReplyTo: "<orig-uni@x.es>", references: "<orig-uni@x.es>" },
        attachments: [],
        replaces: { id: r1.draftId, messageId: r1.messageId },
      },
      runImap,
      removeOld,
    );
    expect(r2.draftId).toBeTruthy();
    expect(r2.draftId).not.toBe(r1.draftId);
    expect(removedOld).toHaveLength(2);
    expect(store.list({ view: "drafts", threads: false }).map((d) => d.snippet)).toEqual(["Segunda versión completa"]);

    // 3) Reabrir el id antiguo (p. ej. al pulsar Atrás en el navegador) redirige al nuevo borrador en vez de dar 404.
    const reopened = await composeStart(ctx, "draft", r1.draftId!);
    expect(reopened.html).toContain("Segunda versión completa");
    expect(reopened.replaces?.id).toBe(r2.draftId);
  });
});

describe("enviar borrador sin editar", () => {
  it("envía un borrador tal cual con su hilo y CCO, pasa replyTo y replaces a afterSend y lo quita de la copia local", async () => {
    const draft = msg({
      uid: 9,
      messageId: "<draft-9@gmail.com>",
      inReplyTo: "<orig@x.es>",
      references: "<root@x.es> <orig@x.es>",
      from: { name: "Alex", address: "yo@gmail.com" },
      to: [{ name: "Ana", address: "ana@x.es" }],
      cc: [{ name: "Bea", address: "bea@x.es" }],
      subject: "RE: Reunión",
      draft: true,
      labels: ["\\Draft"],
      bodyHtml: "<html><body><div>Confirmo asistencia.</div></body></html>",
      bodyText: "Confirmo asistencia.",
    });
    const draftId = encodeId({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 9 });
    const ctx = context(original, draft);
    const { transport, sent } = capture();
    let afterInput: { replyTo?: string; replaces?: { id?: string | null; messageId?: string | null } } | null = null;

    const r = await sendDraftFromPwa(
      ctx,
      draftId,
      transport,
      async (_ctx, _acc, input) => {
        afterInput = { replyTo: input.replyTo, replaces: input.replaces };
      },
      async () => ({ replyTo: [], bcc: [{ name: "", address: "oculto@x.es" }] }),
    );
    await r.done;

    expect(sent).toHaveLength(1);
    expect(sent[0]!.envelope).toEqual({ from: "yo@gmail.com", to: ["ana@x.es", "bea@x.es", "oculto@x.es"] });
    const parsed = await simpleParser(sent[0]!.raw);
    expect(parsed.subject).toBe("RE: Reunión");
    expect(parsed.inReplyTo).toBe("<orig@x.es>");
    expect(parsed.references).toEqual(["<root@x.es>", "<orig@x.es>"]);
    expect(parsed.bcc).toBeUndefined();
    expect(parsed.text).toContain("Confirmo asistencia.");
    expect(afterInput).toEqual({
      replyTo: originalId,
      replaces: { id: draftId, messageId: "<draft-9@gmail.com>" },
    });
    // El borrador desaparece al momento de la copia local.
    expect(ctx.store.get({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 9 })).toBeNull();
  });

  it("firma con PGP si la cuenta tiene activada la firma por defecto", async () => {
    const draft = msg({
      uid: 10,
      messageId: "<draft-10@gmail.com>",
      from: { name: "Alex", address: "yo@gmail.com" },
      to: [{ name: "Ana", address: "ana@x.es" }],
      subject: "Firmado",
      draft: true,
      labels: ["\\Draft"],
      bodyText: "Mensaje firmado automáticamente",
    });
    const draftId = encodeId({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 10 });
    const ctx = context(draft);
    ctx.secrets = new FileSecretStore(ctx.dataDir);
    const pgp = new Pgp(ctx.dataDir, ctx.secrets, ctx.prefs);
    await pgp.generateOwnKey(gmail);
    ctx.prefs.setPgpSignByDefault("gmail", true);

    const { transport, sent } = capture();
    await sendDraftFromPwa(ctx, draftId, transport, async () => undefined, async () => null);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.raw.toString("latin1")).toContain("multipart/signed");
  });

  it("rechaza correos que no son borradores, borradores cifrados y borradores sin destinatarios", async () => {
    const emptyDraft = msg({ uid: 11, draft: true, labels: ["\\Draft"], to: [], cc: [], subject: "Vacío", bodyText: "hola" });
    const encryptedDraft = msg({ uid: 12, draft: true, labels: ["\\Draft"], to: [{ name: "Ana", address: "ana@x.es" }], subject: "Cifrado", pgp: "encrypted" });
    const ctx = context(original, emptyDraft, encryptedDraft);
    const { transport, sent } = capture();
    const emptyId = encodeId({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 11 });
    const encId = encodeId({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 12 });

    await expect(sendDraftFromPwa(ctx, originalId, transport, async () => undefined, async () => null)).rejects.toThrow("solo se pueden enviar borradores");
    await expect(sendDraftFromPwa(ctx, encId, transport, async () => undefined, async () => null)).rejects.toThrow("borrador cifrado");
    await expect(sendDraftFromPwa(ctx, emptyId, transport, async () => undefined, async () => null)).rejects.toThrow("Falta a quién enviarlo");
    expect(sent).toHaveLength(0);
  });
});

it("el borrador sustituido se busca en la cuenta en la que se guardó, no en la elegida después", () => {
  const [a, b] = ["a", "b"].map((id) => Account.parse({ id, address: `${id}@x.example`, fromName: id, imap: { host: "i.example" }, smtp: { host: "s.example" }, auth: { type: "password" } })) as [Account, Account];
  const ctx = { settings: { accounts: [a, b] } } as unknown as PwaContext;
  const id = encodeId({ account: "a", folder: "Drafts", uidValidity: "1", uid: 7 });
  expect(draftOwner(ctx, b, { id })).toBe(a);
  expect(draftOwner(ctx, b, { messageId: "<1@x>", account: "a" })).toBe(a);
  for (const replaces of [undefined, { messageId: "<1@x>" }, { id: "no-vale" }, { messageId: "<1@x>", account: "borrada" }]) expect(draftOwner(ctx, b, replaces)).toBe(b);
});
