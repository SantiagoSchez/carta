// La ruta de la app vive en la URL (así funcionan el botón de atrás del móvil y los enlaces directos):
//   /?view=inbox&account=uni&folder=…&label=…&q=…&m=<id>     buzones y correo abierto
//   …&c=new|reply:<id>|replyall:<id>|forward:<id>|draft:<id>     escribiendo (c), en lugar del lector
//   /ajustes?tab=cuentas                                       ajustes

import { useCallback, useEffect, useRef, useState } from "react";
import type { View } from "./api";

export interface Route {
  page: "mail" | "settings";
  view?: View;
  account?: string;
  folder?: string;
  label?: string;
  q?: string;
  m?: string;
  tab?: string;
  /** Con q: «carpeta» busca solo en la vista o carpeta actual; si falta, en todas. */
  scope?: string;
  /** Escribiendo: qué (ver Composer.parseSpec). */
  c?: string;
}

function parse(url = location.pathname + location.search): Route {
  const [path = "", search] = url.split("?");
  const p = new URLSearchParams(search);
  const get = (k: string) => p.get(k) ?? undefined;
  if (path.startsWith("/ajustes")) return { page: "settings", tab: get("tab") };
  const route: Route = { page: "mail", view: get("view") as View | undefined, account: get("account"), folder: get("folder"), label: get("label"), q: get("q"), m: get("m"), scope: get("scope"), c: get("c") };
  if (!route.view && !route.folder && !route.label) route.view = "inbox";
  return route;
}

export function href(r: Route): string {
  const p = new URLSearchParams();
  const { page, ...rest } = r;
  for (const [k, v] of Object.entries(rest)) if (v) p.set(k, v);
  const qs = p.toString();
  return `${page === "settings" ? "/ajustes" : "/"}${qs ? `?${qs}` : ""}`;
}

// El menú lateral y el botón de atrás. En el móvil, bajo la lista de correos hay siempre dos entradas más del historial:
//
//   -2 la lista   -1 el menú abierto   0 la lista   1… un correo, el editor, una búsqueda, los ajustes
//
// Desde la lista (0), «atrás» abre el menú; otra vez, lo cierra; y otra, sale de la app. Tocar algo tras cerrarlo así
// vuelve a poner las dos entradas. Se ponen antes, y no al pulsar «atrás», porque Chrome se salta las que se añaden sin
// que se haya tocado la página. Fuera de la lista (y en tabletas), abrir el menú añade una entrada (over) que «atrás» quita.
interface Entry {
  /** Su sitio respecto a la lista; sin él, el historial normal (pantallas anchas, o se entró por un enlace directo). */
  d?: number;
  over?: boolean;
}

const entry = (): Entry => (history.state as Entry | null) ?? {};
const menuOpen = (e: Entry) => !!e.over || e.d === -1;
const phone = () => matchMedia("(max-width: 760px)").matches;
const isList = (r: Route) => r.page === "mail" && !r.m && !r.c && !r.q;
const push = (e: Entry, url: string) => history.pushState(e, "", url);
const swap = (e: Entry, url: string) => history.replaceState(e, "", url);

export function useRoute(): { route: Route; go: (r: Route, replace?: boolean) => void; menu: boolean; setMenu: (open: boolean) => void } {
  const [route, setRoute] = useState(parse);
  const [menu, setMenuState] = useState(() => menuOpen(entry()));
  const current = useRef(route);
  /** Se está volviendo atrás hasta la lista, para enseñar en ella esta ruta. */
  const returning = useRef<Route | null>(null);

  const show = useCallback((r: Route, open = menuOpen(entry())) => {
    current.current = r;
    setRoute(r);
    setMenuState(open);
  }, []);

  useEffect(() => {
    const arm = () => {
      const url = href(current.current);
      if (entry().d === undefined) swap({ d: -2 }, url);
      push({ d: -1 }, url);
      push({ d: 0 }, url);
    };
    if (phone() && isList(current.current) && entry().d === undefined && !entry().over) arm();
    const onPop = () => {
      const e = entry();
      const back = returning.current;
      if (back) {
        returning.current = null;
        swap({ d: 0 }, href(back));
        return show(parse());
      }
      // Bajo la lista sigue la misma lista, aunque esa entrada se pusiera estando en otra carpeta.
      if (e.d !== undefined && e.d < 0 && isList(current.current)) swap(e, href(current.current));
      show(parse());
    };
    const onTouch = () => {
      if (entry().d === -2 && isList(current.current)) arm();
    };
    addEventListener("popstate", onPop);
    addEventListener("pointerup", onTouch, true);
    return () => {
      removeEventListener("popstate", onPop);
      removeEventListener("pointerup", onTouch, true);
    };
  }, [show]);

  const setMenu = useCallback((open: boolean) => {
    const e = entry();
    const url = location.pathname + location.search;
    if (open === menuOpen(e)) return;
    setMenuState(open);
    if (open) {
      if (e.d === 0) history.back();
      else if (e.d === -2) push({ d: -1 }, url);
      else push({ over: true, d: e.d === undefined ? undefined : e.d + 1 }, url);
    } else if (e.over) history.back();
    else push({ d: 0 }, url);
  }, []);

  const go = useCallback(
    (r: Route, replace = false) => {
      const url = href(r);
      const here = location.pathname + location.search;
      const e = entry();
      if (returning.current) {
        if (isList(r)) {
          returning.current = r;
          show(parse(url), false);
        } else addEventListener("popstate", () => go(r, replace), { once: true });
        return;
      }
      if (isList(r) && (e.d !== undefined || phone())) {
        if (e.d === undefined) {
          swap({ d: -2 }, url);
          push({ d: -1 }, url);
          push({ d: 0 }, url);
        } else if (e.d > 0) {
          // A la lista se vuelve, no se avanza: así «atrás» no reabre el correo que se acaba de cerrar.
          returning.current = r;
          show(parse(url), false);
          history.go(-e.d);
          return;
        } else if (e.d === 0 || replace) swap(e, url);
        else {
          if (e.d === -2) push({ d: -1 }, url);
          push({ d: 0 }, url);
        }
        return show(parse());
      }
      if (e.d !== undefined && e.d < 0) {
        // Desde el menú, lo que se abre queda encima de la lista.
        if (e.d === -2) push({ d: -1 }, here);
        push({ d: 0 }, here);
        push({ d: 1 }, url);
      } else if (e.over) {
        if (url === here) return setMenu(false);
        swap({ d: e.d }, url);
      } else if (url !== here) {
        if (replace) swap(e, url);
        else push({ d: e.d === undefined ? undefined : e.d + 1 }, url);
      }
      show(parse());
    },
    [show, setMenu],
  );
  return { route, go, menu, setMenu };
}
