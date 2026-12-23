import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { signatureImageUrls } from "../src/signatures.js";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function signature(account: string, kind: string, html: string) {
  mkdirSync(join(dir, "signatures", account), { recursive: true });
  writeFileSync(join(dir, "signatures", account, `${kind}.html`), html);
}

describe("Firmas: imágenes enlazadas por URL", () => {
  it("junta las de todas las cuentas y sus dos firmas, sin repetir y sin las incrustadas ni las relativas", () => {
    dir = mkdtempSync(join(tmpdir(), "mail-sig-"));
    signature("uni", "new", `<p>Hola</p><img src="https://www.example.org/logo.png"><img src='http://cdn.example.org/a.jpg?v=1&amp;x=2'><img src="data:image/png;base64,AAAA"><img src="logo.png">`);
    signature("uni", "reply", `<img alt="x" src="https://www.example.org/logo.png">`);
    signature("estudio", "new", `<img src="https://cdn.example.com/firmas/yo.png">`);
    expect(signatureImageUrls(dir, ["uni", "estudio", "sin-firma"])).toEqual(["https://www.example.org/logo.png", "http://cdn.example.org/a.jpg?v=1&x=2", "https://cdn.example.com/firmas/yo.png"]);
  });

  it("deja fuera una URL que rompería la CSP del editor", () => {
    dir = mkdtempSync(join(tmpdir(), "mail-sig-"));
    signature("uni", "new", `<img src="https://a.example.org/x.png; script-src *"><img src="https://b.example.org/con espacio.png">`);
    expect(signatureImageUrls(dir, ["uni"])).toEqual([]);
  });
});
