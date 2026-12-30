import "@fontsource-variable/atkinson-hyperlegible-next";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { watchModals } from "./modals";
import { applyTheme, loadTheme } from "./theme";
import "./styles.css";

// Antes de pintar nada, para que no parpadee con el tema equivocado.
applyTheme(loadTheme());
watchModals();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Muestra la barra de la zona que se desplaza mientras se mueve, aunque el ratón no esté encima (teclado, inercia).
const scrolling = new Map<Element, number>();
document.addEventListener(
  "scroll",
  (e) => {
    const el = e.target instanceof Element ? e.target : document.documentElement;
    clearTimeout(scrolling.get(el));
    el.classList.add("scrolling");
    scrolling.set(
      el,
      window.setTimeout(() => {
        el.classList.remove("scrolling");
        scrolling.delete(el);
      }, 900),
    );
  },
  { capture: true, passive: true },
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register("/sw.js");
}
