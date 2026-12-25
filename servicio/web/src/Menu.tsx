// Un botón con su menú. Se cierra al elegir, al pulsar fuera (también dentro del editor, que es un iframe) y con Escape.

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export function MenuButton({ label, text, icon, className, children }: { label: string; text?: string; icon: IconName; className: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(anchor.current?.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)") ?? [])];
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const close = () => setOpen(false);
    const onDown = (e: PointerEvent) => !anchor.current?.contains(e.target as Node) && close();
    // Antes que el Escape de Shell, que vuelve a la lista.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, [open]);
  const onArrows = (e: ReactKeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const list = items();
    list[(list.indexOf(document.activeElement as HTMLButtonElement) + step + list.length) % list.length]?.focus();
  };
  return (
    <div className="menu-anchor" ref={anchor}>
      <button ref={button} type="button" className={className} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>
        {text}
        <Icon name={icon} />
      </button>
      {open && (
        <div className="menu" role="menu" aria-label={label} onKeyDown={onArrows} onClick={(e) => (e.target as Element).closest(".menu-item") && setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon, checked, danger, disabled, note, onClick, children }: { icon: IconName; checked?: boolean; danger?: boolean; disabled?: boolean; note?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={checked} disabled={disabled} className={`menu-item ${danger ? "danger" : ""}`} onClick={onClick}>
      <span className="menu-icon">
        <Icon name={icon} size={18} />
      </span>
      <span className="menu-text">
        {children}
        {note && <small>{note}</small>}
      </span>
      {checked !== undefined && <span className="menu-check">{checked && <Icon name="check" size={18} />}</span>}
    </button>
  );
}
