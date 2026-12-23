// Firmas HTML por cuenta: signatures/<cuenta>/new.html para correos nuevos y reply.html para respuestas
// y reenvíos (si falta reply.html, se usa new.html). Se editan en la PWA pegando el HTML de Outlook.
// Las imágenes de la firma se incrustan en el correo como partes cid:, como hace Outlook: las que vienen
// dentro del HTML (data:image/…;base64, lo habitual al copiar de Outlook) y las enlazadas con una ruta relativa
// a la carpeta de la firma (<img src="logo.png">). Las URL http(s) se dejan tal cual.

import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join, normalize, sep } from "node:path";
import { convert } from "html-to-text";

export interface InlineImage {
  cid: string;
  filename: string;
  contentType: string;
  /** Fichero de la carpeta de la firma, o el contenido si la imagen venía dentro del HTML. */
  path?: string;
  content?: Buffer;
}

export interface Signature {
  html: string;
  text: string;
  images: InlineImage[];
}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export function loadSignature(dataDir: string, accountId: string, kind: "new" | "reply"): Signature | null {
  const dir = join(dataDir, "signatures", accountId);
  const file = [join(dir, `${kind}.html`), join(dir, "new.html")].find((f) => existsSync(f));
  if (!file) return null;
  return embedImages(readFileSync(file, "utf8"), dir, accountId);
}

/** Una URL que puede ir tal cual en una CSP: http(s), sin espacios, comas, puntos y coma ni comillas. */
const CSP_SAFE_URL = /^https?:\/\/[^\s;,'"<>]+$/i;

/**
 * Las imágenes enlazadas por URL en las firmas de estas cuentas (de correos nuevos y de respuestas). El editor de la
 * PWA las deja cargar, y solo a ellas: lo demás remoto (lo de un correo citado) sigue bloqueado.
 */
export function signatureImageUrls(dataDir: string, accountIds: string[]): string[] {
  const urls = new Set<string>();
  for (const id of accountIds) {
    for (const kind of ["new", "reply"]) {
      const file = join(dataDir, "signatures", id, `${kind}.html`);
      if (!existsSync(file)) continue;
      for (const m of readFileSync(file, "utf8").matchAll(/<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1/gis)) {
        const src = m[2]!.trim().replace(/&amp;/g, "&");
        if (CSP_SAFE_URL.test(src)) urls.add(src);
      }
    }
  }
  return [...urls];
}

const DATA_URI = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i;

/** Cambia cada imagen incrustable por cid: y devuelve las imágenes que hay que adjuntar. */
export function embedImages(html: string, dir: string, accountId: string): Signature {
  const images: InlineImage[] = [];
  const bySource = new Map<string, string>();
  const add = (key: string, img: Omit<InlineImage, "cid">): string => {
    let cid = bySource.get(key);
    if (!cid) {
      cid = `sig${images.length + 1}.${accountId}@carta`;
      bySource.set(key, cid);
      images.push({ cid, ...img });
    }
    return cid;
  };
  const out = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gis, (whole, pre: string, q: string, src: string) => {
    const data = DATA_URI.exec(src.trim());
    if (data) {
      const contentType = data[1]!.toLowerCase();
      const ext = Object.entries(TYPES).find(([, t]) => t === contentType)?.[0] ?? ".bin";
      const cid = add(src, { filename: `imagen${images.length + 1}${ext}`, contentType, content: Buffer.from(data[2]!, "base64") });
      return `${pre}${q}cid:${cid}${q}`;
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return whole; // http:, https:, cid:…
    const path = normalize(join(dir, decodeURI(src)));
    if (!path.startsWith(normalize(dir) + sep) || !existsSync(path)) {
      throw new Error(`La firma de «${accountId}» enlaza una imagen que no está en su carpeta: ${src}`);
    }
    const cid = add(path, { filename: basename(path), path, contentType: TYPES[extname(path).toLowerCase()] ?? "application/octet-stream" });
    return `${pre}${q}cid:${cid}${q}`;
  });
  return { html: out, text: convert(out, { wordwrap: false, selectors: [{ selector: "img", format: "skip" }] }), images };
}
