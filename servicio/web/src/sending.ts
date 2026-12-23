// Cuánto espera un correo en la bandeja de salida por si se deshace el envío (Ajustes, Envío). En cada dispositivo.

export const UNDO_KEY = "correo.deshacer";

/** Segundos para deshacer un envío; por defecto, 10. */
export function undoSeconds(): number {
  const v = Number(localStorage.getItem(UNDO_KEY) ?? 10);
  return Number.isFinite(v) && v >= 0 ? v : 10;
}
