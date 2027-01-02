// El HTML de un correo, en un iframe aislado: sin scripts (sandbox sin allow-scripts), sin formularios, con los
// enlaces abriéndose fuera y con lo remoto (imágenes, estilos, fuentes) bloqueado por una CSP propia hasta que se
// pide verlo, para que el remitente no sepa si se ha abierto. allow-same-origin solo sirve para medir la altura
// del contenido desde fuera: sin scripts, el correo no puede usarlo.

import { useEffect, useMemo, useRef } from "react";
import type { PartRef } from "./api";
import { darken, type Rgb } from "./darkMail";
import { forwardKeys } from "./shortcuts";

export interface Prepared {
  html: string;
  remote: number;
}

const REMOTE = /^\s*(https?:)?\/\//i;

/** Desde cuántos caracteres seguidos una palabra (una URL, un identificador) puede partirse para no ensanchar su tabla. */
const LONG_WORD = /\S{30,}/g;

/**
 * Deja partir las palabras muy largas por cualquier sitio, y solo esas. Con overflow-wrap:anywhere en todo el correo,
 * el ancho mínimo de cada celda es el de una letra, y las tablas estrechan los importes hasta dejarlos en vertical.
 */
function breakLongWords(root: HTMLElement): void {
  const doc = root.ownerDocument;
  const walk = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walk.nextNode()) {
    const t = walk.currentNode as Text;
    if (t.data.search(LONG_WORD) >= 0 && !t.parentElement?.closest("style, title, textarea, select, svg, math")) texts.push(t);
  }
  for (const t of texts) {
    const parts = doc.createDocumentFragment();
    let end = 0;
    for (const m of t.data.matchAll(LONG_WORD)) {
      const span = doc.createElement("span");
      span.style.overflowWrap = "anywhere";
      span.textContent = m[0];
      parts.append(t.data.slice(end, m.index), span);
      end = m.index + m[0].length;
    }
    parts.append(t.data.slice(end));
    t.replaceWith(parts);
  }
}

