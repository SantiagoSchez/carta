// Movimiento de la lista cuando algo cambia de sitio por algo que hace el usuario (fijar, eliminar, deshacer…): cada fila
// va de donde estaba a donde queda, en lugar de saltar. Las recargas por correo nuevo no se animan.
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/** Lo que tarda cada parte de un gesto, en ms. La vuelta y la salida van también en styles.css. */
export const RETURN_MS = 240;
export const LEAVE_MS = 220;
export const COLLAPSE_MS = 200;
const SHIFT_MS = 300;
const TRAVEL_MS = 440;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const ID = "lista";

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Cierra el hueco de una fila que se va. */
export function collapse(el: HTMLElement | null): void {
  if (!el || reducedMotion()) return;
  el.style.overflow = "hidden";
  el.animate([{ height: `${el.offsetHeight}px` }, { height: "0px" }], { duration: COLLAPSE_MS, easing: "ease-in-out", fill: "forwards" });
}

/**
 * Devuelve la función a la que hay que llamar justo antes de cambiar `items`, con la conversación que se mueve (la que
 * pasa por encima de las demás). Se siguen los elementos con `data-motion`, que es su clave.
 */
export function useListMotion(pane: RefObject<HTMLElement | null>, items: unknown): (lead?: string) => void {
  const before = useRef<{ at: number; lead?: string; tops: Map<string, number> } | null>(null);
  const anchor = useRef<number | undefined>(undefined);
  const tracked = () => [...(pane.current?.querySelectorAll<HTMLElement>("[data-motion]") ?? [])];

  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    const box = pane.current?.getBoundingClientRect();
    // Si aquel cambio no llegó a pintarse, este es otro.
    if (!from || !box?.height || performance.now() - from.at > 200) return;
    const all = tracked();
    for (const el of all) for (const a of el.getAnimations()) if (a.id === ID) a.cancel();
    const moves = all.map((el) => ({ el, key: el.dataset.motion!, rect: el.getBoundingClientRect() }));
    for (const { el, key, rect } of moves) {
      const top = from.tops.get(key);
      const visible = (y: number) => y < box.bottom && y + rect.height > box.top;
      if (top === undefined) {
        if (visible(rect.top)) el.animate([{ opacity: 0 }, { opacity: 1 }], { id: ID, duration: SHIFT_MS, easing: "ease-out" });
        continue;
      }
      const dy = top - rect.top;
      if (Math.abs(dy) < 1 || (!visible(top) && !visible(rect.top))) continue;
      const lead = key === from.lead;
      const over = lead ? { zIndex: 2, boxShadow: "0 4px 16px rgb(0 0 0 / 0.25)" } : {};
      el.animate([{ transform: `translateY(${dy}px)`, ...over }, { transform: "none", ...over }], { id: ID, duration: lead ? TRAVEL_MS : SHIFT_MS, easing: EASE });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  return useCallback((lead?: string) => {
    const el = pane.current;
    if (!el || !el.offsetHeight || reducedMotion()) return;
    before.current = { at: performance.now(), lead, tops: new Map(tracked().map((x) => [x.dataset.motion!, x.getBoundingClientRect().top])) };
    // Que el navegador no compense el cambio moviendo el desplazamiento: las posiciones medidas dejarían de valer.
    el.style.overflowAnchor = "none";
    clearTimeout(anchor.current);
    anchor.current = window.setTimeout(() => (el.style.overflowAnchor = ""), TRAVEL_MS + 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
