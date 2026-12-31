// Las imágenes de los remitentes que da el servidor (/api/avatars). De cada dirección se pide una sola vez, aunque salga en
// muchas filas, y pocas a la vez: por HTTP/1.1 el navegador tiene seis conexiones, y los correos van antes.

export interface SenderImage {
  url: string;
  kind: "photo" | "logo";
}

const CONCURRENT = 3;
/** Cuándo se vuelve a intentar si el servidor no ha podido saber si la hay. */
const RETRY_MS = 5 * 60_000;

const known = new Map<string, SenderImage | null>();
const asked = new Set<string>();
const retryAt = new Map<string, number>();
const queue: string[] = [];
const listeners = new Set<() => void>();
let active = 0;
let enabled = false;

const notify = () => {
  for (const fn of [...listeners]) fn();
};

/** Si se enseñan (Ajustes › Privacidad). */
export function enableSenderImages(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  notify();
}

/** La imagen de una dirección; null si no tiene o están desactivadas, y undefined si aún no se sabe. */
export const senderImage = (address: string) => (enabled ? known.get(address) : null);

export function onSenderImage(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function askSenderImage(address: string): void {
  if (!enabled || known.has(address) || asked.has(address) || Date.now() < (retryAt.get(address) ?? 0)) return;
  asked.add(address);
  queue.push(address);
  next();
}

function next(): void {
  while (active < CONCURRENT && queue.length) {
    // La última, que es la que se está viendo.
    const address = queue.pop()!;
    active++;
    void load(address)
      .then(
        (image) => {
          known.set(address, image);
          notify();
        },
        () => retryAt.set(address, Date.now() + RETRY_MS),
      )
      .finally(() => {
        asked.delete(address);
        active--;
        next();
      });
  }
}

async function load(address: string): Promise<SenderImage | null> {
  const res = await fetch(`/api/avatars/${encodeURIComponent(address)}`, { credentials: "same-origin" });
  // 400: no es una dirección de internet, y no lo va a ser.
  if (res.status === 204 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Error ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  // Ya descodificada, sustituye a las iniciales de golpe; si está rota, se quedan ellas.
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
  return { url, kind: res.headers.get("X-Avatar-Kind") === "photo" ? "photo" : "logo" };
}
