// El cuerpo de los borradores que escribe un agente, de Markdown a HTML con la forma del de Outlook.

import MarkdownIt, { type RendererRule, type Token } from "markdown-it";
import type { Account } from "./config.js";
import { toText } from "./html.js";

export type Font = Account["font"];

/** Lo que admite el parámetro body de save_draft, para la descripción de la herramienta. */
export const MARKDOWN_DOC =
  "**negrita**, *cursiva*, ~~tachado~~, [enlaces](https://…), listas con «- » o «1. » (anidadas, sangrando), «# » títulos, " +
  "«> » citas, `código`, bloques entre ```, tablas con | y color con [texto]{color=red}, [texto]{background=yellow} o los dos " +
  "([texto]{color=#c00000 background=yellow}; nombres de CSS en inglés o #rrggbb)";

/**
 * Sin HTML ni imágenes, y sin lo que cambiaría un texto escrito sin pensar en Markdown: el código por sangría, los títulos
 * subrayados, las definiciones de enlaces y las entidades. Tampoco la raya: el editor de la PWA toma el primer <hr> por el
 * principio de la cita. De las direcciones sueltas, solo se enlazan las que llevan protocolo («notas.md» no es una web).
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).disable(["code", "lheading", "hr", "reference", "image", "entity"]);
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const COLORS = /\{((?:color|background)=(?:#[0-9a-f]{6}|#[0-9a-f]{3}|[a-z]+)(?: +(?:color|background)=(?:#[0-9a-f]{6}|#[0-9a-f]{3}|[a-z]+))?)\}/iy;

// Markdown no tiene colores: [texto]{color=red}, como los atributos de Pandoc. Solo pasan nombres y #rrggbb, no otro CSS.
md.inline.ruler.before("link", "color", (state, silent) => {
  if (state.src[state.pos] !== "[") return false;
  const start = state.pos + 1;
  const end = state.md.helpers.parseLinkLabel(state, state.pos);
  if (end < 0) return false;
  COLORS.lastIndex = end + 1;
  const found = COLORS.exec(state.src);
  if (!found) return false;
  const after = COLORS.lastIndex;
  if (!silent) {
    const css = found[1]!.toLowerCase().split(/ +/).map((a) => `${a.replace("background=", "background-color: ").replace("color=", "color: ")};`);
    const max = state.posMax;
    state.pos = start;
    state.posMax = end;
    state.push("color_open", "span", 1).attrSet("style", css.join(" "));
    state.md.inline.tokenize(state);
    state.push("color_close", "span", -1);
    state.posMax = max;
  }
  state.pos = after;
  return true;
});

const MONO = "font-family: Consolas, 'Courier New', monospace;";
const HEADING_SCALE: Record<string, number> = { h1: 1.5, h2: 1.25, h3: 1.1 };

// Etiquetas que Outlook entiende y que su editor sigue usando al retocar el borrador.
const RULES: Record<string, RendererRule> = {
  strong_open: () => "<b>",
  strong_close: () => "</b>",
  em_open: () => "<i>",
  em_close: () => "</i>",
  code_inline: (tokens, i) => `<code style="${MONO}">${md.utils.escapeHtml(tokens[i]!.content)}</code>`,
};
Object.assign(md.renderer.rules, RULES);

export function fontStyle(font: Font): string {
  return `font-family: ${font.family.replace(/["<>]/g, "")}; font-size: ${font.size.replace(/["<>;]/g, "")}; color: rgb(0, 0, 0);`;
}

function scaled(font: Font, factor: number): Font {
  return { ...font, size: font.size.replace(/^[\d.]+/, (n) => String(Math.round(Number(n) * factor * 10) / 10)) };
}

/**
 * Cada línea en su <div> con la fuente y un <div><br></div> por línea en blanco, como el Outlook nuevo: un texto sin
 * formato sale igual que con textToHtml. El espacio entre bloques es el de las líneas en blanco que haya escritas.
 */
