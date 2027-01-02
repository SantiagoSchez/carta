// El cuerpo de lo que se escribe, con la firma y la cita dentro, como en Outlook. Va en un iframe sin scripts y con
// su propia CSP: los estilos del correo citado no tocan la app, y lo que se pegue no puede ejecutar nada. La página
// lo maneja desde fuera (allow-same-origin): contentEditable, execCommand y los eventos de su documento.

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ImageTools } from "./ImageTools";

export interface EditorHandle {
  html(): string;
  focus(): void;
  insertImages(files: File[]): Promise<void>;
  exec(command: string, value?: string): void;
  /** Cambia la firma (al cambiar de cuenta): el bloque .signature, o al final si no lo hay. */
  replaceSignature(html: string): void;
  insertHtml(html: string): void;
}

interface Props {
  initial: string;
  font: { family: string; size: string };
  /** URL de imágenes de fuera que se dejan cargar: las de las firmas. */
  images: string[];
  onChange: (html: string) => void;
  /** Ficheros soltados o pegados que no son imágenes: van como adjuntos. */
  onFiles: (files: File[]) => void;
  /** Se llama con cada tecla antes que nada; devuelve true si la ha usado (el atajo de enviar). */
  onKey: (e: KeyboardEvent) => boolean;
  /** Mayúsculas + Tab: vuelve al campo de antes (el asunto), sin pasar por la barra de formato. */
  onBack?: () => void;
  label: string;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

const MAX_SIDE = 1600;

/** Una imagen para el texto. Las fotos del móvil pesan varios MB y van dentro del correo: las grandes se reducen. */
async function inlineImage(file: File): Promise<string> {
  if (file.size > 1_000_000 && /^image\/(jpeg|png|webp)$/.test(file.type)) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const pen = canvas.getContext("2d")!;
      // El JPEG no tiene transparencia: sin esto, saldría negra.
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.85);
    } catch {
      // El navegador no la sabe leer: va tal cual.
    }
  }
  return readAsDataUrl(file);
}

