// Enlaces firmados para abrir un adjunto en otra ventana. En el móvil, la app instalada abre los enlaces nuevos en un
// navegador aparte que no lleva la cookie de la sesión: la firma vale por ella, solo para leer ese fichero y un par de horas.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SECRET = randomBytes(32); // de cada arranque: la app pide otra firma cada hora
export const KEY_MS = 2 * 60 * 60_000;
/** Lo único que se puede firmar: un adjunto del editor o una parte de un correo. */
const SIGNABLE = /^\/api\/(uploads\/[^/]+|messages\/[^/]+\/parts\/[^/]+)$/;

const mac = (path: string, expires: number) => createHmac("sha256", SECRET).update(`${expires} ${path}`).digest("base64url");

export function viewKey(path: string, now = Date.now()): string | null {
  if (!SIGNABLE.test(path)) return null;
  const expires = now + KEY_MS;
  return `${expires}.${mac(path, expires)}`;
}

export function viewKeyValid(path: string, key: string | null, now = Date.now()): boolean {
  const [expires, signature] = (key ?? "").split(".");
  if (!expires || !signature || !SIGNABLE.test(path) || !(Number(expires) > now)) return false;
  const given = Buffer.from(signature);
  const good = Buffer.from(mac(path, Number(expires)));
  return given.length === good.length && timingSafeEqual(given, good);
}