export function markdownToHtml(source: string, font: Font): string {
  const style = fontStyle(font);
  const text = source.replace(/\r\n?/g, "\n").trim();
  const lines = text.split("\n");
  const tokens = md.parse(text, {});
  const out: string[] = [];
  const inline = (children: Token[]) => md.renderer.render(children, md.options, {});

  tokens.forEach((t, i) => {
    const prev = tokens[i - 1];
    const opensBlock = t.nesting >= 0 && t.block && t.map && !/^(inline|list_item|thead|tbody|tr|th|td)/.test(t.type);
    // El primer bloque de una lista o de una cita no lleva espacio delante.
    if (opensBlock && prev && prev.nesting !== 1) {
      for (let l = t.map![0] - 1; l >= 0 && /^[\s>]*$/.test(lines[l]!); l--) out.push(`<div style="${style}"><br></div>\n`);
    }

    switch (t.type) {
      case "inline": {
        const children = t.children ?? [];
        if (prev?.type !== "paragraph_open" || prev.hidden) {
          out.push(inline(children));
          break;
        }
        // Un salto dentro de una negrita o de un enlace se queda en <br>: ahí no se puede partir el <div>.
        const parts: Token[][] = [[]];
        for (const c of children) {
          if ((c.type === "softbreak" || c.type === "hardbreak") && c.level === 0) parts.push([]);
          else parts.at(-1)!.push(c);
        }
        out.push(parts.map((p) => `<div style="${style}">${inline(p)}</div>`).join("\n"));
        break;
      }
      case "paragraph_open":
        break;
      case "paragraph_close":
        if (!t.hidden) out.push("\n");
        break;
      case "heading_open":
        out.push(`<${t.tag} style="margin: 0; ${fontStyle(scaled(font, HEADING_SCALE[t.tag] ?? 1))} font-weight: bold;">`);
        break;
      case "bullet_list_open":
        out.push('<ul style="margin-top: 0; margin-bottom: 0;">\n');
        break;
      case "ordered_list_open": {
        const start = t.attrGet("start");
        out.push(`<ol${start ? ` start="${start}"` : ""} style="margin-top: 0; margin-bottom: 0;">\n`);
        break;
      }
      case "list_item_open":
        out.push(`<li style="${style}">`);
        break;
      case "blockquote_open":
        out.push('<blockquote style="margin: 0 0 0 0.8em; padding-left: 0.8em; border-left: 2px solid #c8c8c8;">\n');
        break;
      case "table_open":
        out.push('<table style="border-collapse: collapse;">\n');
        break;
      case "th_open":
      case "td_open": {
        const align = t.attrGet("style") ?? "text-align:left";
        out.push(`<${t.tag} style="${style} border: 1px solid #c8c8c8; padding: 4px 8px; ${align};">`);
        break;
      }
      case "fence":
        out.push(`<pre style="${style} ${MONO} margin: 0; white-space: pre-wrap;">${md.utils.escapeHtml(t.content.replace(/\n$/, ""))}</pre>\n`);
        break;
      default:
        out.push(`<${t.nesting < 0 ? "/" : ""}${t.tag}>${t.nesting < 0 ? "\n" : ""}`);
    }
  });
  return out.join("").trim();
}

/** La versión en texto del mismo cuerpo, sin las marcas de Markdown. */
export function markdownToText(source: string, font: Font): string {
  const heading = { options: { uppercase: false, leadingLineBreaks: 1, trailingLineBreaks: 1 } };
  // En texto, la línea en blanco es un salto: el <div> añadiría los suyos.
  const html = markdownToHtml(source, font).replace(/<div [^>]*><br><\/div>/g, "<br>");
  const tight = { options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } };
  return toText(html, {
    wordwrap: false,
    selectors: [
      ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, ...heading })),
      { selector: "a", options: { hideLinkHrefIfSameAsText: true, linkBrackets: ["(", ")"] } },
      { selector: "ul", options: { itemPrefix: "- ", leadingLineBreaks: 1, trailingLineBreaks: 1 } },
      ...["ol", "blockquote", "pre"].map((selector) => ({ selector, ...tight })),
      { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false, leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    ],
  }).trim();
}
