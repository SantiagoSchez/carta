import { join } from "node:path";
import { simpleParser, type ParsedMail } from "mailparser";
import { describe, expect, it } from "vitest";
import { composeDraft, replyRecipients, replySubject, textToHtml } from "../src/compose.js";
import { Account } from "../src/config.js";
import { buildCriteria, decodeId, encodeId } from "../src/messages.js";
import { embedImages, loadSignature } from "../src/signatures.js";

const FIXTURES = join(import.meta.dirname, "fixtures");

const uni = Account.parse({
  id: "uni",
  name: "Universidad",
  address: "alex.romero@universidad.example",
  fromName: "Alex Romero",
  imap: { host: "outlook.office365.com" },
  auth: { type: "microsoft-oauth" },
});
const gmail = Account.parse({ ...uni, id: "gmail", address: "s@gmail.com", gmail: true, auth: { type: "password" } });

async function original(): Promise<ParsedMail> {
  return simpleParser(
    [
      "From: Ana Pérez <ana@universidad.example>",
      "To: Alex Romero <alex.romero@universidad.example>, Luis <luis@universidad.example>",
      "Cc: Marta <marta@universidad.example>",
      "Subject: Reunión del equipo",
      "Date: Mon, 14 Dec 2026 10:00:00 +0100",
      "Message-ID: <msg-2@universidad.example>",
      "References: <msg-1@universidad.example>",
      "In-Reply-To: <msg-1@universidad.example>",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><head><style>p{}</style></head><body><p>¿Te viene bien el <b>jueves</b>?</p></body></html>",
    ].join("\r\n"),
  );
}

describe("textToHtml", () => {
  it("escapa el HTML y pone una línea por <div> con la fuente, y <br> en las líneas en blanco", () => {
    const font = { family: "Aptos, sans-serif", size: "12pt" };
    const style = "font-family: Aptos, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);";
    expect(textToHtml("Hola <Ana>,\n\nSí & sí.\nUn saludo", font)).toBe(
      [`<div style="${style}">Hola &lt;Ana&gt;,</div>`, `<div style="${style}"><br></div>`, `<div style="${style}">Sí &amp; sí.</div>`, `<div style="${style}">Un saludo</div>`].join("\n"),
    );
  });

  it("las cuentas usan Aptos 12 pt si no dicen otra cosa", () => {
    expect(uni.font).toEqual({ family: expect.stringMatching(/^Aptos, /), size: "12pt" });
  });
});

describe("replySubject", () => {
  it("añade RE: una sola vez", () => {
    expect(replySubject("Reunión")).toBe("RE: Reunión");
    expect(replySubject("Re: Reunión")).toBe("Re: Reunión");
    expect(replySubject("RV: Reunión")).toBe("RE: RV: Reunión");
  });
});

describe("replyRecipients", () => {
  it("responde al remitente y, con replyAll, a los demás sin incluirse uno mismo", async () => {
    const o = await original();
    expect(replyRecipients(o, uni.address, false)).toEqual({ to: ['"Ana Pérez" <ana@universidad.example>'], cc: [] });
    expect(replyRecipients(o, "ALEX.ROMERO@universidad.example", true)).toEqual({
      to: ['"Ana Pérez" <ana@universidad.example>'],
      cc: ['"Luis" <luis@universidad.example>', '"Marta" <marta@universidad.example>'],
    });
  });

  it("al responder a un correo propio, escribe a sus destinatarios", async () => {
    const o = await simpleParser("From: alex.romero@universidad.example\r\nTo: ana@universidad.example\r\nSubject: x\r\n\r\nhola");
    expect(replyRecipients(o, uni.address, false).to).toEqual(["ana@universidad.example"]);
  });
});

describe("firmas", () => {
  it("incrusta como cid: las imágenes relativas, una vez por fichero", () => {
    const sig = loadSignature(FIXTURES, "uni", "new")!;
    expect(sig.images).toHaveLength(1);
    expect(sig.html.match(/cid:sig1\.uni@carta/g)).toHaveLength(2);
  });

  it("deja las URL tal cual y rechaza rutas fuera de la carpeta", () => {
    const dir = join(FIXTURES, "signatures", "uni");
    expect(embedImages('<img src="https://x/y.png">', dir, "uni").html).toBe('<img src="https://x/y.png">');
    expect(() => embedImages('<img src="../../compose.test.ts">', dir, "uni")).toThrow(/no está en su carpeta/);
  });

  it("incrusta como cid: las imágenes data: que trae el HTML pegado de Outlook", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4DwAAAQEABRjYTgAAAABJRU5ErkJggg==";
    const sig = embedImages(`<p>Firma</p><img width="80" src="data:image/png;base64,${png}">`, FIXTURES, "estudio");
    expect(sig.images).toEqual([expect.objectContaining({ filename: "imagen1.png", contentType: "image/png" })]);
    expect(sig.html).toBe('<p>Firma</p><img width="80" src="cid:sig1.estudio@carta">');
    const draft = await composeDraft(uni, { to: ["a@b.es"], subject: "x", body: "y" }, sig);
    const p = await simpleParser(draft.raw, { skipImageLinks: true });
    expect(p.attachments[0]?.content.toString("base64")).toBe(png);
    expect(p.attachments[0]?.related).toBe(true);
  });

  it("sin firma configurada devuelve null", () => {
    expect(loadSignature(FIXTURES, "gmail", "new")).toBeNull();
  });
});

