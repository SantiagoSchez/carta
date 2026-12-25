// Recortes sobre el HTML de los correos. Viene de cualquiera y puede medir 2 MB, así que todo aquí es de una pasada: las
// expresiones del tipo /<style[\s\S]*?<\/style>/ vuelven a recorrer el resto en cada etiqueta sin cerrar y, con un correo
// hecho a propósito, bloquean el servidor durante minutos.

import { convert, type HtmlToTextOptions } from "html-to-text";
import { Parser } from "htmlparser2";

/** Con más niveles que estos no hay correo de verdad: los boletines más enrevesados no llegan a cien. */
const MAX_DEPTH = 250;

function tooDeep(html: string): boolean {
  let depth = 0;
  const stop = new Error("demasiados niveles");
  const parser = new Parser({
    onopentag: () => {
      if (++depth > MAX_DEPTH) throw stop;
    },
    onclosetag: () => void depth--,
  });
  try {
    parser.end(html);
    return false;
  } catch (err) {
    if (err === stop) return true;
    throw err;
  }
}

/** El texto a secas, sin las etiquetas: para lo que no se puede convertir bien. */
function bareText(html: string): string {
  const { rest } = cutElements(html, "style|script|head");
  let out = "";
  let at = 0;
  while (at < rest.length) {
    const open = rest.indexOf("<", at);
    out += rest.slice(at, open < 0 ? undefined : open);
    if (open < 0) break;
    const close = rest.indexOf(">", open);
    if (close < 0) break;
    out += " ";
    at = close + 1;
  }
  const names: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', amp: "&" };
  return out.replace(/&(nbsp|lt|gt|quot|amp);/g, (_, n: string) => names[n]!).replace(/\s+/g, " ").trim();
}

/**
 * El HTML de un correo, en texto. html-to-text se queda sin pila con miles de etiquetas anidadas: sin esto, un correo así
 * haría fallar la sincronización de su carpeta en cada intento y no entraría ninguno más.
 */
export function toText(html: string, options: HtmlToTextOptions): string {
  try {
    if (!tooDeep(html)) return convert(html, options);
  } catch (err) {
    console.warn(`Un correo no se puede convertir a texto (${(err as Error).message}): se guarda sin formato`);
  }
  return bareText(html);
}

interface Token {
  name: string;
  closes: boolean;
  start: number;
  end: number;
}

/** Las etiquetas de esos nombres, en orden. Las de cierre, enteras; las de apertura, solo hasta el nombre. */
function tokens(html: string, names: string): Token[] {
  const out: Token[] = [];
  const re = new RegExp(`<(/?)(${names})\\b`, "gi");
  const end = /\s*>/y;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1]) {
      end.lastIndex = re.lastIndex;
      if (!end.test(html)) continue;
      re.lastIndex = end.lastIndex;
    }
    out.push({ name: m[2]!.toLowerCase(), closes: !!m[1], start: m.index, end: re.lastIndex });
  }
  return out;
}

/** Quita esos elementos («script|style»), con su contenido, y los devuelve aparte. Los que no se cierran se quedan. */
export function cutElements(html: string, names: string): { rest: string; cut: string[] } {
  const list = tokens(html, names);
  // De atrás adelante: dónde se cierra cada uno.
  const closing = new Map<string, number>();
  const ends = new Array<number>(list.length).fill(-1);
  for (let i = list.length - 1; i >= 0; i--) {
    const t = list[i]!;
    if (t.closes) closing.set(t.name, t.end);
    else ends[i] = closing.get(t.name) ?? -1;
  }
  const cut: string[] = [];
  let rest = "";
  let done = 0;
  list.forEach((t, i) => {
    if (t.closes || ends[i]! < 0 || t.start < done) return;
    rest += html.slice(done, t.start);
    cut.push(html.slice(t.start, ends[i]));
    done = ends[i]!;
  });
  return { rest: rest + html.slice(done), cut };
}

/** Quita las etiquetas de apertura de esos nombres («base|meta»), sin tocar lo que haya después. */
export function cutTags(html: string, names: string): string {
  const re = new RegExp(`<(?:${names})\\b`, "gi");
  let out = "";
  let done = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const close = html.indexOf(">", re.lastIndex);
    if (close < 0) break;
    out += html.slice(done, m.index);
    done = re.lastIndex = close + 1;
  }
  return out + html.slice(done);
}

/** Lo de dentro de <body>, o el HTML entero si no lo lleva. */
export function innerBody(html: string): string {
  const list = tokens(html, "body");
  const open = list.find((t) => !t.closes);
  const start = open ? html.indexOf(">", open.end) + 1 : 0;
  const close = list.findLast((t) => t.closes);
  return start && close && close.start >= start ? html.slice(start, close.start) : html;
}
