// Los tiradores y la alineación de la imagen elegida en el editor. Van en la página, encima del iframe, y no dentro: así
// nunca acaban en el correo.

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { Icon, type IconName } from "./Icon";

export type Align = "left" | "center" | "right";

const MIN = 24;
const CORNERS = ["nw", "ne", "sw", "se"] as const;
const ALIGNS: { id: Align; icon: IconName; name: string }[] = [
  { id: "left", icon: "alignLeft", name: "Alinear a la izquierda" },
  { id: "center", icon: "alignCenter", name: "Centrar" },
  { id: "right", icon: "alignRight", name: "Alinear a la derecha" },
];

/** El bloque en el que está la imagen, si no hay nada más en él; si comparte bloque con texto, null. */
function ownBlock(img: HTMLElement): HTMLElement | null {
  const block = img.parentElement!.closest<HTMLElement>("div, p, td, th, li, blockquote, body")!;
  if (!block.matches("div, p") || block.matches(".signature, .quoted")) return null;
  return block.textContent!.trim() || block.querySelectorAll("img").length > 1 ? null : block;
}

export function alignOf(img: HTMLElement): Align {
  const align = img.ownerDocument.defaultView!.getComputedStyle(img.parentElement!).textAlign;
  return align.includes("center") ? "center" : align === "right" || align === "end" ? "right" : "left";
}

/** Con text-align en un bloque para ella sola: es lo que entienden todos los programas de correo, también Outlook. */
export function setAlign(img: HTMLElement, align: Align): void {
  let block = ownBlock(img);
  if (!block) {
    const doc = img.ownerDocument;
    // Con su enlace, si lo tiene.
    const unit = img.closest("a") ?? img;
    block = doc.createElement("div");
    const p = unit.closest("p");
    if (p) {
      // Un <div> no puede ir dentro de un <p>: el párrafo se parte en dos.
      const range = doc.createRange();
      range.setStartAfter(unit);
      range.setEndAfter(p);
      const rest = range.extractContents();
      p.after(block, rest);
      const after = block.nextElementSibling;
      block.append(unit);
      for (const half of [p, after]) if (half && !half.textContent!.trim() && !half.querySelector("img, br")) half.remove();
    } else {
      unit.replaceWith(block);
      block.append(unit);
    }
  }
  block.style.textAlign = align;
}

/** En píxeles y también como atributos: Outlook para Windows no mira el estilo. null: a su tamaño. */
export function setWidth(img: HTMLImageElement, width: number | null): void {
  for (const prop of ["width", "height", "max-width"]) img.style.removeProperty(prop);
  img.removeAttribute("width");
  img.removeAttribute("height");
  if (width === null) return;
  const w = Math.round(width);
  img.setAttribute("width", String(w));
  if (img.naturalWidth) img.setAttribute("height", String(Math.round((w * img.naturalHeight) / img.naturalWidth)));
  img.style.width = `${w}px`;
  img.style.maxWidth = "100%";
  img.style.height = "auto";
}

interface Props {
  img: HTMLImageElement;
  /** Dónde está el iframe por dentro respecto a esta capa (su borde). */
  offset: { x: number; y: number };
  onChange: () => void;
}

export function ImageTools({ img, offset, onChange }: Props) {
  const drag = useRef<{ x: number; width: number; grow: number } | null>(null);
  const r = img.getBoundingClientRect();
  const align = alignOf(img);
  const room = () => {
    const block = img.parentElement!.closest<HTMLElement>("div, p, td, th, li, blockquote, body")!;
    const style = img.ownerDocument.defaultView!.getComputedStyle(block);
    return block.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  };
  const resize = (width: number) => {
    const max = room();
    // Hasta el borde: a su tamaño, para que en una pantalla mayor que esta no salga pequeña.
    setWidth(img, width >= max && img.naturalWidth > max ? null : Math.max(MIN, Math.min(width, max)));
    onChange();
  };
  const start = (corner: string) => (e: PointerEvent) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Centrada crece por los dos lados: el doble, para que el tirador siga al dedo.
    drag.current = { x: e.clientX, width: r.width, grow: (corner.endsWith("e") ? 1 : -1) * (align === "center" ? 2 : 1) };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (d) resize(d.width + (e.clientX - d.x) * d.grow);
  };
  const stop = () => (drag.current = null);
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10 }[e.key];
    if (!step) return;
    e.preventDefault();
    resize(r.width + step);
  };
  return (
    <div className="image-tools" style={{ left: r.left + offset.x, top: r.top + offset.y, width: r.width, height: r.height }}>
      {CORNERS.map((c) => (
        <button key={c} type="button" className={`image-handle ${c}`} aria-label="Cambiar el tamaño de la imagen" tabIndex={c === "se" ? 0 : -1} onPointerDown={start(c)} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onKeyDown={onKey} />
      ))}
      <div className={`image-bar ${align}`} role="toolbar" aria-label="Imagen" onMouseDown={(e) => e.preventDefault()}>
        {ALIGNS.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`icon-button small ${a.id === align ? "on" : ""}`}
            aria-pressed={a.id === align}
            aria-label={a.name}
            title={a.name}
            onClick={() => {
              setAlign(img, a.id);
              onChange();
            }}
          >
            <Icon name={a.icon} size={18} />
          </button>
        ))}
        <button
          type="button"
          className="icon-button small"
          aria-label="Tamaño original"
          title="Tamaño original"
          onClick={() => {
            setWidth(img, null);
            onChange();
          }}
        >
          <Icon name="fullSize" size={18} />
        </button>
      </div>
    </div>
  );
}
