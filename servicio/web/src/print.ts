// Imprimir correos con el diálogo del navegador (impresora, PDF…). No se imprime la página: los cuerpos van en
// iframes, que el navegador no reparte entre páginas y cortaría. Se monta aparte un documento solo para imprimir,
// en un iframe oculto con la misma jaula que los correos (sandbox sin scripts y CSP propia), con la cabecera de cada
// correo y su cuerpo en una shadow root, para que los estilos de un correo no pisen los de otro del mismo hilo.

import { partUrl, type Address, type FullMessage } from "./api";
import { longDate } from "./format";
import { prepareHtml } from "./MailFrame";

const REMOTE = /^\s*(https?:)?\/\//i;
const REMOTE_URL = /url\(\s*['"]?\s*(https?:)?\/\/[^)]*\)/gi;

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function people(list: Address[]): string {
  return esc(list.map((a) => (a.name ? `${a.name} <${a.address.toLowerCase()}>` : a.address.toLowerCase())).join(", "));
}

/** Quita lo remoto de un correo cuyas imágenes no se han pedido ver: en el documento de impresión, otro del hilo puede tenerlas permitidas. */
function stripRemote(doc: Document): void {
  doc.querySelectorAll("link").forEach((l) => l.remove());
  doc.querySelectorAll<HTMLElement>("[src], [background], [srcset], [style]").forEach((el) => {
    // Las imágenes incrustadas (cid:) ya apuntan a este servidor: esas se quedan.
    for (const attr of ["src", "background"]) {
      const v = el.getAttribute(attr) ?? "";
      if (REMOTE.test(v) && !v.startsWith(`${location.origin}/`)) el.removeAttribute(attr);
    }
    if (/https?:/i.test(el.getAttribute("srcset") ?? "")) el.removeAttribute("srcset");
    const style = el.getAttribute("style");
    const clean = style?.replace(REMOTE_URL, "none");
    if (style && clean !== style) el.setAttribute("style", clean!);
  });
  doc.querySelectorAll("style").forEach((s) => {
    s.textContent = (s.textContent ?? "").replace(REMOTE_URL, "none").replace(/@import[^;]*;/gi, "");
  });
}

// El cuerpo, como en la lectura, pero sin las reglas que solo sirven para medir el iframe.
const BODY_CSS = `:host{display:block;color:#1b1b1b;font:11pt/1.45 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;overflow-wrap:break-word}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{margin-left:.5em;padding-left:.75em;border-left:2px solid #ccc}a{color:inherit}`;

const PAGE_CSS = `@page{margin:16mm 14mm}html{color-scheme:light}body{margin:0;color:#1b1b1b;font:11pt/1.45 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}h1{font-size:16pt;margin:0 0 10pt}article{break-inside:auto}article+article{margin-top:14pt;padding-top:12pt;border-top:1px solid #999}.head{margin:0 0 10pt;font-size:10pt}.head div{margin:1pt 0}.head b{display:inline-block;min-width:4.5em}.plain{white-space:pre-wrap;overflow-wrap:anywhere}`;

/** Abre el diálogo de impresión con estos correos, en orden; el asunto va una vez, arriba. */
export async function printMessages(subject: string, messages: FullMessage[]): Promise<void> {
  const anyRemote = messages.some((m) => m.html && m.remoteImages);
  const extra = anyRemote ? " https: http:" : "";
  const csp = [`default-src 'none'`, `img-src ${location.origin} data: blob:${extra}`, `style-src 'unsafe-inline'${extra}`, `font-src data:${extra}`].join("; ");

  // Si el navegador no avisó del final de una impresión anterior, su iframe sigue ahí: fuera.
  document.querySelectorAll("iframe[data-print]").forEach((f) => f.remove());
  const frame = document.createElement("iframe");
  frame.dataset.print = "";
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.srcdoc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${esc(subject || "(sin asunto)")}</title><style>${PAGE_CSS}</style></head><body></body></html>`;
  const loaded = new Promise<void>((resolve) => frame.addEventListener("load", () => resolve(), { once: true }));
  document.body.append(frame);
  await loaded;

  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) {
    frame.remove();
    throw new Error("El navegador no deja preparar la impresión.");
  }

  const h1 = doc.createElement("h1");
  h1.textContent = subject || "(sin asunto)";
  doc.body.append(h1);

  for (const m of messages) {
    const article = doc.createElement("article");
    const lines = [
      `<div><b>De:</b> ${m.from ? people([m.from]) : "(sin remitente)"}</div>`,
      m.to.length ? `<div><b>Para:</b> ${people(m.to)}</div>` : "",
      m.cc.length ? `<div><b>CC:</b> ${people(m.cc)}</div>` : "",
      `<div><b>Fecha:</b> ${esc(longDate(m.date))}</div>`,
      m.attachments.length ? `<div><b>Adjuntos:</b> ${esc(m.attachments.map((a) => a.filename || "(sin nombre)").join(", "))}</div>` : "",
    ];
    article.innerHTML = `<div class="head">${lines.join("")}</div>`;
    const body = doc.createElement("div");
    article.append(body);
    if (m.html) {
      const prepared = prepareHtml(m.html, { showRemote: m.remoteImages, inline: m.inline, partUrl: (part) => partUrl(m.id, part) });
      const parsed = new DOMParser().parseFromString(prepared.html, "text/html");
      if (!m.remoteImages) stripRemote(parsed);
      const styles = [...parsed.querySelectorAll("style")].slice(1).map((s) => s.outerHTML).join("");
      body.attachShadow({ mode: "open" }).innerHTML = `<style>${BODY_CSS}</style>${styles}${parsed.getElementById("__correo")?.innerHTML ?? parsed.body.innerHTML}`;
    } else {
      body.className = "plain";
      body.textContent = m.text;
    }
    doc.body.append(article);
  }

  // Que estén las imágenes antes de abrir el diálogo, sin esperar más de unos segundos por una que no llega.
  const images = [...doc.querySelectorAll("article > div")].flatMap((d) => [...(d.shadowRoot?.querySelectorAll("img") ?? [])]);
  await Promise.race([
    Promise.all(images.map((img) => (img.complete ? null : new Promise((r) => (img.addEventListener("load", r), img.addEventListener("error", r)))))),
    new Promise((r) => setTimeout(r, 4000)),
  ]);

  const cleanup = () => frame.remove();
  win.addEventListener("afterprint", () => setTimeout(cleanup, 100), { once: true });
  setTimeout(cleanup, 10 * 60_000);
  win.focus();
  win.print();
}
