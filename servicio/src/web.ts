// Utilidades HTTP comunes del servidor.

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function tokenMatches(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return false;
  const header = req.headers.authorization ?? "";
  const given = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export async function readJson(req: IncomingMessage, limit = 30 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "Petición demasiado grande");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "El cuerpo no es JSON válido");
  }
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  csv: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
};

/**
 * Cabeceras de un adjunto. Sin `contentType`, o con uno genérico, el tipo sale de la extensión. Un HTML o un SVG abierto
 * directamente no puede ejecutar nada en este origen; el PDF va sin esa política porque Chrome no lo abre con sandbox (su
 * visor ya aísla lo que lleve dentro).
 */
export function attachmentHeaders(filename: string, contentType: string | null, download: boolean): Record<string, string> {
  const generic = !contentType || /^application\/(octet-stream|x-download|force-download)$/i.test(contentType);
  const type = generic ? (TYPE_BY_EXTENSION[/\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? ""] ?? "application/octet-stream") : contentType;
  return {
    "Content-Type": type,
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "X-Content-Type-Options": "nosniff",
    ...(type.toLowerCase() === "application/pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox" }),
  };
}

export function field(body: unknown, name: string): string {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "string" || !value) throw new HttpError(400, `Falta «${name}»`);
  return value;
}

export function boolField(body: unknown, name: string): boolean {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "boolean") throw new HttpError(400, `Falta «${name}» (true o false)`);
  return value;
}
