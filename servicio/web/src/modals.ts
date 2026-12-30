// Con un modal abierto, «atrás» lo cierra en lugar de cambiar de correo o de pantalla. Cada modal abierto tiene una entrada
// en el historial, con la misma dirección que la de debajo (`modal`: cuántos hay abiertos en ella). No basta con lo que
// hace el navegador: Android solo cierra un <dialog> si el foco no está en un iframe, y los demás no lo cierran.

import { useEffect, type RefObject } from "react";

const open: { close: () => void }[] = [];
let travelling = false;
let scheduled = false;

/** Los modales que tiene la entrada actual del historial. */
export const modalEntries = () => (history.state as { modal?: number } | null)?.modal ?? 0;

/** Hay una vuelta atrás de la propia app en camino: hasta su popstate, el historial no se puede tocar. */
export const isTravelling = () => travelling;

/** Vuelve atrás por el historial, sin que cuente como un «atrás» de quien usa la app. */
export function travel(steps: number) {
  travelling = true;
  history.go(steps);
}

// Se espera a que acabe lo que esté en marcha: si un modal se cierra y se abre otro, vale la misma entrada.
function settle() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    if (travelling) return;
    const extra = modalEntries() - open.length;
    if (extra > 0) return travel(-extra);
    for (let n = modalEntries() + 1; n <= open.length; n++) history.pushState({ ...(history.state as object | null), modal: n }, "");
  });
}

/** Apunta un modal que se acaba de abrir. Devuelve cómo borrarlo al cerrarse por otra vía. */
export function openModal(close: () => void): () => void {
  const modal = { close };
  open.push(modal);
  settle();
  return () => {
    const i = open.indexOf(modal);
    if (i < 0) return;
    open.splice(i, 1);
    settle();
  };
}

/** Abre el <dialog> al montarse, y «atrás» lo cierra. */
export function useDialog(ref: RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    ref.current?.showModal();
    return openModal(() => ref.current?.close());
  }, [ref]);
}

/** Antes que la ruta (route.ts), que escucha lo mismo. */
export function watchModals() {
  addEventListener("popstate", () => {
    if (travelling) travelling = false;
    else while (open.length > modalEntries()) open.pop()!.close();
    settle();
  });
  // Al recargar con un modal abierto, su entrada sobra.
  settle();
}
