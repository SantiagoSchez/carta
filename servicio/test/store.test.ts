import type { ImapFlow, ListResponse, MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { Account } from "../src/config.js";
import { resolveFolder } from "../src/imap.js";
import { decodeId } from "../src/messages.js";
import { parseSearch, Store, type StoredMessage } from "../src/store.js";
import { snippetOf, specialUseOf, syncedFolders, uidRange, walkStructure } from "../src/sync.js";

function msg(over: Partial<StoredMessage>): StoredMessage {
  return {
    account: "estudio", folder: "INBOX", uidValidity: "7", uid: 1, messageId: null, inReplyTo: null, references: null,
    date: Date.parse("2026-12-01T10:00:00Z"), from: { name: "Ana", address: "ana@x.es" }, to: [], cc: [], subject: "",
    seen: false, flagged: false, answered: false, draft: false, labels: [], size: 100, snippet: "", bodyText: "",
    bodyHtml: null, attachments: [], inline: [], ...over,
  };
}

const uids = (list: { id: string }[]) => list.map((m) => decodeId(m.id).uid);
const me = { estudio: "Alex@Estudio.example", gmail: "yo@gmail.com" };

function storeWith(...messages: StoredMessage[]): Store {
  const s = new Store(":memory:");
  s.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 1 });
  s.setFolder({ account: "estudio", path: "Elementos enviados", specialUse: "\\Sent", uidValidity: "7", lastSync: 1 });
  s.setFolder({ account: "estudio", path: "Borrador", specialUse: "\\Drafts", uidValidity: "7", lastSync: 1 });
  s.setFolder({ account: "estudio", path: "Elementos eliminados", specialUse: "\\Trash", uidValidity: "7", lastSync: 1 });
  s.setFolder({ account: "gmail", path: "[Gmail]/Todos", specialUse: "\\All", uidValidity: "9", lastSync: 1 });
  s.insert(messages);
  return s;
}

const day = (d: number) => Date.parse(`2026-12-${String(d).padStart(2, "0")}T10:00:00Z`);
const a = msg({ uid: 1, subject: "Reunión del equipo de proyecto", bodyText: "Orden del día y acta", messageId: "<a@x>", date: day(1), to: [{ name: "", address: "alex@estudio.example" }] });
// Mi respuesta, en Enviados: entra en la conversación aunque esté en otra carpeta.
const mine = msg({ folder: "Elementos enviados", uid: 3, subject: "RE: Reunión", messageId: "<m@x>", inReplyTo: "<a@x>", references: "<a@x>", seen: true, date: day(2), from: { name: "Alex", address: "alex@estudio.example" } });
const b = msg({ uid: 2, subject: "RE: Reunión", messageId: "<b@x>", inReplyTo: "<m@x>", references: "<a@x> <m@x>", seen: true, date: day(3), from: { name: "Bea", address: "bea@x.es" }, attachments: [{ part: "2", filename: "acta.pdf", contentType: "application/pdf", size: 9 }] });
const draft = msg({ folder: "Borrador", uid: 5, subject: "Borrador mío", draft: true, seen: true });
const trashed = msg({ folder: "Elementos eliminados", uid: 8, subject: "Acta vieja", bodyText: "acta", messageId: "<t@x>", date: day(4) });
const g1 = msg({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 10, subject: "Factura", gmThreadId: "77", labels: ["\\Inbox", "Facturas"], date: day(5) });
const g2 = msg({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 11, subject: "Re: Factura", gmThreadId: "77", labels: ["\\Sent"], seen: true, date: day(6) });