function shell(initial: string, font: Props["font"], images: string[]): string {
  // Lo remoto, bloqueado (una imagen de un correo citado avisaría a su remitente), salvo las imágenes de las firmas,
  // una a una por su URL. El servidor ya las da sin espacios, comas, puntos y coma ni comillas.
  const allowed = images.filter((u) => /^https?:\/\/[^\s;,'"<>]+$/i.test(u)).join(" ");
  const csp = `default-src 'none'; img-src ${location.origin} data: blob:${allowed ? ` ${allowed}` : ""}; style-src 'unsafe-inline'; font-src data:`;
  const family = font.family.replace(/[<>"]/g, "");
  const size = font.size.replace(/[<>";]/g, "");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html{color-scheme:light;height:auto;overflow-y:hidden;overflow-x:auto;scrollbar-width:thin}body{margin:0;padding:14px 18px 28px;min-height:260px;box-sizing:border-box;color:#000;font-family:${family};font-size:${size};line-height:1.35;overflow-wrap:break-word;outline:none;caret-color:#0f6cbd}img{max-width:100%;height:auto}img::selection{background:transparent}html[data-dark] img{filter:invert(1) hue-rotate(180deg)}blockquote{margin:0 0 0 .8em;padding-left:.8em;border-left:2px solid #c8c8c8}a{color:#0563c1}</style></head><body style="margin:0!important;padding:14px 18px 28px!important;box-sizing:border-box!important" contenteditable="true" spellcheck="true">${initial}</body></html>`;
}

export const Editor = forwardRef<EditorHandle, Props>(function Editor({ initial, font, images, onChange, onFiles, onKey, onBack, label }, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onChange, onFiles, onKey, onBack });
  handlers.current = { onChange, onFiles, onKey, onBack };
  // El documento se monta una vez: lo de dentro es del usuario y no se repinta desde React.
  const srcdoc = useRef(shell(initial, font, images));

  const doc = () => frame.current?.contentDocument ?? null;
  // La imagen elegida, en un objeto nuevo cada vez que hay que volver a colocar sus tiradores.
  const [picked, setPicked] = useState<{ img: HTMLImageElement } | null>(null);
  const replace = () => setPicked((p) => (p?.img.isConnected ? { img: p.img } : null));
  const emitChange = () => {
    handlers.current.onChange(doc()?.body.innerHTML ?? "");
    replace();
  };

  const focusStart = () => {
    const d = doc();
    if (!d) return;
    frame.current?.contentWindow?.focus();
    // Al principio, delante de la firma y la cita.
    const range = d.createRange();
    range.setStart(d.body, 0);
    range.collapse(true);
    const sel = d.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };
  /** Donde esté el cursor o, si aún no se ha entrado en el texto, al principio. */
  const insertImages = async (files: File[]) => {
    const urls = await Promise.all(files.filter((f) => f.type.startsWith("image/")).map(inlineImage));
    const d = doc();
    if (!d || !urls.length) return;
    if (d.getSelection()?.rangeCount) frame.current?.contentWindow?.focus();
    else focusStart();
    for (const url of urls) d.execCommand("insertHTML", false, `<img src="${url}" alt="">`);
    emitChange();
  };

  useImperativeHandle(ref, () => ({
    html: () => doc()?.body.innerHTML ?? "",
    focus: focusStart,
    insertImages: (files) => insertImages(files),
    exec: (command, value) => {
      frame.current?.contentWindow?.focus();
      doc()?.execCommand(command, false, value);
      emitChange();
    },
    insertHtml: (html) => {
      frame.current?.contentWindow?.focus();
      doc()?.execCommand("insertHTML", false, html);
      emitChange();
    },
    replaceSignature: (html) => {
      const d = doc();
      if (!d) return;
      const old = d.querySelector(".signature");
      const holder = d.createElement("div");
      holder.innerHTML = html;
      const fresh = holder.querySelector(".signature");
      if (old && fresh) old.replaceWith(fresh);
      else if (old) old.remove();
      else if (fresh) {
        const quoted = d.querySelector("hr");
        if (quoted) quoted.before(fresh);
        else d.body.append(fresh);
      }
      emitChange();
    },
  }));

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let observer: ResizeObserver | undefined;
    let theme: MutationObserver | undefined;
    let raf = 0;
    const attach = () => {
      const d = el.contentDocument;
      // Hasta que carga el srcdoc, el iframe tiene un about:blank que se tira.
      if (!d?.body || d.URL !== "about:srcdoc" || d.body.dataset.ready) return !!d?.body?.dataset.ready;
      d.body.dataset.ready = "1";
      // En oscuro, styles.css invierte el iframe entero, para no tocar los colores de lo que se va a enviar; las
      // imágenes se invierten aquí otra vez y quedan como son. La marca va en <html>, que no se envía.
      const paint = () => d.documentElement.toggleAttribute("data-dark", document.documentElement.dataset.theme === "dark");
      theme?.disconnect();
      theme = new MutationObserver(paint);
      theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
      paint();
      d.execCommand("styleWithCSS", false, "true");
      d.execCommand("defaultParagraphSeparator", false, "div");
      const fit = () => {
        el.style.height = `${Math.max(d.body.scrollHeight, 260) + 2}px`;
        replace();
      };
      observer = new ResizeObserver(fit);
      observer.observe(d.body);
      fit();
      d.addEventListener("input", () => {
        handlers.current.onChange(d.body.innerHTML);
        replace();
      });
      d.addEventListener("keydown", (e) => {
        // Al escribir, fuera los tiradores; Escape solo los quita.
        if (e.key === "Escape") setPicked((p) => (p && e.stopImmediatePropagation(), null));
        else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key !== "Shift") setPicked(null);
        if (handlers.current.onKey(e)) {
          e.preventDefault();
        } else if (e.key === "Tab" && e.shiftKey && handlers.current.onBack) {
          e.preventDefault();
          handlers.current.onBack();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          const url = prompt("Dirección del enlace");
          if (url) d.execCommand("createLink", false, /^[a-z]+:/i.test(url) ? url : `https://${url}`);
        }
      });
      const takeFiles = async (files: File[], e: Event) => {
        if (!files.length) return;
        e.preventDefault();
        const images = files.filter((f) => f.type.startsWith("image/"));
        const rest = files.filter((f) => !f.type.startsWith("image/"));
        if (rest.length) handlers.current.onFiles(rest);
        await insertImages(images);
      };
      d.addEventListener("paste", (e) => {
        const files = [...(e.clipboardData?.files ?? [])];
        // Con HTML en el portapapeles (copiar de otra web o de Word), lo pega el navegador con sus imágenes.
        if (files.length && !e.clipboardData?.types.includes("text/html")) void takeFiles(files, e);
      });
      d.addEventListener("dragover", (e) => e.preventDefault());
      d.addEventListener("drop", (e) => {
        const at = e.dataTransfer?.files.length ? d.caretRangeFromPoint?.(e.clientX, e.clientY) : null;
        if (at && d.body.contains(at.startContainer)) {
          d.getSelection()?.removeAllRanges();
          d.getSelection()?.addRange(at);
        }
        void takeFiles([...(e.dataTransfer?.files ?? [])], e);
      });
      // El iframe puede ser más alto que lo escrito: pulsar en el hueco también lleva al texto.
      d.addEventListener("mousedown", (e) => {
        if (e.target !== d.documentElement) return;
        e.preventDefault();
        if (d.getSelection()?.rangeCount) el.contentWindow?.focus();
        else focusStart();
      });
      // Los enlaces no se abren dentro del editor al pulsarlos.
      d.addEventListener("click", (e) => {
        const target = e.target as Element;
        const img = target.tagName === "IMG" ? (target as HTMLImageElement) : null;
        setPicked(img && { img });
        // Seleccionada de verdad: Supr, cortar y copiar actúan sobre ella.
        if (img) {
          const range = d.createRange();
          range.selectNode(img);
          d.getSelection()?.removeAllRanges();
          d.getSelection()?.addRange(range);
        }
        if (target.closest("a")) e.preventDefault();
      });
      return true;
    };
    const tick = () => {
      if (!attach()) raf = requestAnimationFrame(tick);
    };
    tick();
    el.addEventListener("load", attach);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      theme?.disconnect();
      el.removeEventListener("load", attach);
    };
  }, []);

  const el = frame.current;
  return (
    <div className="editor-wrap">
      <iframe ref={frame} className="editor-frame" title={label} sandbox="allow-same-origin" srcDoc={srcdoc.current} />
      {picked && el && <ImageTools img={picked.img} offset={{ x: el.offsetLeft + el.clientLeft, y: el.offsetTop + el.clientTop }} onChange={emitChange} />}
    </div>
  );
});