export function prepareHtml(source: string, opts: { showRemote: boolean; inline?: PartRef[]; partUrl?: (part: string) => string }): Prepared {
  const doc = new DOMParser().parseFromString(source, "text/html");
  doc.querySelectorAll("script, noscript, meta, base, link[rel~=preload], link[rel~=prefetch], iframe, frame, frameset, object, embed, applet").forEach((e) => e.remove());

  const byCid = new Map((opts.inline ?? []).filter((p) => p.cid).map((p) => [p.cid!.toLowerCase(), p]));
  let remote = 0;
  doc.querySelectorAll<HTMLElement>("[src], [background], [srcset], [style], link[href]").forEach((el) => {
    for (const attr of ["src", "background"]) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      if (/^cid:/i.test(v)) {
        const part = byCid.get(decodeURIComponent(v.slice(4)).toLowerCase());
        if (part && opts.partUrl) el.setAttribute(attr, location.origin + opts.partUrl(part.part));
      } else if (REMOTE.test(v)) remote++;
    }
    if (el.hasAttribute("srcset") && /https?:/i.test(el.getAttribute("srcset")!)) remote++;
    if (/url\(\s*['"]?\s*(https?:)?\/\//i.test(el.getAttribute("style") ?? "")) remote++;
    if (el.tagName === "LINK") remote++;
  });
  doc.querySelectorAll("style").forEach((s) => {
    if (/url\(\s*['"]?\s*(https?:)?\/\/|@import/i.test(s.textContent ?? "")) remote++;
  });
  doc.querySelectorAll("a[href]").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });

  const extra = opts.showRemote ? " https: http:" : "";
  const csp = [`default-src 'none'`, `img-src ${location.origin} data: blob:${extra}`, `style-src 'unsafe-inline'${extra}`, `font-src data:${extra}`, `media-src 'none'`].join("; ");
  const head = doc.head;
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = csp;
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const base = doc.createElement("base");
  base.target = "_blank";
  const style = doc.createElement("style");
  // La altura la pone la página (el iframe crece con el contenido): sin scroll vertical propio, aunque el correo
  // fije html o body al 100 %. Lo ancho que no quepa sí se desplaza en horizontal.
  style.textContent = `html{color-scheme:light;height:auto!important;min-height:0!important;overflow-y:hidden!important;overflow-x:auto;scrollbar-width:thin;scrollbar-color:#c3c7cd transparent}body{margin:0!important;padding:16px 20px;height:auto!important;min-height:0!important;overflow:visible!important;color:#1b1b1b;font:15px/1.5 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;overflow-wrap:break-word}#__correo{display:flow-root}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{margin-left:.5em;padding-left:.75em;border-left:2px solid #ccc}`;
  head.prepend(meta, charset, base, style);
  const wrap = doc.createElement("div");
  wrap.id = "__correo";
  while (doc.body.firstChild) wrap.appendChild(doc.body.firstChild);
  doc.body.appendChild(wrap);
  breakLongWords(wrap);
  // El margen con los bordes, en la propia etiqueta: muchos correos lo ponen a cero, a menudo con !important.
  doc.body.style.setProperty("padding", "16px clamp(16px, 4vw, 20px)", "important");
  doc.body.style.setProperty("box-sizing", "border-box", "important");
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, remote };
}

/** El color del panel sobre el que va el correo (--panel, en hexadecimal), si el tema es oscuro. */
function darkPanel(): Rgb | null {
  if (document.documentElement.dataset.theme !== "dark") return null;
  const hex = getComputedStyle(document.documentElement).getPropertyValue("--panel").trim();
  const n = /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0x202124;
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export function MailFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);

  // La altura se ajusta en cuanto el documento existe, sin esperar a «load», que no llega hasta que han bajado
  // todas las imágenes; luego la sigue un ResizeObserver mientras cargan imágenes y fuentes.
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | undefined;
    let watched: Document | undefined;
    let raf = 0;
    // Lo que no quepa a lo ancho (una firma con una tabla de 722 px, un boletín de 600 px) se encoge hasta caber,
    // bloque a bloque, con zoom, que sí cambia la maqueta: el resto del texto se queda a su tamaño. Cada bloque guarda
    // su anchura natural para que volver a ajustar dé siempre lo mismo y el ResizeObserver no entre en bucle.
    const shrinkWide = (doc: Document, wrap: HTMLElement) => {
      const limit = wrap.getBoundingClientRect().right + 1;
      const zoomTo = (el: HTMLElement, natural: number) => {
        const z = Math.max(Math.min(1, (limit - 1 - el.getBoundingClientRect().left) / natural), 0.3);
        if (Math.abs((parseFloat(el.style.zoom) || 1) - z) > 0.005) el.style.zoom = String(z);
      };
      wrap.querySelectorAll<HTMLElement>("[data-fit]").forEach((el) => zoomTo(el, parseFloat(el.dataset.fit!)));
      const walk = doc.createTreeWalker(wrap, NodeFilter.SHOW_ELEMENT, {
        acceptNode: (n) => ((n as HTMLElement).dataset.fit ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      for (let n = walk.nextNode() as HTMLElement | null; n; ) {
        const r = n.getBoundingClientRect();
        if (r.right > limit && r.width > 0) {
          n.dataset.fit = String(r.width);
          zoomTo(n, r.width);
          // Su interior ya cabe: se salta.
          let next: Node | null = null;
          for (let up: Node | null = n; up && up !== wrap && !next; up = up.parentNode) {
            walk.currentNode = up;
            next = walk.nextSibling();
          }
          n = next as HTMLElement | null;
        } else n = walk.nextNode() as HTMLElement | null;
      }
    };
    const fit = () => {
      const doc = frame.contentDocument;
      const wrap = doc?.getElementById("__correo");
      if (!doc || !wrap) return;
      shrinkWide(doc, wrap);
      const body = getComputedStyle(doc.body);
      const scrollbar = doc.documentElement.scrollWidth > doc.documentElement.clientWidth ? 16 : 0;
      const height = wrap.getBoundingClientRect().bottom + doc.documentElement.scrollTop + parseFloat(body.paddingBottom) + scrollbar;
      frame.style.height = `${Math.max(Math.ceil(height), 60)}px`;
    };
    let undo: (() => void) | undefined;
    const paint = () => {
      undo?.();
      const panel = darkPanel();
      undo = panel && watched ? darken(watched, panel) : undefined;
    };
    const unpaint = () => {
      undo?.();
      undo = undefined;
    };
    const attach = () => {
      const doc = frame.contentDocument;
      const wrap = doc?.getElementById("__correo");
      if (!doc || !wrap || doc === watched) return false;
      watched = doc;
      forwardKeys(doc, frame);
      undo = undefined;
      paint();
      fit();
      observer?.disconnect();
      observer = new ResizeObserver(fit);
      observer.observe(wrap);
      void doc.fonts?.ready.then(fit);
      doc.querySelectorAll("img").forEach((img) => img.addEventListener("load", fit));
      return true;
    };
    const poll = () => {
      if (!attach()) raf = requestAnimationFrame(poll);
    };
    poll();
    const onLoad = () => {
      // Otra vez al terminar: las hojas de estilo remotas llegan después.
      if (!attach()) paint();
      fit();
    };
    const theme = new MutationObserver(paint);
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    // El papel es blanco.
    window.addEventListener("beforeprint", unpaint);
    window.addEventListener("afterprint", paint);
    frame.addEventListener("load", onLoad);
    return () => {
      cancelAnimationFrame(raf);
      frame.removeEventListener("load", onLoad);
      theme.disconnect();
      window.removeEventListener("beforeprint", unpaint);
      window.removeEventListener("afterprint", paint);
      observer?.disconnect();
    };
  }, [html]);

  return <iframe ref={ref} className="mail-frame" title={title} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={html} />;
}

/** Texto plano con los enlaces activos. */
export function PlainText({ text }: { text: string }) {
  const parts = useMemo(() => text.split(/(https?:\/\/[^\s<>"')\]]+)/g), [text]);
  return (
    <div className="plain-text">
      {parts.map((p, i) =>
        i % 2 ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </div>
  );
}