describe("Store: conversaciones", () => {
  it("agrupa por hilo en todas las carpetas y enseña el último correo que pasa el filtro", () => {
    const s = storeWith(a, mine, b, draft, g1, g2);
    const inbox = s.list({ view: "inbox" });
    expect(inbox.map((c) => [c.subject, c.count, c.unread])).toEqual([
      ["Factura", 2, true],
      ["RE: Reunión", 3, true],
    ]);
    expect(inbox[1]!.participants.map((p) => p.name)).toEqual(["Ana", "Alex", "Bea"]);
    expect(inbox[1]!.hasAttachments).toBe(true);
    // Cada hilo con más de un correo incluye sus mensajes del más reciente al más antiguo para desplegarlos en la lista.
    expect(inbox[1]!.messages?.map((m) => [m.from?.name, m.folder, m.unread])).toEqual([
      ["Bea", "INBOX", false],
      ["Alex", "Elementos enviados", false],
      ["Ana", "INBOX", true],
    ]);
    expect(inbox[0]!.messages?.map((m) => [decodeId(m.id).uid, m.labels])).toEqual([
      [11, ["\\Sent"]],
      [10, ["\\Inbox", "Facturas"]],
    ]);
    expect(s.list({ view: "sent" }).map((c) => c.subject)).toEqual(["Re: Factura", "RE: Reunión"]);
    expect(s.list({ view: "drafts", threads: false }).map((c) => c.subject)).toEqual(["Borrador mío"]);
    expect(s.list({ view: "drafts", threads: false })[0]!.messages).toBeUndefined();
    expect(s.list({ account: "gmail", label: "Facturas" }).map((c) => c.subject)).toEqual(["Factura"]);
  });

  it("deduplica mensajes repetidos en dos carpetas al construir los hilos de la lista", () => {
    const copy = msg({ folder: "Elementos enviados", uid: 4, subject: "RE: Reunión", messageId: "<b@x>", inReplyTo: "<m@x>", seen: true, date: day(3), from: { name: "Bea", address: "bea@x.es" } });
    const single = msg({ uid: 99, subject: "Suelto", messageId: "<solo@x>", date: day(10) });
    const s = storeWith(a, mine, b, copy, single);
    const inbox = s.list({ view: "inbox" });
    expect(inbox[0]!.count).toBe(1);
    expect(inbox[0]!.messages).toBeUndefined();
    expect(inbox[1]!.count).toBe(3);
    expect(inbox[1]!.messages?.map((m) => `${m.folder}/${decodeId(m.id).uid}`)).toEqual(["INBOX/2", "Elementos enviados/3", "INBOX/1"]);
  });

  it("une el hilo aunque los correos lleguen del más reciente al más antiguo", () => {
    const s = storeWith(b, mine, a);
    const conv = s.conversation(s.get({ account: "estudio", folder: "INBOX", uidValidity: "7", uid: 2 })!);
    expect(conv.map((m) => m.uid)).toEqual([1, 3, 2]);
    expect(s.list({}).length).toBe(1);
  });

  it("da todas las copias del hilo, también las repetidas en dos carpetas, para llevarlas a la papelera", () => {
    const copy = msg({ folder: "Elementos enviados", uid: 4, subject: "RE: Reunión", messageId: "<b@x>", inReplyTo: "<m@x>", date: day(3) });
    const s = storeWith(a, mine, b, copy);
    const first = s.get({ account: "estudio", folder: "INBOX", uidValidity: "7", uid: 1 })!;
    expect(s.conversation(first).map((m) => m.uid)).toEqual([1, 3, 2]);
    expect(s.threadCopies(first).map((m) => `${m.folder}/${m.uid}`).sort()).toEqual(["Elementos enviados/3", "Elementos enviados/4", "INBOX/1", "INBOX/2"]);
  });

  it("marca como respondidas las conversaciones con \\Answered o con un correo mío después del primero", () => {
    const answered = msg({ uid: 30, subject: "Otra", messageId: "<o@x>", answered: true, date: day(8) });
    const s = storeWith(a, mine, b, g1, g2, answered);
    expect(s.list({ view: "inbox", me }).map((c) => [c.subject, c.replied])).toEqual([
      ["Otra", true],
      ["Factura", false],
      ["RE: Reunión", true],
    ]);
  });

  it("fija conversaciones arriba del todo", () => {
    const s = storeWith(a, mine, b, g1);
    s.setPins([{ account: "estudio", messageId: "<a@x>" }]);
    const list = s.list({ view: "inbox" });
    expect(list.map((c) => [c.subject, c.pinned])).toEqual([
      ["RE: Reunión", true],
      ["Factura", false],
    ]);
  });

  it("filtra como Outlook: no leídos, marcados, con adjuntos, para mí y menciones", () => {
    const mention = msg({ uid: 20, subject: "Mención", messageId: "<n@x>", date: day(7), bodyHtml: '<p>Hola <a href="mailto:alex@estudio.example">@Alex</a></p>' });
    const s = storeWith(a, mine, b, g1, mention);
    expect(s.list({ view: "inbox", unread: true }).map((c) => c.subject)).toEqual(["Mención", "Factura", "Reunión del equipo de proyecto"]);
    expect(s.list({ view: "inbox", attachments: true }).map((c) => c.subject)).toEqual(["RE: Reunión"]);
    expect(s.list({ view: "inbox", toMe: true, me }).map((c) => c.subject)).toEqual(["Reunión del equipo de proyecto"]);
    expect(s.list({ view: "inbox", mentions: true, me }).map((c) => c.subject)).toEqual(["Mención"]);
    expect(s.list({ view: "inbox", sort: "subject" }).map((c) => c.subject)).toEqual(["Factura", "Mención", "RE: Reunión"]);
    expect(s.list({ view: "inbox", ascending: true }).map((c) => c.subject)).toEqual(["RE: Reunión", "Factura", "Mención"]);
  });

  it("busca sin acentos, por prefijo y por campos, sin mirar la papelera salvo dentro de ella", () => {
    const s = storeWith(a, mine, b, trashed, g1);
    expect(uids(s.list({ q: "reunion equi", threads: false }))).toEqual([1]);
    expect(uids(s.list({ q: "acta", threads: false }))).toEqual([1]);
    expect(uids(s.list({ q: "acta", view: "trash", threads: false }))).toEqual([8]);
    expect(uids(s.list({ q: "de:bea", threads: false }))).toEqual([2]);
    expect(uids(s.list({ q: "tiene:adjuntos", threads: false }))).toEqual([2]);
    expect(s.list({ q: '"); DROP TABLE messages; --' })).toEqual([]);
  });

  it("pagina con offset y da ids que entiende el MCP", () => {
    const s = storeWith(a, g1, draft);
    expect(uids(s.list({ limit: 2 }))).toEqual([10, 1]);
    expect(uids(s.list({ limit: 2, offset: 2 }))).toEqual([5]);
    expect(decodeId(s.list({ limit: 1 })[0]!.id)).toEqual({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 10 });
  });

  it("cuenta los no leídos por carpeta y vista, y actualiza marcas y borrados", () => {
    const s = storeWith(a, mine, b, draft, g1);
    expect(s.counts()).toEqual({
      estudio: {
        folders: { INBOX: 1 },
        views: { inbox: 1 },
        labels: {},
        totalFolders: { INBOX: 2, "Elementos enviados": 1, Borrador: 1 },
        totals: { inbox: 2, sent: 1, drafts: 1 },
        totalLabels: {},
      },
      gmail: { folders: { "[Gmail]/Todos": 1 }, views: { inbox: 1 }, labels: { Facturas: 1 }, totalFolders: { "[Gmail]/Todos": 1 }, totals: { inbox: 1 }, totalLabels: { Facturas: 1 } },
    });
    s.updateFlags("estudio", "INBOX", [{ uid: 1, seen: true, flagged: true, answered: false, draft: false, labels: [] }]);
    expect(s.counts().estudio).toMatchObject({ folders: {}, views: {}, totals: { inbox: 2, drafts: 1, flagged: 1 } });
    s.delete("estudio", "INBOX", [1]);
    expect(s.list({ q: "acta" })).toEqual([]);
    expect(s.labels("gmail")).toEqual(["Facturas"]);
  });

  it("enseña también las etiquetas de Gmail sin correos, y las olvida con su cuenta", () => {
    const s = storeWith(g1);
    s.setLabels("gmail", ["Viajes", "Facturas"]);
    s.addLabel("gmail", "Nueva");
    expect(s.labels("gmail")).toEqual(["Facturas", "Nueva", "Viajes"]);
    s.dropAccountsExcept([]);
    expect(s.labels("gmail")).toEqual([]);
  });

  it("borra lo de las cuentas que ya no están", () => {
    const s = storeWith(a, g1);
    s.dropAccountsExcept(["gmail"]);
    expect(s.stats()).toEqual([{ account: "gmail", messages: 1 }]);
    expect(s.folders("estudio")).toEqual([]);
  });
});

