import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// Tooltips propios (más rápidos que el title del navegador, que tarda más de un segundo): salen en botones que solo
// son un icono y en elementos marcados con data-tooltip (como las direcciones de los destinatarios). Al pasar el ratón
// por un botón de icono, su title se guarda en data-tip (para que el del navegador no salga también) y se enseña el
// propio a los 300 ms; si ya había uno a la vista, el siguiente sale enseguida. Sin title, su aria-label.
// Solo con ratón: en el móvil no hay hover.

const DELAY = 300;
const WARM = 600;
const SELECTOR = "[data-tooltip], button, a, label.icon-button";

interface Tip {
  text: string;
  x: number;
  y: number;
  below: boolean;
}

/** ¿Enseña algún texto? (Los escondidos para lectores de pantalla no cuentan.) */
function hasVisibleText(el: HTMLElement): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.trim() && (n.parentElement?.getBoundingClientRect().width ?? 0) > 2) return true;
  }
  return false;
}

/** El texto del tooltip de un elemento con data-tooltip o un botón de icono, o null si no aplica. */
function tipOf(el: HTMLElement): string | null {
  const explicit = el.getAttribute("data-tooltip");
  if (explicit) return explicit;
  // Los tiradores de una imagen (ImageTools.tsx): el aviso estorbaría al arrastrar.
  if (hasVisibleText(el) || el.matches(".image-handle")) return null;
  const title = el.getAttribute("title");
  if (title) {
    el.dataset.tip = title;
    el.removeAttribute("title");
    // El title era su nombre accesible: si no tiene otro, pasa a aria-label.
    if (!el.hasAttribute("aria-label")) el.setAttribute("aria-label", title);
  }
  return el.dataset.tip || el.getAttribute("aria-label");
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  const visible = useRef(false);

  useEffect(() => {
    let target: HTMLElement | null = null;
    let timer: number | undefined;
    let lastHidden = 0;
    const hide = () => {
      clearTimeout(timer);
      if (visible.current) lastHidden = performance.now();
      visible.current = false;
      target = null;
      setTip(null);
    };
    const show = (el: HTMLElement, text: string) => {
      const r = el.getBoundingClientRect();
      const below = r.bottom + 40 < innerHeight;
      visible.current = true;
      setShift(0);
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const el = (e.target as Element | null)?.closest?.<HTMLElement>(SELECTOR) ?? null;
      if (el === target) return;
      clearTimeout(timer);
      const text = el && !(el as HTMLButtonElement).disabled ? tipOf(el) : null;
      if (!el || !text) {
        if (target) hide();
        return;
      }
      const warm = visible.current || performance.now() - lastHidden < WARM;
      if (visible.current) lastHidden = performance.now();
      visible.current = false;
      target = el;
      setTip(null);
      timer = window.setTimeout(() => target === el && el.isConnected && show(el, el.getAttribute("data-tooltip") || el.dataset.tip || text), warm ? 0 : DELAY);
    };
    const out = (e: PointerEvent) => {
      if (!target) return;
      const to = e.relatedTarget as Node | null;
      if (to && target.contains(to)) return;
      hide();
    };
    addEventListener("pointerover", over, true);
    addEventListener("pointerout", out, true);
    addEventListener("pointerdown", hide, true);
    addEventListener("keydown", hide, true);
    addEventListener("scroll", hide, true);
    addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      removeEventListener("pointerover", over, true);
      removeEventListener("pointerout", out, true);
      removeEventListener("pointerdown", hide, true);
      removeEventListener("keydown", hide, true);
      removeEventListener("scroll", hide, true);
      removeEventListener("blur", hide);
    };
  }, []);

  // Que no se salga por los lados de la ventana.
  useEffect(() => {
    const el = box.current;
    if (!tip || !el) return;
    const r = el.getBoundingClientRect();
    const margin = 8;
    if (r.left < margin) setShift(margin - r.left);
    else if (r.right > innerWidth - margin) setShift(innerWidth - margin - r.right);
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div
      ref={box}
      className={`tooltip ${tip.below ? "below" : "above"}`}
      role="tooltip"
      style={{ left: tip.x + shift, top: tip.y }}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
