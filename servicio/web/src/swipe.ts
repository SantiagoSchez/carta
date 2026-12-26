// Qué hace deslizar una conversación de la lista hacia cada lado, en pantallas táctiles. Se guarda en cada
// dispositivo, como el tema.

import { useEffect, useState } from "react";
import type { IconName } from "./Icon";

export type SwipeAction = "read" | "trash" | "archive" | "flag" | "pin" | "snooze" | "none";

export interface SwipeSettings {
  /** Con el dedo hacia la derecha. */
  right: SwipeAction;
  /** Con el dedo hacia la izquierda. */
  left: SwipeAction;
}

export const SWIPE_ACTIONS: { id: SwipeAction; name: string }[] = [
  { id: "read", name: "Marcar como leído o no leído" },
  { id: "trash", name: "Eliminar" },
  { id: "archive", name: "Archivar" },
  { id: "flag", name: "Marcar o quitar la marca" },
  { id: "pin", name: "Fijar o soltar" },
  { id: "snooze", name: "Posponer" },
  { id: "none", name: "Nada" },
];

const KEY = "correo.deslizar";
const DEFAULTS: SwipeSettings = { right: "read", left: "trash" };
const valid = (a: unknown): a is SwipeAction => SWIPE_ACTIONS.some((x) => x.id === a);

export function loadSwipe(): SwipeSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<SwipeSettings>;
    return { right: valid(s.right) ? s.right : DEFAULTS.right, left: valid(s.left) ? s.left : DEFAULTS.left };
  } catch {
    return DEFAULTS;
  }
}

export function useSwipe(): [SwipeSettings, (s: SwipeSettings) => void] {
  const [settings, setSettings] = useState(loadSwipe);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === KEY && setSettings(loadSwipe());
    addEventListener("storage", onStorage);
    return () => removeEventListener("storage", onStorage);
  }, []);
  const save = (s: SwipeSettings) => {
    setSettings(s);
    localStorage.setItem(KEY, JSON.stringify(s));
  };
  return [settings, save];
}

/** Lo que se ve debajo de la fila mientras se desliza: depende del estado de la conversación. */
export function swipeLook(action: SwipeAction, c: { unread: boolean; flagged: boolean; pinned: boolean }): { label: string; icon: IconName } {
  switch (action) {
    case "read":
      return c.unread ? { label: "Leído", icon: "mail" } : { label: "No leído", icon: "mailUnread" };
    case "trash":
      return { label: "Eliminar", icon: "trash" };
    case "archive":
      return { label: "Archivar", icon: "archive" };
    case "flag":
      return { label: c.flagged ? "Quitar la marca" : "Marcar", icon: "flag" };
    case "pin":
      return { label: c.pinned ? "Soltar" : "Fijar", icon: "pin" };
    case "snooze":
      return { label: "Posponer", icon: "clock" };
    default:
      return { label: "", icon: "close" };
  }
}
