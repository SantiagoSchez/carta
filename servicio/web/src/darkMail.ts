// Los correos en el tema oscuro. Vienen pensados para fondo blanco: se les quita ese fondo, los demás fondos claros se
// oscurecen sin perder el tono y al texto que no se leería se le cambia la claridad. Lo que ya trae un fondo de color u
// oscuro, o una imagen, se queda como lo hizo quien lo envía. Solo cambia lo que se ve, y se puede deshacer.

export type Rgb = [number, number, number];

/** De lo que devuelve getComputedStyle. null: transparente (o casi) o en un formato que no se toca. */
export function parseColor(css: string): Rgb | null {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+)(%?))?\s*\)$/.exec(css);
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  return alpha < 0.1 ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** El mismo tono con otra claridad (HSL, de 0 a 1). */
function withLightness(c: Rgb, l: number): Rgb {
  const [r, g, b] = c.map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(max + min - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const channel = (n: number) => {
    const k = (n + h * 2) % 12;
    return Math.round(255 * (l - Math.min(s, 0.8) * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

const lightness = (c: Rgb) => (Math.max(...c) + Math.min(...c)) / 510;

/** Un fondo claro, en oscuro: «none» para blancos y grises claros, el mismo tono oscurecido para los demás y null si no es claro. */
export function darkBackground(c: Rgb): Rgb | "none" | null {
  if (lightness(c) < 0.75) return null;
  return Math.max(...c) - Math.min(...c) <= 16 ? "none" : withLightness(c, 0.2);
}

/** El color de un texto para que se lea sobre `bg`, oscuro: el suyo si ya se lee; si no, el mismo tono más claro. */
export function readable(c: Rgb, bg: Rgb): Rgb {
  if (contrast(c, bg) >= 4.5) return c;
  for (let l = Math.min(Math.max(1 - lightness(c), 0.55), 0.9); l < 1; l += 0.05) {
    const out = withLightness(c, l);
    if (contrast(out, bg) >= 4.5) return out;
  }
  return [255, 255, 255];
}

interface Surface {
  bg: Rgb;
  /** El fondo es el nuestro: lo de encima hay que adaptarlo. Si es del correo, no. */
  ours: boolean;
}

/** Adapta el documento de un correo a un panel oscuro de ese color. Devuelve cómo dejarlo como estaba. */
export function darken(doc: Document, panel: Rgb): () => void {
  const win = doc.defaultView;
  if (!win) return () => undefined;
  const css = (c: Rgb) => `rgb(${c.join(", ")})`;
  const surfaces = new Map<Element, Surface>();
  const recolored = new Set<Element>();
  const changes: { el: HTMLElement; prop: string; value: string }[] = [];
  // Primero se lee todo y luego se escribe: alternarlo recalcularía los estilos en cada elemento.
  for (const el of [doc.body, ...doc.body.querySelectorAll<HTMLElement>("*")]) {
    if (!el.style) continue;
    const style = win.getComputedStyle(el);
    const under = surfaces.get(el.parentElement!) ?? { bg: panel, ours: true };
    let surface = under;
    const own = parseColor(style.backgroundColor);
    if (style.backgroundImage !== "none") surface = { bg: own ?? under.bg, ours: false };
    else if (own) {
      const dark = under.ours ? darkBackground(own) : null;
      if (dark) changes.push({ el, prop: "background-color", value: dark === "none" ? "transparent" : css(dark) });
      surface = dark === "none" ? under : dark ? { bg: dark, ours: true } : { bg: own, ours: false };
    }
    surfaces.set(el, surface);
    const color = parseColor(style.color);
    if (!color) continue;
    const wanted = surface.ours ? readable(color, surface.bg) : color;
    const changed = wanted !== color;
    if (changed) recolored.add(el);
    // También si no cambia pero heredaría el nuevo de su padre.
    if (changed || recolored.has(el.parentElement!)) changes.push({ el, prop: "color", value: css(wanted) });
  }
  const before = changes.map(({ el, prop }) => ({ el, prop, value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) }));
  for (const { el, prop, value } of changes) el.style.setProperty(prop, value, "important");
  return () => {
    for (const { el, prop, value, priority } of before) el.style.setProperty(prop, value, priority);
  };
}
