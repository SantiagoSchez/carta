// Editor de firmas: se pega la firma tal como se ve (texto enriquecido, por ejemplo desde los ajustes de Outlook)
// o su HTML. Lo pegado se limpia (sin scripts, estilos globales ni comentarios condicionales de Office) y las
// imágenes que vengan como fichero se incrustan como data:, que el servicio convierte en adjuntos cid: al componer.

import { useEffect, useMemo, useRef, useState } from "react";
import { MailFrame, prepareHtml } from "./MailFrame";

type Mode = "rich" | "html";

const readAsDataUrl = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });

const usable = (src: string | null) => !!src && /^(data:image\/|https?:)/i.test(src);

/** Limpia HTML pegado: deja el formato en línea y quita lo que no debe ir en una firma. */
export function cleanHtml(html: string, images: string[] = []): { html: string; missing: number } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, meta, link, title, base, iframe, object, embed, form, input, button, xml").forEach((e) => e.remove());
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));
  doc.body.querySelectorAll("*").forEach((el) => {
    // Etiquetas de Office (o:p, v:shape…): fuera la etiqueta, dentro el contenido.
    if (el.tagName.includes(":")) {
      el.replaceWith(...Array.from(el.childNodes));
      return;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "contenteditable" || name === "id" || (name === "href" && /^\s*javascript:/i.test(attr.value))) el.removeAttribute(attr.name);
    }
  });
  let missing = 0;
  const queue = [...images];
  doc.body.querySelectorAll("img").forEach((img) => {
    if (usable(img.getAttribute("src"))) return;
    const next = queue.shift();
    if (next) img.setAttribute("src", next);
    else missing++;
  });
  // Imágenes copiadas solas (sin HTML que las cite).
  for (const src of queue) {
    const img = doc.createElement("img");
    img.src = src;
    doc.body.appendChild(img);
  }
  return { html: doc.body.innerHTML.trim(), missing };
}

function textToHtml(text: string): string {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML.replace(/\n/g, "<br>");
}

export function SignatureEditor({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  const [mode, setMode] = useState<Mode>("rich");
  const [warning, setWarning] = useState<string | null>(null);
  const editor = useRef<HTMLDivElement>(null);

  // El editor se rellena al abrirlo; después manda lo que se escribe en él.
  useEffect(() => {
    if (mode === "rich" && editor.current) editor.current.innerHTML = html;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const preview = useMemo(() => prepareHtml(html || "<p style='color:#888'>Sin firma.</p>", { showRemote: true }).html, [html]);

  async function insert(source: string, files: File[]) {
    const images = await Promise.all(files.filter((f) => f.type.startsWith("image/")).map(readAsDataUrl));
    const { html: clean, missing } = cleanHtml(source, images);
    editor.current?.focus();
    document.execCommand("insertHTML", false, clean);
    if (editor.current) onChange(editor.current.innerHTML);
    setWarning(missing ? `${missing === 1 ? "Una imagen no se ha podido copiar" : `${missing} imágenes no se han podido copiar`}. Guárdala en el ordenador y arrástrala aquí, o pégala sola.` : null);
  }

  return (
    <div className="stack small">
      <fieldset className="segmented">
        <legend className="visually-hidden">Cómo editar la firma</legend>
        <label>
          <input type="radio" name="sig-mode" checked={mode === "rich"} onChange={() => setMode("rich")} />
          <span>Texto enriquecido</span>
        </label>
        <label>
          <input type="radio" name="sig-mode" checked={mode === "html"} onChange={() => setMode("html")} />
          <span>HTML</span>
        </label>
      </fieldset>

      {mode === "rich" ? (
        <div
          ref={editor}
          className="signature-rich"
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Firma"
          data-placeholder="Pega aquí la firma"
          onInput={(e) => onChange((e.target as HTMLDivElement).innerHTML)}
          onPaste={(e) => {
            e.preventDefault();
            const dt = e.clipboardData;
            const source = dt.getData("text/html") || textToHtml(dt.getData("text/plain"));
            void insert(source, Array.from(dt.files));
          }}
          onDrop={(e) => {
            const files = Array.from(e.dataTransfer.files);
            if (!files.length) return;
            e.preventDefault();
            void insert("", files);
          }}
        />
      ) : (
        <div className="signature-editor">
          <div className="field">
            <label htmlFor="sig-html">HTML</label>
            <textarea id="sig-html" spellCheck={false} value={html} onChange={(e) => onChange(e.target.value)} rows={14} />
          </div>
          <div className="field">
            <span className="label">Vista previa</span>
            <div className="signature-preview">
              <MailFrame html={preview} title="Vista previa de la firma" />
            </div>
          </div>
        </div>
      )}
      {warning && <p className="form-error">{warning}</p>}
    </div>
  );
}
