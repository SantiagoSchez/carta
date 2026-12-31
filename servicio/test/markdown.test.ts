import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";
import { composeDraft, textToHtml } from "../src/compose.js";
import { Account } from "../src/config.js";
import { fontStyle, markdownToHtml, markdownToText } from "../src/markdown.js";

const font = { family: "Aptos, sans-serif", size: "12pt" };
const style = fontStyle(font);
/** El HTML sin la fuente, para que se lea lo que se comprueba. */
const html = (s: string) => markdownToHtml(s, font).replaceAll(` style="${style}"`, "").replaceAll("\n", "");
const text = (s: string) => markdownToText(s, font);

describe("markdownToHtml", () => {
  it("deja un texto sin formato igual que textToHtml", () => {
    const plain = "Hola <Ana> & \"Luis\",\n\nSí & no.\r\n\n\nEl fichero notas_de_abril.md, 5 * 3 * 2 &amp; [x]\n---\nUn saludo\n    Alex";
    expect(markdownToHtml(plain, font)).toBe(textToHtml(plain, font).replace(">    Alex", ">Alex"));
    expect(text(plain)).toBe(plain.replace("\r", "").replace("    Alex", "Alex"));
  });

  it("pone negritas, cursivas, tachados, enlaces y código", () => {
    expect(html("**a** *b* ~~c~~ [d](https://d.example) https://e.example")).toBe(
      '<div><b>a</b> <i>b</i> <s>c</s> <a href="https://d.example">d</a> <a href="https://e.example">https://e.example</a></div>',
    );
    expect(html("`x < y`")).toMatch(/^<div><code style="[^"]*monospace;">x &lt; y<\/code><\/div>$/);
    expect(html("\\*tal cual\\*")).toBe("<div>*tal cual*</div>");
  });

  it("parte los párrafos por línea, sin romper una negrita que ocupa dos", () => {
    expect(html("a\n**b\nc**")).toBe("<div>a</div><div><b>b<br>c</b></div>");
  });

  it("anida listas y solo separa los bloques donde hay una línea en blanco", () => {
    const list = (tag: string, inner: string) => `<${tag} style="margin-top: 0; margin-bottom: 0;">${inner}</${tag}>`;
    expect(html("Hola:\n- a\n- b\n  1. c\n\nFin")).toBe(
      `<div>Hola:</div>${list("ul", `<li>a</li><li>b${list("ol", "<li>c</li>")}</li>`)}<div><br></div><div>Fin</div>`,
    );
    expect(html("3. c\n4. d")).toContain('<ol start="3"');
  });

  it("pone títulos en proporción a la fuente, citas y tablas", () => {
    expect(html("# T")).toMatch(/^<h1 style="margin: 0;[^"]*font-size: 18pt;[^"]*bold;">T<\/h1>$/);
    expect(html("> a\n>\n> b")).toMatch(/^<blockquote style="[^"]*"><div>a<\/div><div><br><\/div><div>b<\/div><\/blockquote>$/);
    expect(html("| A | B |\n|---|--:|\n| 1 | **2** |")).toMatch(/<td style="[^"]*text-align:right;"><b>2<\/b><\/td>/);
  });

  it("pone color al texto y al fondo, y no admite otro CSS", () => {
    expect(html("Es [muy **urgente**]{color=red} y [esto]{color=#C00000 background=yellow}")).toBe(
      '<div>Es <span style="color: red;">muy <b>urgente</b></span> y <span style="color: #c00000; background-color: yellow;">esto</span></div>',
    );
    expect(html("**[a]{background=yellow}** [[b](https://b.example)]{color=red}")).toBe(
      '<div><b><span style="background-color: yellow;">a</span></b> <span style="color: red;"><a href="https://b.example">b</a></span></div>',
    );
    expect(html("[a]{color=red;position:fixed} [b]{color=url(x)}")).not.toContain("<span");
    expect(text("Es [urgente]{color=red}")).toBe("Es urgente");
  });

  it("no deja pasar HTML, direcciones javascript:, imágenes ni rayas", () => {
    const out = html('<script>x</script> [m](javascript:alert) ![i](https://p.example/x.png)\n\n***\n\n<img src="x">');
    expect(out).not.toMatch(/<(script|img|hr)|href="javascript/);
    expect(out).toContain("&lt;script&gt;");
  });
});

describe("markdownToText", () => {
  it("quita las marcas y conserva la forma", () => {
    expect(text("# Plan\n\nHola **Ana**, mira [esto](https://a.example):\n- uno\n- dos\n\nUn saludo")).toBe(
      "Plan\n\nHola Ana, mira esto (https://a.example):\n- uno\n- dos\n\nUn saludo",
    );
  });
});

it("el borrador lleva el formato en el HTML y el texto limpio en la otra parte", async () => {
  const account = Account.parse({
    id: "uni", name: "Universidad", address: "alex@universidad.example", fromName: "Alex",
    imap: { host: "imap.universidad.example" }, auth: { type: "password" },
  });
  const p = await simpleParser((await composeDraft(account, { to: ["ana@x.example"], subject: "x", body: "**Hola**" }, null)).raw);
  expect(p.html).toContain("<b>Hola</b>");
  expect(p.text?.trim()).toBe("Hola");
});