describe("composeDraft", () => {
  it("compone una respuesta en su hilo, con cita, firma de respuesta e imagen incrustada", async () => {
    const sig = loadSignature(FIXTURES, "uni", "reply");
    const draft = await composeDraft(uni, { body: "Sí, el jueves me viene bien.\n\nUn saludo" }, sig, await original(), true);
    // skipImageLinks: sin él, mailparser cambia los cid: por data: al leer y no se ve lo que sale de verdad.
    const p = await simpleParser(draft.raw, { skipImageLinks: true });

    expect(p.subject).toBe("RE: Reunión del equipo");
    expect(p.inReplyTo).toBe("<msg-2@universidad.example>");
    expect(p.references).toEqual(["<msg-1@universidad.example>", "<msg-2@universidad.example>"]);
    expect(p.from?.text).toContain("alex.romero@universidad.example");
    expect(p.to && !Array.isArray(p.to) ? p.to.text : "").toContain("ana@universidad.example");
    expect(draft.cc).toContain("marta@universidad.example");

    const html = typeof p.html === "string" ? p.html : "";
    expect(html).toMatch(/<div style="font-family: Aptos[^"]*font-size: 12pt[^"]*">Sí, el jueves me viene bien.<\/div>/);
    expect(html).toContain("Facultad de Ejemplo");
    expect(html).toContain("<b>Asunto:</b> Reunión del equipo");
    expect(html).toContain("¿Te viene bien el <b>jueves</b>?");
    expect(html).not.toContain("<style>"); // la cabecera del original no se cuela en la cita
    // La firma va antes de la cita.
    expect(html.indexOf("Facultad de Ejemplo")).toBeLessThan(html.indexOf("<b>Asunto:</b>"));

    const logo = p.attachments.find((a) => a.filename === "logo.png");
    expect(logo?.related).toBe(true);
    expect(html).toContain(`cid:${logo?.cid}`);

    expect(p.text).toContain("> ¿Te viene bien el jueves?");
  });

  it("lleva los adjuntos que se le pasan, además de las imágenes de la firma", async () => {
    const draft = await composeDraft(
      uni,
      { to: ["a@b.es"], subject: "x", body: "y", attachments: [{ filename: "notas.txt", content: Buffer.from("hola") }] },
      loadSignature(FIXTURES, "uni", "new"),
    );
    const p = await simpleParser(draft.raw, { skipImageLinks: true });
    const notas = p.attachments.find((a) => a.filename === "notas.txt");
    expect(notas?.content.toString()).toBe("hola");
    expect(notas?.contentDisposition).toBe("attachment");
    expect(p.attachments.some((a) => a.filename === "logo.png" && a.related)).toBe(true);
  });

  it("compone un correo nuevo y conserva el CCO en el borrador", async () => {
    const draft = await composeDraft(uni, { to: ["ana@universidad.example"], bcc: ["oculto@universidad.example"], subject: "Hola", body: "Texto" }, null);
    const p = await simpleParser(draft.raw);
    expect(p.subject).toBe("Hola");
    expect(p.inReplyTo).toBeUndefined();
    expect(p.bcc && !Array.isArray(p.bcc) ? p.bcc.text : "").toBe("oculto@universidad.example");
  });
});

describe("identificadores y búsqueda", () => {
  it("codifica y decodifica la referencia, también con carpetas raras", () => {
    const ref = { account: "gmail", folder: "[Gmail]/Todos: «x»", uidValidity: "123", uid: 42 };
    expect(decodeId(encodeId(ref))).toEqual(ref);
    expect(() => decodeId("no-vale")).toThrow(/no es un identificador/);
  });

  it("usa la sintaxis de Gmail en Gmail y TEXT en los demás", () => {
    expect(buildCriteria(gmail, { query: "has:attachment" })).toEqual({ gmraw: "has:attachment" });
    expect(buildCriteria(uni, { query: "equipo", unread: true })).toEqual({ text: "equipo", seen: false });
    expect(buildCriteria(uni, {})).toEqual({ all: true });
  });
});
