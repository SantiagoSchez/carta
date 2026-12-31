// Las imágenes de los remitentes: la foto de Gravatar de cada dirección o, si no tiene, el logotipo de su dominio, de los iconos
// de DuckDuckGo. Las pide este servidor, nunca el navegador, y solo si están activadas (Ajustes › Privacidad; de fábrica, no).
//
// Lo que sale de aquí: a gravatar.com, el SHA-256 de la dirección; a icons.duckduckgo.com, el dominio principal, sin el
// subdominio, que en un boletín puede ser distinto para cada destinatario. De los proveedores de correo personal no se pide logotipo.
//
// Se guardan en <caché>/avatars, un fichero por consulta: la imagen o, vacío, que no la hay. La fecha del fichero dice cuándo
// caduca. Un fallo de red no se guarda: si había algo, aunque esté caducado, vale.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "tldts";
import { HttpError } from "./web.js";

const DAY_MS = 24 * 3600_000;
const IMAGE_MS = 30 * DAY_MS;
const NONE_MS = 7 * DAY_MS;
const TIMEOUT_MS = 8_000;
export const MAX_IMAGE_BYTES = 512 * 1024;
/** Peticiones a la vez hacia fuera, y cuántas pueden esperar su turno. */
const CONCURRENT = 6;
const MAX_WAITING = 500;
/** Con tantos fallos seguidos de un servicio, se deja de llamar un rato: sin salida a internet, cada avatar esperaría en balde. */
const FAILURES = 3;
const PAUSE_MS = 60_000;
/** Cada cuántas escrituras se mira si la caché se pasa de tamaño. */
const PRUNE_EVERY = 50;

/** Dominios de correo personal: el logotipo sería el del proveedor, no el de quien escribe. */
const PERSONAL = new Set(
  `gmail.com googlemail.com msn.com passport.com ymail.com rocketmail.com icloud.com me.com mac.com privaterelay.appleid.com appleid.com
  proton.me protonmail.com protonmail.ch pm.me aol.com aim.com web.de freenet.de t-online.de mail.com email.com zoho.com zohomail.com zohomail.eu
  mail.ru bk.ru inbox.ru list.ru ya.ru tutanota.com tutanota.de tutamail.com tuta.com tuta.io keemail.me fastmail.com fastmail.fm hey.com hushmail.com
  mailbox.org posteo.de posteo.net disroot.org riseup.net duck.com qq.com foxmail.com 163.com 126.com yeah.net sina.com naver.com daum.net hanmail.net
  libero.it virgilio.it tiscali.it alice.it tin.it orange.fr wanadoo.fr free.fr laposte.net sfr.fr neuf.fr bbox.fr orange.es wanadoo.es
  telefonica.net movistar.es terra.es terra.com ono.com ya.com jazztel.es eresmas.com sapo.pt uol.com.br bol.com.br terra.com.br comcast.net verizon.net
  att.net sbcglobal.net bellsouth.net cox.net btinternet.com sky.com virginmedia.com ntlworld.com talktalk.net rediffmail.com`.split(/\s+/),
);
/** Los que tienen un dominio por país (hotmail.es, yahoo.co.uk…). */
const PERSONAL_NAMES = new Set(["hotmail", "outlook", "live", "yahoo", "gmx", "yandex"]);

export interface Avatar {
  kind: "photo" | "logo";
  type: string;
  data: Buffer;
  /** Gravatar no ha respondido: puede que haya una foto. */
  provisional: boolean;
}

