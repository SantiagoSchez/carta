// La ruta de la app vive en la URL (así funcionan el botón de atrás del móvil y los enlaces directos):
//   /?view=inbox&account=uni&folder=…&label=…&q=…&m=<id>     buzones y correo abierto
//   …&c=new|reply:<id>|replyall:<id>|forward:<id>|draft:<id>     escribiendo (c), en lugar del lector
//   /ajustes?tab=cuentas                                       ajustes

import { useCallback, useEffect, useState } from "react";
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

function parse(): Route {
  const p = new URLSearchParams(location.search);
  const get = (k: string) => p.get(k) ?? undefined;
  if (location.pathname.startsWith("/ajustes")) return { page: "settings", tab: get("tab") };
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

export function useRoute(): [Route, (r: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const onPop = () => setRoute(parse());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((r: Route, replace = false) => {
    const url = href(r);
    if (url !== location.pathname + location.search) {
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    }
    setRoute(parse());
  }, []);
  return [route, go];
}
