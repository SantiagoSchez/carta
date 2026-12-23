// Tema y paleta de la app: se guardan en este dispositivo (cada pantalla tiene su luz) y se aplican como atributos
// de <html> que lee styles.css.

import { useEffect, useState } from "react";

export type Mode = "system" | "light" | "dark";
export type Palette = "blanca" | "salvia" | "lavanda" | "grafito";

export const PALETTES: { id: Palette; name: string; swatch: [string, string] }[] = [
  { id: "blanca", name: "Blanca", swatch: ["#f3f4f6", "#0f6cbd"] },
  { id: "salvia", name: "Salvia", swatch: ["#edf0ec", "#1e5c63"] },
  { id: "lavanda", name: "Lavanda", swatch: ["#f1f0f7", "#5b5fc7"] },
  { id: "grafito", name: "Grafito", swatch: ["#ebecee", "#3d4248"] },
];

const KEY = "correo.tema";

export interface Theme {
  mode: Mode;
  palette: Palette;
}

export function loadTheme(): Theme {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Theme>;
    return { mode: t.mode ?? "system", palette: PALETTES.some((p) => p.id === t.palette) ? t.palette! : "blanca" };
  } catch {
    return { mode: "system", palette: "blanca" };
  }
}

export function applyTheme(t: Theme) {
  const dark = t.mode === "dark" || (t.mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.palette = t.palette;
  const bar = getComputedStyle(root).getPropertyValue("--sidebar").trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bar || (dark ? "#1b1c1f" : "#f3f4f6")));
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState(loadTheme);
  useEffect(() => {
    applyTheme(theme);
    localStorage.setItem(KEY, JSON.stringify(theme));
    if (theme.mode !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme(theme);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);
  return [theme, setTheme];
}
