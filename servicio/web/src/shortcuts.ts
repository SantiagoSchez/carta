// Atajos de teclado, al estilo de Gmail. Se cambian en Ajustes › Atajos y se guardan en cada dispositivo, como los gestos.
//
// Una tecla se escribe como lo que produce («#», no «AltGr+3»), para que valga en cualquier distribución del teclado, con
// Ctrl+, Alt+ y Mayús+ delante si hacen falta. En un Mac, Cmd cuenta como Ctrl.

export type ShortcutId = "compose" | "next" | "prev" | "reply" | "replyAll" | "forward" | "trash" | "archive" | "snooze" | "move" | "select" | "back" | "search" | "send";

export const SHORTCUTS: { id: ShortcutId; name: string; key: string }[] = [
  { id: "compose", name: "Correo nuevo", key: "c" },
  { id: "next", name: "Conversación siguiente", key: "j" },
  { id: "prev", name: "Conversación anterior", key: "k" },
  { id: "reply", name: "Responder", key: "r" },
  { id: "replyAll", name: "Responder a todos", key: "a" },
  { id: "forward", name: "Reenviar", key: "f" },
  { id: "trash", name: "Eliminar", key: "#" },
  { id: "archive", name: "Archivar", key: "e" },
  { id: "snooze", name: "Posponer", key: "b" },
  { id: "move", name: "Mover a una carpeta", key: "v" },
  { id: "select", name: "Seleccionar la conversación", key: "x" },
  { id: "back", name: "Volver a la lista", key: "u" },
  { id: "search", name: "Buscar", key: "/" },
  { id: "send", name: "Enviar, desde el asunto o el cuerpo", key: "Ctrl+Enter" },
];

export type ShortcutMap = Record<ShortcutId, string>;

const KEY = "correo.atajos";
export const DEFAULT_SHORTCUTS = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s.key])) as ShortcutMap;

/** Los atajos de este dispositivo; "" es un atajo quitado. */
export function loadShortcuts(): ShortcutMap {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(SHORTCUTS.map((s) => [s.id, typeof saved[s.id] === "string" ? saved[s.id] : s.key])) as ShortcutMap;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

/** Guarda solo lo que cambia respecto a los de por defecto. */
export function saveShortcuts(map: ShortcutMap): void {
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(SHORTCUTS.filter((s) => map[s.id] !== s.key).map((s) => [s.id, map[s.id]]))));
}

type KeyLike = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & { getModifierState?: (k: string) => boolean };

/** La combinación pulsada («c», «#», «Ctrl+Enter»), o null si solo es un modificador o una tecla muerta. */
export function comboOf(e: KeyLike): string | null {
  const { key } = e;
  if (!key || ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Dead", "Process", "Unidentified"].includes(key)) return null;
  const ctrl = e.ctrlKey || e.metaKey;
  const letter = /^\p{L}$/u.test(key);
  const symbol = key.length === 1 && !letter && key !== " ";
  // AltGr llega como AltGraph (Linux), Ctrl+Alt (Windows) u Option (Mac): si ha dado un símbolo, cuenta el símbolo.
  const altGr = symbol && (!!e.getModifierState?.("AltGraph") || (ctrl && e.altKey) || (!ctrl && e.altKey && !/\d/.test(key)));
  const mods = altGr ? "" : `${ctrl ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}`;
  // Mayús solo se nombra cuando no está ya en lo que produce la tecla; con las letras sí, para no confundirla con Bloq Mayús.
  const shift = e.shiftKey && !symbol ? "Mayús+" : "";
  return `${mods}${shift}${letter ? key.toLowerCase() : key === " " ? "Espacio" : key}`;
}

/** El atajo que corresponde a la tecla, entre los que se pueden usar ahí. */
export function shortcutFor(e: KeyLike, map: ShortcutMap, among: (id: ShortcutId) => boolean): ShortcutId | null {
  const combo = comboOf(e);
  if (!combo) return null;
  return SHORTCUTS.find((s) => among(s.id) && map[s.id] === combo)?.id ?? null;
}

/** Por qué no se puede usar esa combinación para esa acción, o null si vale. */
export function shortcutProblem(id: ShortcutId, combo: string): string | null {
  const modified = /^(Ctrl|Alt)\+/.test(combo);
  if (id === "send" && !modified) return "Para enviar hace falta Ctrl o Alt: sin ellos, la tecla escribe en el correo.";
  if (!modified && /^(Mayús\+)?(Enter|Tab|Espacio|Escape|Arrow\w+)$/.test(combo)) return "Esa tecla ya sirve para moverse por la app.";
  return null;
}

const NAMES: Record<string, string> = { Enter: "Intro", Delete: "Supr", Backspace: "Retroceso", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Insert: "Insert", Home: "Inicio", End: "Fin", PageUp: "Re Pág", PageDown: "Av Pág" };

/** Cómo se enseña: «Ctrl + Intro», «C», «#». */
export function comboLabel(combo: string): string {
  if (!combo) return "Sin atajo";
  const m = /^((?:(?:Ctrl|Alt|Mayús)\+)*)(.+)$/.exec(combo)!;
  const key = NAMES[m[2]!] ?? (m[2]!.length === 1 ? m[2]!.toUpperCase() : m[2]!);
  return [...m[1]!.split("+").filter(Boolean), key].join(" + ");
}

/** Pasa a la app las teclas pulsadas dentro del iframe de un correo, que si no se quedan en él. */
export function forwardKeys(doc: Document, frame: HTMLElement): void {
  doc.addEventListener("keydown", (e) => {
    if ((e.target as Element | null)?.closest?.("input, textarea, select")) return;
    const { key, code, ctrlKey, altKey, shiftKey, metaKey, repeat } = e;
    const copy = new KeyboardEvent("keydown", { key, code, ctrlKey, altKey, shiftKey, metaKey, repeat, modifierAltGraph: e.getModifierState("AltGraph"), bubbles: true, cancelable: true });
    if (!frame.dispatchEvent(copy)) e.preventDefault();
  });
}