describe("parseSearch", () => {
  it("traduce de:, para:, asunto: y tiene:adjuntos, y escapa la sintaxis de FTS5", () => {
    expect(parseSearch('informe de:ana asunto:"acta final" tiene:adjuntos')).toEqual({
      fts: '"informe" sender : ("ana"*) subject : ("acta" "final"*)',
      attachments: true,
    });
    expect(parseSearch('informe "fin').fts).toBe('"informe" "fin"*');
    expect(parseSearch("  ").fts).toBeNull();
  });
});

describe("sincronización: piezas puras", () => {
  it("compacta los UID en rangos", () => {
    expect(uidRange([9, 1, 2, 3, 7, 10, 2])).toBe("1:3,7,9:10");
  });

  it("en Gmail sincroniza \\All, papelera y spam; en las demás, todo lo que es correo", () => {
    const f = (path: string, specialUse?: string, flags: string[] = []) => ({ path, specialUse, flags: new Set(flags) }) as unknown as ListResponse;
    const list = [f("INBOX", "\\Inbox"), f("[Gmail]/Todos", "\\All"), f("[Gmail]/Papelera", "\\Trash"), f("Correo no deseado"),
      f("Calendario"), f("Problemas de sincronización/Conflictos"), f("Boletines"), f("[Gmail]", undefined, ["\\Noselect"])];
    const base = { name: "x", address: "a@b.es", fromName: "x", imap: { host: "h" }, auth: { type: "password" } };
    const gmail = Account.parse({ ...base, id: "gmail", gmail: true });
    const estudio = Account.parse({ ...base, id: "estudio" });
    expect(syncedFolders(gmail, list).map((x) => x.path)).toEqual(["[Gmail]/Todos", "[Gmail]/Papelera"]);
    expect(syncedFolders(estudio, list).map((x) => x.path)).toEqual(["INBOX", "[Gmail]/Todos", "[Gmail]/Papelera", "Correo no deseado", "Boletines"]);
    expect(specialUseOf(f("Correo no deseado"))).toBe("\\Junk");
    expect(specialUseOf(f("Elementos eliminados"))).toBe("\\Trash");
    expect(specialUseOf(f("Boletines"))).toBeNull();
  });

  it("la carpeta de archivo elegida en la cuenta sustituye a la que marca el servidor", () => {
    const f = (path: string, specialUse?: string) => ({ path, specialUse, flags: new Set() }) as unknown as ListResponse;
    const estudio = { archiveFolder: "Archivo" };
    expect(specialUseOf(f("Archivo"), estudio)).toBe("\\Archive");
    expect(specialUseOf(f("Archive", "\\Archive"), estudio)).toBeNull();
    expect(specialUseOf(f("Archive", "\\Archive"))).toBe("\\Archive");
    expect(specialUseOf(f("Deleted Items", "\\Trash"), estudio)).toBe("\\Trash");
  });

  it("saca de la BODYSTRUCTURE el cuerpo, los adjuntos y las imágenes incrustadas", () => {
    const tree: MessageStructureObject = {
      type: "multipart/mixed",
      childNodes: [
        { type: "multipart/related", part: "1", childNodes: [
          { type: "multipart/alternative", part: "1.1", childNodes: [{ type: "text/plain", part: "1.1.1" }, { type: "text/html", part: "1.1.2" }] },
          { type: "image/png", part: "1.2", id: "<logo@x>", disposition: "inline", size: 900 },
        ] },
        { type: "application/pdf", part: "2", disposition: "attachment", dispositionParameters: { filename: "acta.pdf" }, size: 5000 },
        { type: "message/rfc822", part: "3", envelope: { subject: "Reenviado" } },
      ],
    };
    expect(walkStructure(tree)).toEqual({
      text: "1.1.1",
      html: "1.1.2",
      inline: [{ part: "1.2", filename: "logo@x", contentType: "image/png", size: 900, cid: "logo@x" }],
      attachments: [
        { part: "2", filename: "acta.pdf", contentType: "application/pdf", size: 5000 },
        { part: "3", filename: "Reenviado.eml", contentType: "message/rfc822", size: 0 },
      ],
    });
    expect(walkStructure({ type: "text/plain" })).toEqual({ text: "1", attachments: [], inline: [] });
  });

  it("el extracto quita las líneas citadas y junta los espacios", () => {
    expect(snippetOf("Hola Ana,\n\n> lo que dijiste\nVale,   de acuerdo")).toBe("Hola Ana, Vale, de acuerdo");
  });
});