interface Source {
  name: string;
  url: (id: string) => string;
  failures: number;
  pausedUntil: number;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** El dominio del que pedir el logotipo de una dirección, o null si es de correo personal o no es un dominio de internet. */
export function logoDomain(address: string): string | null {
  const { domain, domainWithoutSuffix, isIcann, isPrivate, publicSuffix } = parse(address.slice(address.lastIndexOf("@") + 1).toLowerCase(), { allowPrivateDomains: true });
  // Los nombres de una red local no se cuentan a nadie. «.example» es el de los ejemplos y los tests.
  if (!domain || !(isIcann || isPrivate || publicSuffix === "example")) return null;
  return PERSONAL.has(domain) || PERSONAL_NAMES.has(domainWithoutSuffix ?? "") ? null : domain;
}

/** El tipo de una imagen de mapa de bits, por sus primeros bytes; null si no lo es (un SVG o un HTML, por ejemplo). */
export function imageType(b: Buffer): string | null {
  const text = (from: number, to: number) => b.toString("latin1", from, to);
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (text(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (/^GIF8[79]a/.test(text(0, 6))) return "image/gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (b.length > 22 && text(0, 4) === "\0\0\x01\0" && b.readUInt16LE(4) > 0) return "image/x-icon";
  return null;
}

export class Avatars {
  private readonly fetchFn: typeof fetch;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly gravatar: Source = { name: "gravatar", url: (hash) => `https://gravatar.com/avatar/${hash}?s=128&d=404&r=g`, failures: 0, pausedUntil: 0 };
  private readonly duckduckgo: Source = { name: "logo", url: (domain) => `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`, failures: 0, pausedUntil: 0 };
  private readonly pending = new Map<string, Promise<Buffer>>();
  private readonly waiting: (() => void)[] = [];
  private active = 0;
  private writes = 0;

  constructor(
    private readonly dir: string,
    private readonly enabled: () => boolean,
    opts: { fetchFn?: typeof fetch; maxBytes?: number; maxFiles?: number } = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.maxBytes = opts.maxBytes ?? 50 * 1024 * 1024;
    this.maxFiles = opts.maxFiles ?? 10_000;
  }

  /** La imagen de una dirección ya validada; null si no tiene. Si no se ha podido saber, falla con un 503. */
  async find(address: string, now = Date.now()): Promise<Avatar | null> {
    if (!this.enabled()) return null;
    const addr = address.trim().toLowerCase();
    const photo = await this.lookup(this.gravatar, sha256(addr), now);
    if (photo?.length) return { kind: "photo", type: imageType(photo)!, data: photo, provisional: false };
    const domain = logoDomain(addr);
    const logo = domain ? await this.lookup(this.duckduckgo, domain, now) : Buffer.alloc(0);
    if (logo?.length) return { kind: "logo", type: imageType(logo)!, data: logo, provisional: !photo };
    if (!photo || !logo) throw new HttpError(503, "No se ha podido buscar la imagen");
    return null;
  }

  /** Los bytes de la imagen, vacío si no la hay, o null si no se ha podido saber. */
  private async lookup(source: Source, id: string, now: number): Promise<Buffer | null> {
    const path = join(this.dir, `${source.name}-${sha256(id)}`);
    const saved = await this.read(path);
    if (saved && now - saved.at < (saved.data.length ? IMAGE_MS : NONE_MS)) return saved.data;
    let request = this.pending.get(path);
    if (!request) {
      request = this.request(source, id, path).finally(() => this.pending.delete(path));
      this.pending.set(path, request);
    }
    return request.catch(() => saved?.data ?? null);
  }

  private async read(path: string): Promise<{ data: Buffer; at: number } | null> {
    try {
      const [data, info] = await Promise.all([readFile(path), stat(path)]);
      return data.length && !imageType(data) ? null : { data, at: info.mtimeMs };
    } catch {
      return null;
    }
  }

  private async request(source: Source, id: string, path: string): Promise<Buffer> {
    await this.turn();
    let data: Buffer;
    try {
      // Se mira ahora, que toca: puede haber cambiado mientras esperaba.
      if (!this.enabled()) throw new Error("Las imágenes de los remitentes están desactivadas");
      if (Date.now() < source.pausedUntil) throw new Error("En pausa");
      try {
        data = await this.download(source.url(id));
        source.failures = 0;
      } catch (err) {
        if (++source.failures >= FAILURES) {
          source.failures = 0;
          source.pausedUntil = Date.now() + PAUSE_MS;
          console.warn(`No se pueden pedir imágenes de remitentes a ${new URL(source.url("x")).hostname}: ${(err as Error).message}`);
        }
        throw err;
      }
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
    await this.write(path, data).catch((err: Error) => console.warn(`No se puede guardar la imagen de un remitente: ${err.message}`));
    return data;
  }

  private async turn(): Promise<void> {
    if (this.active >= CONCURRENT) {
      if (this.waiting.length >= MAX_WAITING) throw new Error("Demasiadas imágenes a la vez");
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active++;
  }

  /** La imagen, o vacío si el servicio dice que no hay o lo que da no sirve. Cualquier otra respuesta es un fallo. */
  private async download(url: string): Promise<Buffer> {
    const none = Buffer.alloc(0);
    // Ninguno de los dos redirige: si algún día lo hacen, es un fallo, no una visita a otro servidor.
    const res = await this.fetchFn(url, { redirect: "error", headers: { Accept: "image/*", "User-Agent": "carta" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status !== 200 || Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
      await res.body?.cancel();
      // Con el 404, DuckDuckGo manda una flecha genérica: no es de nadie.
      if (res.status !== 200 && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      return none;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) return none;
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    return imageType(data) ? data : none;
  }

  private async write(path: string, data: Buffer): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(`${path}.tmp`, data);
    await rename(`${path}.tmp`, path);
    if (this.writes++ % PRUNE_EVERY === 0) await this.prune();
  }

  /** Quita lo más antiguo hasta que la caché cabe en su tope. */
  async prune(): Promise<void> {
    const files: { path: string; size: number; at: number }[] = [];
    for (const name of await readdir(this.dir)) {
      const path = join(this.dir, name);
      const info = await stat(path).catch(() => null);
      if (info) files.push({ path, size: info.size, at: info.mtimeMs });
    }
    files.sort((a, b) => a.at - b.at);
    let total = files.reduce((n, f) => n + f.size, 0);
    let count = files.length;
    for (const f of files) {
      if (total <= this.maxBytes && count <= this.maxFiles) break;
      await unlink(f.path).catch(() => undefined);
      total -= f.size;
      count--;
    }
  }
}
