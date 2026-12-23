// Un campo de direcciones (Para, CC, CCO): cada dirección es una pastilla, y al escribir se sugieren las personas
// de la copia local. Intro, coma, punto y coma o Tab cierran la dirección; Retroceso con el campo vacío quita la última.

import { useEffect, useId, useRef, useState } from "react";
import { api } from "./api";
import { Icon } from "./Icon";

interface Contact {
  name: string;
  address: string;
}

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

/** «"Ana" <ana@x.es>» o «ana@x.es» → nombre y dirección. */
export function splitAddress(value: string): Contact {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  return m ? { name: m[1]!.trim(), address: m[2]!.trim() } : { name: "", address: value.trim() };
}

function format(c: Contact): string {
  return c.name ? `"${c.name.replace(/"/g, "'")}" <${c.address}>` : c.address;
}

export function validAddress(value: string): boolean {
  return EMAIL.test(splitAddress(value).address);
}

/** Varias direcciones pegadas de una vez: separadas por comas, punto y coma o saltos de línea (respetando las comillas). */
function splitList(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && /[,;\n]/.test(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function AddressField({ label, value, onChange, autoFocus, extra }: { label: string; value: string[]; onChange: (v: string[]) => void; autoFocus?: boolean; extra?: React.ReactNode }) {
  const [text, setText] = useState("");
  const [options, setOptions] = useState<Contact[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const inputId = useId();

  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      api<{ contacts: Contact[] }>(`/api/contacts?q=${encodeURIComponent(q)}&limit=8`).then(
        (r) => {
          if (cancelled) return;
          const taken = new Set(value.map((v) => splitAddress(v).address.toLowerCase()));
          setOptions(r.contacts.filter((c) => !taken.has(c.address)));
          setActive(0);
        },
        () => undefined,
      );
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [text, value]);

  const add = (items: string[]) => {
    // Lo escrito o pegado de golpe puede traer varias, o una coma al final.
    const fresh = items.flatMap(splitList).map((s) => s.trim()).filter(Boolean);
    if (!fresh.length) return;
    const seen = new Set(value.map((v) => splitAddress(v).address.toLowerCase()));
    onChange([...value, ...fresh.filter((v) => !seen.has(splitAddress(v).address.toLowerCase()))]);
    setText("");
    setOptions([]);
  };
  const pick = (c: Contact) => {
    add([format(c)]);
    input.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
    } else if (e.key === "Tab" && !e.shiftKey && (options.length || text.trim())) {
      // Tab se queda con la sugerencia (o con lo escrito) y deja seguir al campo siguiente.
      add([options.length ? format(options[active]!) : text]);
    } else if (e.key === "Enter") {
      if (options.length) {
        e.preventDefault();
        pick(options[active]!);
      } else if (text.trim()) {
        e.preventDefault();
        add([text]);
      }
    } else if (e.key === "," || e.key === ";") {
      if (text.trim()) {
        e.preventDefault();
        add([text]);
      }
    } else if (e.key === "Backspace" && !text && value.length) {
      onChange(value.slice(0, -1));
    } else if (e.key === "Escape" && options.length) {
      e.stopPropagation();
      setOptions([]);
    }
  };

  return (
    <div className="address-field" onClick={() => input.current?.focus()}>
      <label htmlFor={inputId}>{label}</label>
      <div className="address-chips">
        {value.map((v, i) => {
          const c = splitAddress(v);
          const ok = EMAIL.test(c.address);
          return (
            <span key={`${v}-${i}`} className={`address-chip ${ok ? "" : "invalid"}`} data-tooltip={ok ? c.address : `«${c.address}» no es una dirección de correo`}>
              {c.name || c.address}
              <button
                type="button"
                aria-label={`Quitar ${c.name || c.address}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(value.filter((_, j) => j !== i));
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          );
        })}
        <input
          id={inputId}
          ref={input}
          value={text}
          autoFocus={autoFocus}
          autoComplete="off"
          inputMode="email"
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-activedescendant={options.length ? `${listId}-${active}` : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[,;\n]/.test(pasted)) {
              e.preventDefault();
              add(splitList(text + pasted));
            }
          }}
          onBlur={() => {
            // Lo escrito sin cerrar se queda como dirección al salir del campo (si no se ha ido a elegir una sugerencia).
            setTimeout(() => {
              if (document.activeElement !== input.current && input.current?.value.trim()) add([input.current.value]);
              setOptions([]);
            }, 150);
          }}
        />
      </div>
      {extra}
      {options.length > 0 && (
        <ul className="address-options" role="listbox" id={listId}>
          {options.map((c, i) => (
            <li
              key={c.address}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(c);
              }}
            >
              <span className="option-name">{c.name || c.address}</span>
              {c.name && <span className="option-address">{c.address}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
