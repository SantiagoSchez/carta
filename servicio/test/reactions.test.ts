import Database from "better-sqlite3";
import type { ImapFlow } from "imapflow";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Account } from "../src/config.js";
import { foldReactions, gmailReaction, outlookReaction } from "../src/reactions.js";
import { Store, type StoredMessage } from "../src/store.js";
import { downloadMessages, htmlToText } from "../src/sync.js";

const outlookHtml = (type: string, before = "", src = type) =>
  `<html><body>${before}<div><img alt="${type}" src="https://outlook-1.cdn.office.net/assets/reaction/${src}.png"> Marta Gil reacted to your message:</div><hr><div>From: Alex<br>Texto: original</div></body></html>`;

const ana = { name: "Ana", address: "ana@x.example" };
const alex = { name: "Alex", address: "alex@estudio.example" };
let uid = 0;
function msg(over: Partial<StoredMessage>): StoredMessage {
  uid++;
  return {
    account: "estudio", folder: "INBOX", uidValidity: "7", uid, messageId: `<${uid}@x>`, inReplyTo: null, references: null,
    date: Date.parse("2026-12-01T10:00:00Z") + uid * 60_000, from: ana, to: [alex], cc: [], subject: "Plan", seen: false, flagged: false,
    answered: false, draft: false, labels: [], size: 100, snippet: "", bodyText: "", bodyHtml: null, attachments: [], inline: [], ...over,
  };
}
const original = () => msg({ messageId: "<orig@x>", from: alex, to: [ana] });
const react = (emoji: string | null, via: "gmail" | "outlook", over: Partial<StoredMessage> = {}) => msg({ inReplyTo: "<orig@x>", references: "<orig@x>", reaction: { emoji, via }, ...over });
const chips = (thread: StoredMessage[]) => [...foldReactions(thread).reactions.values()].flat().map((r) => r.reaction!.emoji);

describe("reconocer reacciones", () => {
  it("lee las de Gmail y descarta las mal formadas", () => {
    expect(gmailReaction('{"emoji":"❤️","version":1}')).toEqual({ emoji: "❤️", via: "gmail" });
    for (const bad of ['{"emoji":"👍"}', '{"emoji":"👍","version":"1"}', '{"emoji":"A","version":1}', '{"emoji":"👍👍","version":1}', "null", "{"]) expect(gmailReaction(bad)).toBeNull();
  });

  it("lee las de Outlook, también al quitarlas, pero no una citada ni otra imagen", () => {
    expect(outlookReaction(outlookHtml("like"), htmlToText)).toEqual({ emoji: "👍", via: "outlook" });
    expect(outlookReaction(outlookHtml("0"), htmlToText)).toEqual({ emoji: null, via: "outlook" });
    expect(outlookReaction(outlookHtml("like", "<p>Gracias a ti</p>"), htmlToText)).toBeNull();
    expect(outlookReaction(outlookHtml("like").replace("outlook-1.cdn.office.net", "cdn.x.example"), htmlToText)).toBeNull();
    expect(outlookReaction(outlookHtml("like").replace("message:", "message. Y además"), htmlToText)).toBeNull();
  });

  it("al bajar el correo guarda la reacción y la cuenta en el resumen", async () => {
    const source = Buffer.from(
      ["From: ana@x.example", "In-Reply-To: <orig@x>", "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="b"', "", "--b", "Content-Type: text/plain; charset=utf-8", "", "Ana reacted", "--b",
        "Content-Type: text/vnd.google.email-reaction+json; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from('{"emoji":"🎉","version":1}').toString("base64"), "--b", "Content-Type: text/html; charset=utf-8", "", "<p>Ana reacted</p>", "--b--", ""].join("\r\n"),
    );
    const client = {
      fetchAll: async () => [{ uid: 1, size: source.length, flags: new Set(), envelope: { messageId: "<r@x>", inReplyTo: "<orig@x>", from: [ana], to: [alex] } }],
      fetch: async function* () { yield { uid: 1, source }; },
    } as unknown as ImapFlow;
    const account = Account.parse({ id: "estudio", address: alex.address, fromName: "Alex", imap: { host: "x.example" }, auth: { type: "password" } });
    const [m] = await downloadMessages(client, account, "INBOX", "7", [1]);
    expect(m!.reaction).toEqual({ emoji: "🎉", via: "gmail" });
    expect(m!.snippet).toBe("Ha reaccionado con 🎉");
  });
});

describe("reacciones en el hilo", () => {
  it("van bajo su correo: Gmail suma, Outlook sustituye y quita", () => {
    const o = original();
    expect(chips([o, react("👍", "gmail"), react("🎉", "gmail"), react("👍", "gmail")])).toEqual(["🎉", "👍"]);
    expect(chips([o, react("👍", "outlook"), react("❤️", "outlook")])).toEqual(["❤️"]);
    const removed = foldReactions([o, react("👍", "outlook"), react(null, "outlook")]);
    expect(removed.messages).toEqual([o]);
    expect([...removed.reactions.values()].flat()).toEqual([]);
  });

  it("se quedan como correos si falta el original o no es de quien participa en él", () => {
    const lost = react("👍", "gmail");
    expect(foldReactions([lost]).messages).toEqual([lost]);
    const stranger = react("👍", "gmail", { from: { name: "", address: "otro@malo.example" } });
    expect(foldReactions([original(), stranger]).messages).toHaveLength(2);
  });

  it("en la lista no cuentan como correos, pero la fila sigue siendo la última novedad", () => {
    const s = new Store(":memory:");
    s.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 1 });
    s.insert([original(), react("👍", "gmail", { snippet: "Ha reaccionado con 👍" })]);
    const [c] = s.list({ view: "inbox" });
    expect([c!.count, c!.messages?.length, c!.snippet, c!.unread]).toEqual([1, 1, "Ha reaccionado con 👍", true]);
  });

  it("actualiza una copia de la versión anterior sin tirarla y reconoce las de Outlook ya bajadas", () => {
    const path = join(mkdtempSync(join(tmpdir(), "reacciones-")), "mail.db");
    const old = new Store(path);
    old.setFolder({ account: "estudio", path: "INBOX", specialUse: "\\Inbox", uidValidity: "7", lastSync: 1 });
    old.insert([original(), msg({ inReplyTo: "<orig@x>", references: "<orig@x>", bodyHtml: outlookHtml("heart") })]);
    old.close();
    const db = new Database(path);
    db.exec("ALTER TABLE messages DROP COLUMN reaction");
    db.pragma("user_version = 3");
    db.close();
    const s = new Store(path);
    const [c] = s.list({ view: "inbox" });
    expect([c!.count, c!.snippet]).toEqual([1, "Ha reaccionado con ❤️"]);
    s.close();
  });
});