describe("Store: avisos de cambios", () => {
  it("avisa al llegar, cambiar o irse correos, y no si no cambia nada", () => {
    const s = storeWith();
    let calls = 0;
    const off = s.subscribe(() => calls++);
    s.insert([a]);
    s.updateFlags("estudio", "INBOX", [{ uid: 1, seen: true, flagged: false, answered: false, draft: false, labels: [] }]);
    s.delete("estudio", "INBOX", [1]);
    expect(calls).toBe(3);
    s.insert([]);
    s.updateFlags("estudio", "INBOX", []);
    s.delete("estudio", "INBOX", []);
    s.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 2 });
    expect(calls).toBe(3);
    off();
    s.insert([b]);
    expect(calls).toBe(3);
  });
});


describe("Store: borradores sin marca IMAP \\Draft", () => {
  it("reconoce Borradores por nombre y marca como borrador lo de \\Drafts o con etiqueta \\Draft al reabrir", () => {
    const f = (path: string) => ({ path, flags: new Set<string>() }) as unknown as ListResponse;
    expect(specialUseOf(f("Borradores"))).toBe("\\Drafts");
    expect(specialUseOf(f("Drafts"))).toBe("\\Drafts");

    const s = storeWith(
      msg({ folder: "Borrador", uid: 50, subject: "Sin flag", draft: false, seen: true }),
      msg({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 51, subject: "Gmail draft", draft: false, labels: ["\\Draft"], seen: true }),
    );
    // Simular el backfill al abrir la base de datos.
    s.db.exec(`
      UPDATE messages SET draft = 1
       WHERE draft = 0
         AND (
           EXISTS (SELECT 1 FROM json_each(labels) WHERE value = '\\Draft')
           OR EXISTS (SELECT 1 FROM folders f WHERE f.account = messages.account AND f.path = messages.folder AND f.special_use = '\\Drafts')
         );
    `);
    expect(s.get({ account: "estudio", folder: "Borrador", uidValidity: "7", uid: 50 })?.draft).toBe(true);
    expect(s.get({ account: "gmail", folder: "[Gmail]/Todos", uidValidity: "9", uid: 51 })?.draft).toBe(true);
  });

  it("marca hasDraft en conversaciones con borrador de respuesta sin contarlas como respondidas", () => {
    const orig = msg({ uid: 40, subject: "Propuesta", messageId: "<prop@x>", date: day(1) });
    const replyDraft = msg({
      folder: "Borrador",
      uid: 41,
      subject: "RE: Propuesta",
      messageId: "<draft-prop@x>",
      inReplyTo: "<prop@x>",
      references: "<prop@x>",
      from: { name: "Alex", address: "alex@estudio.example" },
      draft: true,
      seen: true,
      date: day(2),
    });
    const gmailDraft = msg({
      account: "gmail",
      folder: "[Gmail]/Todos",
      uidValidity: "9",
      uid: 12,
      subject: "Re: Factura",
      gmThreadId: "77",
      labels: ["\\Draft"],
      draft: true,
      seen: true,
      date: day(7),
    });
    const plain = msg({ uid: 42, subject: "Sin borrador", messageId: "<plain@x>", date: day(3) });
    const s = storeWith(orig, replyDraft, plain, g1, gmailDraft);

    const inbox = s.list({ view: "inbox", me });
    expect(inbox.map((c) => [c.subject, c.hasDraft, c.replied])).toEqual([
      ["Factura", true, false],
      ["Sin borrador", false, false],
      ["Propuesta", true, false],
    ]);

    // Al borrar el borrador, desaparece la etiqueta hasDraft.
    s.delete("estudio", "Borrador", [41]);
    expect(s.list({ view: "inbox", me }).find((c) => c.subject === "Propuesta")?.hasDraft).toBe(false);
  });

  it("resolveFolder encuentra Borradores y Enviados por nombre cuando el servidor no anuncia SPECIAL-USE", async () => {
    const fakeClient = {
      list: async () => [
        { path: "INBOX", flags: new Set() },
        { path: "Borradores", flags: new Set() },
        { path: "Elementos enviados", flags: new Set() },
      ],
    } as unknown as ImapFlow;
    expect(await resolveFolder(fakeClient, "drafts")).toBe("Borradores");
    expect(await resolveFolder(fakeClient, "sent")).toBe("Elementos enviados");
  });
});
