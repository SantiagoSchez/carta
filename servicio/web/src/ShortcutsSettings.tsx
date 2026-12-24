// Ajustes › Atajos: ver y cambiar las teclas.

import { useState } from "react";
import { comboLabel, comboOf, DEFAULT_SHORTCUTS, loadShortcuts, saveShortcuts, SHORTCUTS, shortcutProblem, type ShortcutId, type ShortcutMap } from "./shortcuts";

export function ShortcutsSettings() {
  const [map, setMap] = useState(loadShortcuts);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const nameOf = (id: ShortcutId) => SHORTCUTS.find((s) => s.id === id)!.name;

  const save = (next: ShortcutMap) => {
    setMap(next);
    saveShortcuts(next);
  };

  function assign(id: ShortcutId, combo: string) {
    const problem = shortcutProblem(id, combo);
    if (problem) return setMessage({ ok: false, text: problem });
    // Una tecla, una acción: si ya la tenía otra, se queda sin atajo.
    const taken = SHORTCUTS.find((s) => s.id !== id && map[s.id] === combo);
    save({ ...map, [id]: combo, ...(taken ? { [taken.id]: "" } : {}) });
    setRecording(null);
    setMessage(taken ? { ok: true, text: `«${taken.name}» se ha quedado sin atajo: usaba la misma tecla.` } : null);
  }

  return (
    <div className="stack">
      <p className="muted">Pulsa sobre una tecla para cambiarla. No actúan mientras escribes en un campo, salvo la de enviar. Se guardan en este dispositivo.</p>
      {message && (
        <p className={message.ok ? "form-ok" : "form-error"} role="status">
          {message.text}
        </p>
      )}
      <ul className="shortcut-list">
        {SHORTCUTS.map((s) => (
          <li key={s.id}>
            <span className="shortcut-name">{s.name}</span>
            {map[s.id] !== s.key && (
              <button className="link-button" onClick={() => assign(s.id, s.key)} aria-label={`Restablecer el atajo de «${s.name}»`}>
                Restablecer
              </button>
            )}
            {map[s.id] && recording !== s.id && (
              <button className="link-button" onClick={() => save({ ...map, [s.id]: "" })} aria-label={`Quitar el atajo de «${s.name}»`}>
                Quitar
              </button>
            )}
            <button
              className={`shortcut-key ${recording === s.id ? "recording" : ""} ${map[s.id] ? "" : "none"}`}
              aria-label={recording === s.id ? `Pulsa la tecla nueva para «${nameOf(s.id)}»` : `${s.name}: ${comboLabel(map[s.id])}. Cambiar`}
              onClick={() => {
                setMessage(null);
                setRecording(recording === s.id ? null : s.id);
              }}
              onBlur={() => setRecording((r) => (r === s.id ? null : r))}
              onKeyDown={(e) => {
                if (recording !== s.id || e.key === "Tab") return;
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Escape") return setRecording(null);
                const combo = comboOf(e.nativeEvent);
                if (combo && !e.repeat) assign(s.id, combo);
              }}
            >
              {recording === s.id ? "Pulsa una tecla…" : comboLabel(map[s.id])}
            </button>
          </li>
        ))}
      </ul>
      <button className="secondary self-start" disabled={SHORTCUTS.every((s) => map[s.id] === s.key)} onClick={() => (save({ ...DEFAULT_SHORTCUTS }), setMessage(null))}>
        Restablecer todos
      </button>
    </div>
  );
}
