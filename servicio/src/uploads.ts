// Subidas temporales de adjuntos, para que Claude adjunte un fichero de su máquina sin pasar su contenido por el
// modelo: pide una dirección de un solo uso (prepare_attachment_upload), sube el fichero con curl y pasa el
// upload_id a save_draft. La dirección no lleva el token del MCP: vale la propia dirección, imposible de adivinar,
// una sola vez y durante una hora. Los ficheros se guardan en <cache>/uploads y se borran a las 24 horas.
// Al revés, para bajar un adjunto de un correo (get_attachment del MCP): se deja aquí y se da una dirección de descarga
// (GET /download/:id) que vale una hora.

import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";

export const MAX_UPLOAD = 30 * 1024 * 1024; // el proxy tiene que admitir lo mismo (README, «Pon el proxy delante»)
const UPLOAD_WINDOW = 60 * 60_000;
const KEEP = 24 * 60 * 60_000;

interface Meta {
  filename: string;
  created: number;
  size: number | null;
  /** Se ofrece para bajarlo (get_attachment), con este tipo. */
  download?: { contentType: string };
}

export interface Upload {
  id: string;
  filename: string;
  path: string;
  size: number;
}

export class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9_-]{32}$/;

export class Uploads {
  readonly dir: string;

  constructor(cacheDir: string) {
    this.dir = join(cacheDir, "uploads");
  }

  private paths(id: string) {
    if (!ID.test(id)) throw new UploadError(404, "No existe esa subida");
    return { meta: join(this.dir, `${id}.json`), bin: join(this.dir, `${id}.bin`), part: join(this.dir, `${id}.part`) };
  }

  private readMeta(id: string): Meta {
    const { meta } = this.paths(id);
    if (!existsSync(meta)) throw new UploadError(404, "No existe esa subida (o ya caducó)");
    return JSON.parse(readFileSync(meta, "utf8")) as Meta;
  }

  /** Reserva una subida y devuelve su identificador. */
  create(filename: string): { id: string; expiresAt: Date } {
    const clean = basename(filename.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").trim();
    if (!clean) throw new UploadError(400, "Falta el nombre del fichero");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.cleanup();
    const id = randomBytes(24).toString("base64url");
    const meta: Meta = { filename: clean, created: Date.now(), size: null };
    writeFileSync(this.paths(id).meta, JSON.stringify(meta), { mode: 0o600 });
    return { id, expiresAt: new Date(meta.created + UPLOAD_WINDOW) };
  }

  /** Recibe el fichero de una subida reservada, una sola vez. */
  async receive(id: string, req: IncomingMessage): Promise<Upload> {
    const meta = this.readMeta(id);
    const { meta: metaPath, bin, part } = this.paths(id);
    if (meta.size !== null || existsSync(bin)) throw new UploadError(409, "Esa dirección de subida ya se usó");
    if (Date.now() - meta.created > UPLOAD_WINDOW) throw new UploadError(410, "La dirección de subida ha caducado");
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_UPLOAD) throw new UploadError(413, `El fichero pasa de ${MAX_UPLOAD / 1024 / 1024} MB`);
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_UPLOAD) req.destroy(new UploadError(413, `El fichero pasa de ${MAX_UPLOAD / 1024 / 1024} MB`));
    });
    try {
      await pipeline(req, createWriteStream(part, { mode: 0o600 }));
    } catch (err) {
      rmSync(part, { force: true });
      throw err instanceof UploadError ? err : new UploadError(400, `La subida se ha cortado: ${(err as Error).message}`);
    }
    if (size === 0) {
      rmSync(part, { force: true });
      throw new UploadError(400, "El fichero está vacío");
    }
    renameSync(part, bin);
    writeFileSync(metaPath, JSON.stringify({ ...meta, size }), { mode: 0o600 });
    return { id, filename: meta.filename, path: bin, size };
  }

  /** Guarda un contenido que ya está en el servidor (los adjuntos de un borrador que se abre en la PWA). */
  put(filename: string, content: Buffer): Upload {
    const { id } = this.create(filename);
    const { meta: metaPath, bin } = this.paths(id);
    const meta = this.readMeta(id);
    writeFileSync(bin, content, { mode: 0o600 });
    writeFileSync(metaPath, JSON.stringify({ ...meta, size: content.length }), { mode: 0o600 });
    return { id, filename: meta.filename, path: bin, size: content.length };
  }

  /** Deja un contenido para bajarlo con GET /download/:id durante una hora. */
  offer(filename: string, content: Buffer, contentType: string): { id: string; expiresAt: Date } {
    const up = this.put(filename, content);
    const { meta: metaPath } = this.paths(up.id);
    const meta = this.readMeta(up.id);
    writeFileSync(metaPath, JSON.stringify({ ...meta, download: { contentType } }), { mode: 0o600 });
    return { id: up.id, expiresAt: new Date(meta.created + UPLOAD_WINDOW) };
  }

  /** Lo que se ofreció para bajar, mientras vale su dirección. */
  download(id: string, now = Date.now()): Upload & { contentType: string } {
    let meta: Meta;
    try {
      meta = this.readMeta(id);
    } catch {
      throw new UploadError(404, "No existe esa descarga (o ya caducó): pide otra con get_attachment");
    }
    const { bin } = this.paths(id);
    if (!meta.download || meta.size === null || !existsSync(bin)) throw new UploadError(404, "No existe esa descarga");
    if (now - meta.created > UPLOAD_WINDOW) throw new UploadError(410, "La dirección de descarga ha caducado: pide otra con get_attachment");
    return { id, filename: meta.filename, path: bin, size: meta.size, contentType: meta.download.contentType };
  }

  /** Una subida ya recibida, para adjuntarla. */
  get(id: string): Upload {
    const meta = this.readMeta(id);
    const { bin } = this.paths(id);
    if (meta.size === null || !existsSync(bin)) {
      throw new UploadError(409, "El fichero aún no se ha subido: súbelo con el comando de prepare_attachment_upload");
    }
    return { id, filename: meta.filename, path: bin, size: meta.size };
  }

  /** Borra las subidas de hace más de 24 horas y las reservas que no se llegaron a usar. */
  cleanup(now = Date.now()): void {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const file = join(this.dir, name);
      try {
        if (now - statSync(file).mtimeMs > KEEP) rmSync(file, { force: true });
      } catch {
        // otra limpieza se adelantó
      }
    }
  }
}
