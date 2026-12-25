import { describe, expect, it } from "vitest";
import { cutElements, cutTags, innerBody, toText } from "../src/html.js";
import { cleanHtml } from "../src/outgoing.js";
import { emlFilename } from "../src/pwa.js";
import { outlookReaction } from "../src/reactions.js";

describe("recortes del HTML", () => {
  it("quita los elementos con su contenido y los devuelve", () => {
    expect(cutElements('a<style type="x">b{}</STYLE >c<p>d</p><style>e</style>', "style")).toEqual({ rest: "ac<p>d</p>", cut: ['<style type="x">b{}</STYLE >', "<style>e</style>"] });
    expect(cutElements("a<script>1<form>2</script>b</form>c", "script|form").rest).toBe("ab</form>c");
    expect(cutElements("a<script>b", "script").rest).toBe("a<script>b");
    expect(cutElements("<header>a</header>", "head").rest).toBe("<header>a</header>");
  });

  it("saca lo de dentro del cuerpo", () => {
    expect(innerBody('<html><head></head><BODY class="x"><p>a</p></body></html>')).toBe("<p>a</p>");
    for (const html of ["<p>a</p>", "<body>a", "a</body>", "</body><body>"]) expect(innerBody(html)).toBe(html);
  });

  it("limpia lo que no puede ir en un correo", () => {
    expect(cutTags("a<base href=x>b<meta y>c<link", "base|meta|link")).toBe("abc<link");
    expect(cleanHtml('<p  onclick="x()" class="a">a</p><scr<script></script>ipt>b<iframe src="x">c</iframe><a href="javascript:x">d</a>')).toBe('<p class="a">a</p>b<a href="#">d</a>');
  });

  it("pasa a texto lo que tiene miles de niveles, sin fallar ni tardar", () => {
    const opts = { wordwrap: false } as const;
    expect(toText("<div>a<br>b</div>".repeat(300) + "<p>c</p>", opts)).toContain("a\nb");
    expect(toText("<p>a".repeat(1000), opts)).toContain("a\n\na");
    expect(toText(`<style>x{}</style>${"<div>".repeat(8000)}hola&nbsp;&amp;lt; <b>tú</b>`, opts)).toBe("hola &lt; tú");
    const start = performance.now();
    for (const tag of ["<div>", "<ul><li>", "<table><tr><td>", "<blockquote>"]) expect(toText(`${tag.repeat(200_000)}fin`, opts)).toBe("fin");
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("un correo hostil de 2 MB no bloquea el servidor", () => {
    const fill = (s: string) => s.repeat(Math.ceil((2 * 1024 * 1024) / s.length));
    const nasty = ["<style>", "<style ", "<script ", "<body ", "</body", "<head ", "<img ", "<img src=https://a.", "/assets/reaction/", "<img src=https://a.office.net/assets/reaction/", " ", " on", ' onx="', "<", "<form></", "</form "].map(fill);
    for (const html of nasty) {
      const start = performance.now();
      cutElements(html, "style|script|head");
      innerBody(html);
      cleanHtml(html);
      outlookReaction(html, () => "");
      expect(performance.now() - start, html.slice(0, 40)).toBeLessThan(1500);
    }
    const start = performance.now();
    emlFilename(`${fill(".")}a`);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
