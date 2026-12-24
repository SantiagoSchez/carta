// Mover una conversación a otra carpeta de su cuenta, y crear y borrar carpetas. En Gmail, las carpetas son etiquetas.

import { useEffect, useRef, useState } from "react";
import { api, type MailboxAccount } from "./api";
import { Icon } from "./Icon";
import { accountLabel, destinations } from "./names";

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function createFolder(account: string, name: string, parent?: string): Promise<string> {
  return (await api<{ path: string }>("/api/folders", { method: "POST", body: { account, name, parent } })).path;
}

interface MoveProps {
  account: MailboxAccount;
  /** La carpeta o etiqueta en la que está: no se ofrece. */
  current?: string;
  onClose: () => void;
  onPick: (to: { path: string; name: string }) => void;
  onCreated: () => void;
}

export function MoveDialog({ account, current, onClose, onPick, onCreated }: MoveProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const words = fold(query).split(/\s+/).filter(Boolean);
  const all = destinations(account);
  const found = all.filter((d) => d.path !== current && words.every((w) => fold(d.name).includes(w)));
  const name = query.trim();
  const canCreate = !!name && !all.some((d) => fold(d.name) === fold(name));
  const count = found.length + (canCreate ? 1 : 0);
  const index = Math.min(active, Math.max(count - 1, 0));

  useEffect(() => {
    ref.current?.querySelector(`#mover-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  async function choose(i: number) {
    if (busy) return;
    const target = found[i];
    if (target) return onPick(target);
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    try {
      const path = await createFolder(account.id, name);
      onCreated();
      onPick({ path, name });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="twb-dialog move-dialog" onClose={onClose} aria-labelledby="move-title" onClick={(e) => e.target === ref.current && ref.current.close()}>
      <div className="stack small">
        <div className="twb-head">
          <h2 id="move-title">Mover a…</h2>
          <p className="muted twb-subject">{accountLabel(account)}</p>
        </div>
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="mover-lista"
          aria-activedescendant={count ? `mover-${index}` : undefined}
          aria-label={account.gmail ? "Buscar o crear una etiqueta" : "Buscar o crear una carpeta"}
          placeholder={account.gmail ? "Buscar o crear una etiqueta" : "Buscar o crear una carpeta"}
          value={query}
          autoComplete="off"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (count) setActive((index + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (count) void choose(index);
            }
          }}
        />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <ul className="move-list" role="listbox" id="mover-lista" aria-label="Carpetas">
          {found.map((d, i) => (
            <li key={d.path} id={`mover-${i}`} role="option" aria-selected={i === index} className={i === index ? "active" : ""} onMouseMove={() => setActive(i)} onClick={() => void choose(i)}>
              <Icon name={d.icon} size={18} />
              <span>{d.name}</span>
            </li>
          ))}
          {canCreate && (
            <li id={`mover-${found.length}`} role="option" aria-selected={index === found.length} className={index === found.length ? "active" : ""} onMouseMove={() => setActive(found.length)} onClick={() => void choose(found.length)}>
              <Icon name="plus" size={18} />
              <span>{busy ? "Creando…" : `Crear «${name}» y mover aquí`}</span>
            </li>
          )}
          {!count && <li className="muted">No hay ninguna carpeta. Escribe un nombre para crearla.</li>}
        </ul>
        <div className="row twb-actions">
          <span className="spacer" />
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function DeleteFolderDialog({ account, path, onClose, onDeleted }: { account: MailboxAccount; path: string; onClose: () => void; onDeleted: (moved: number) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [toInbox, setToInbox] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="twb-dialog" onClose={onClose} aria-labelledby="delete-folder-title" onClick={(e) => e.target === ref.current && ref.current.close()}>
      <form
        className="stack small"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          try {
            onDeleted((await api<{ moved: number }>("/api/folders", { method: "DELETE", body: { account: account.id, path, toInbox: account.gmail && toInbox } })).moved);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="twb-head">
          <h2 id="delete-folder-title">{account.gmail ? `¿Borrar la etiqueta «${path}»?` : `¿Borrar la carpeta «${path}»?`}</h2>
          <p className="muted twb-subject">{accountLabel(account)}</p>
        </div>
        <p>{account.gmail ? "Los correos que la llevan no se borran: solo se quedan sin ella." : "Todos sus correos, también los antiguos que no ves en Carta, irán a Elementos eliminados."} No se puede deshacer desde Carta.</p>
        {account.gmail && (
          <label className="twb-check">
            <input type="checkbox" checked={toInbox} onChange={(e) => setToInbox(e.target.checked)} />
            <span>Devolver a la bandeja de entrada los que no tengan otra etiqueta. Si no, quedan en «Todos los correos».</span>
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="row twb-actions">
          <span className="spacer" />
          <button type="button" className="ghost" autoFocus onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button className="primary danger-fill" disabled={busy}>
            {busy ? "Borrando…" : "Borrar"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function NewFolderDialog({ account, onClose, onCreated }: { account: MailboxAccount; onClose: () => void; onCreated: (path: string, name: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const parents = destinations(account).filter((d) => d.path !== "INBOX");

  return (
    <dialog ref={ref} className="twb-dialog" onClose={onClose} aria-labelledby="folder-title" onClick={(e) => e.target === ref.current && ref.current.close()}>
      <form
        className="stack small"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !name.trim()) return;
          setBusy(true);
          setError(null);
          try {
            onCreated(await createFolder(account.id, name.trim(), parent || undefined), name.trim());
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="twb-head">
          <h2 id="folder-title">{account.gmail ? "Nueva etiqueta" : "Nueva carpeta"}</h2>
          <p className="muted twb-subject">{accountLabel(account)}</p>
        </div>
        <label className="stack small">
          <span>Nombre</span>
          <input autoFocus value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </label>
        {parents.length > 0 && (
          <label className="stack small">
            <span>Dentro de</span>
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">Ninguna (al primer nivel)</option>
              {parents.map((d) => (
                <option key={d.path} value={d.path}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="row twb-actions">
          <span className="spacer" />
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button className="primary" disabled={busy || !name.trim()}>
            {busy ? "Creando…" : "Crear"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
