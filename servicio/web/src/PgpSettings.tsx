// Pestaña «PGP» de Ajustes: claves propias por cuenta (generar, importar, exportar, firma por defecto)
// y llavero de claves públicas de contactos (importar .asc o buscar por WKD / keys.openpgp.org).

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, type AccountConfig, type ContactPgpKey, type OwnPgpKey, type PgpState } from "./api";
import { Icon } from "./Icon";
import { accountLabel } from "./names";

function formatFp(fp: string): string {
  return fp.replace(/(.{4})(?=.)/g, "$1 ");
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/pgp-keys;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyToClipboard(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text;
  document.body.append(t);
  t.select();
  document.execCommand("copy");
  t.remove();
}

const SOURCE_LABEL: Record<ContactPgpKey["source"], string> = {
  manual: "Importada",
  wkd: "WKD",
  keyserver: "keys.openpgp.org",
};

export function PgpSettings({ accounts }: { accounts: AccountConfig[] }) {
  const [state, setState] = useState<PgpState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setState(await api<PgpState>("/api/pgp"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="form-error">{error}</p>;
  if (!state) return <p className="muted">Cargando claves PGP…</p>;

  return (
    <div className="stack">
      <div className="stack small">
        <h2>Tus claves PGP</h2>
        <p className="muted">
          Con una clave PGP en una cuenta puedes firmar correos (PGP/MIME) y descifrar los que recibas o envíes cifrados. Las claves privadas se guardan cifradas en el servidor
          para que puedas firmar y descifrar desde cualquier dispositivo.
        </p>
        {accounts.length === 0 && <p className="muted">Añade primero una cuenta en la pestaña Cuentas.</p>}
        <div className="stack">
          {accounts.map((acc) => (
            <AccountPgpCard key={acc.id} account={acc} own={state.accounts[acc.id] ?? null} onChanged={load} />
          ))}
        </div>
      </div>

      <ContactKeysSection contacts={state.contacts} onChanged={load} />
    </div>
  );
}

interface WkdInfo {
  email: string;
  domain: string;
  hash: string;
  directPath: string;
  directUrl: string;
  advancedUrl: string;
  policyPath: string;
}

interface WkdCheck {
  ok: boolean;
  method?: "advanced" | "direct";
  url?: string;
  matches: boolean;
  foundFingerprint?: string;
}

interface KeyserverPublish {
  fingerprint: string;
  status: Record<string, string>;
  verificationRequested: string[];
  alreadyPublished: string[];
}

function AccountPgpCard({ account, own, onChanged }: { account: AccountConfig; own: OwnPgpKey | null; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [armored, setArmored] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [wkd, setWkd] = useState<WkdInfo | null>(null);
  const [wkdCheck, setWkdCheck] = useState<WkdCheck | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const generate = () =>
    void run(async () => {
      if (own && !confirm(`¿Sustituir la clave PGP actual de ${accountLabel(account)} por una nueva? Sin copia de seguridad de la anterior no podrás descifrar correos antiguos.`)) return;
      await api(`/api/pgp/own/${encodeURIComponent(account.id)}/generate`, { method: "POST", body: {} });
      await onChanged();
      return "Clave PGP (Curve25519) generada y lista para firmar y descifrar.";
    });

  const submitImport = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api(`/api/pgp/own/${encodeURIComponent(account.id)}/import`, {
        method: "POST",
        body: { armored, ...(passphrase ? { passphrase } : {}) },
      });
      setArmored("");
      setPassphrase("");
      setImporting(false);
      await onChanged();
      return "Clave privada importada correctamente.";
    });
  };

  const toggleDefault = (checked: boolean) =>
    void run(async () => {
      await api(`/api/pgp/own/${encodeURIComponent(account.id)}/prefs`, { method: "PUT", body: { signByDefault: checked } });
      await onChanged();
    });

  const remove = () =>
    void run(async () => {
      if (!confirm(`¿Quitar la clave PGP de ${accountLabel(account)}? Haz primero una copia de seguridad si la necesitas para descifrar correos antiguos.`)) return;
      await api(`/api/pgp/own/${encodeURIComponent(account.id)}`, { method: "DELETE" });
      await onChanged();
      return "Clave PGP eliminada.";
    });

  const exportKey = (isPrivate: boolean) =>
    void run(async () => {
      if (isPrivate && !confirm("Vas a descargar tu clave PRIVADA PGP. Guárdala en un sitio seguro.")) return;
      const r = await api<{ filename: string; armored: string }>(`/api/pgp/own/${encodeURIComponent(account.id)}/export${isPrivate ? "?private=1" : ""}`);
      downloadText(r.filename, r.armored);
      return isPrivate ? `Descargada copia de la clave privada (${r.filename}).` : `Descargada la clave pública (${r.filename}).`;
    });

  const copyPublic = () =>
    void run(async () => {
      if (!own) return;
      await copyToClipboard(own.publicKey);
      return "Clave pública copiada al portapapeles.";
    });

  const publishKeyserver = () =>
    void run(async () => {
      const r = await api<KeyserverPublish>(`/api/pgp/own/${encodeURIComponent(account.id)}/publish`, { method: "POST" });
      if (r.verificationRequested.length) {
        return `Subida a keys.openpgp.org. Revisa tu bandeja de entrada (${r.verificationRequested.join(", ")}) y abre el enlace de confirmación para que quede pública.`;
      }
      if (r.alreadyPublished.length) {
        return `Tu clave ya está publicada y verificada en keys.openpgp.org (${r.alreadyPublished.join(", ")}).`;
      }
      return "Clave subida a keys.openpgp.org.";
    });

  const toggleWkd = () => {
    if (wkd) {
      setWkd(null);
      setWkdCheck(null);
      return;
    }
    void run(async () => {
      setWkd(await api<WkdInfo>(`/api/pgp/own/${encodeURIComponent(account.id)}/wkd`));
    });
  };

  const checkWkd = () =>
    void run(async () => {
      const r = await api<WkdCheck>(`/api/pgp/own/${encodeURIComponent(account.id)}/wkd-check`, { method: "POST" });
      setWkdCheck(r);
      if (r.ok && r.matches) return `WKD activo (${r.method === "advanced" ? "avanzado" : "directo"}): la clave publicada coincide con la tuya.`;
      if (r.ok && !r.matches) throw new Error(`Hay una clave publicada en WKD, pero su huella (${r.foundFingerprint?.slice(-16)}) no coincide con tu clave actual.`);
      throw new Error(`No se ha encontrado clave WKD en ${wkd?.domain ?? "tu dominio"}.`);
    });

  return (
    <div className="pgp-card">
      <div className="pgp-card-head">
        <div>
          <strong>{accountLabel(account)}</strong>
          <div className="muted small-text">{account.address}</div>
        </div>
        {own ? (
          <span className="pgp-pill ok">
            <Icon name="shieldCheck" size={14} />
            Activa
          </span>
        ) : (
          <span className="pgp-pill">Sin clave</span>
        )}
      </div>

      {own ? (
        <div className="stack small">
          <div className="pgp-meta">
            <div>
              <span className="muted">Huella: </span>
              <code className="pgp-fp">{formatFp(own.fingerprint)}</code>
            </div>
            {own.userIds.length > 0 && <div className="muted small-text">{own.userIds.join(" · ")}</div>}
          </div>

          <label className="pgp-check">
            <input type="checkbox" checked={own.signByDefault} disabled={busy} onChange={(e) => toggleDefault(e.target.checked)} />
            <span>Activar «Firmar» por defecto al escribir desde esta cuenta</span>
          </label>

          <div className="row wrap">
            <button type="button" className="secondary" disabled={busy} onClick={publishKeyserver}>
              <Icon name="sent" size={16} />
              Publicar en keys.openpgp.org
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={toggleWkd}>
              <Icon name="key" size={16} />
              {wkd ? "Ocultar WKD" : "Publicar en WKD"}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={copyPublic}>
              <Icon name="copy" size={16} />
              Copiar pública
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => exportKey(false)}>
              <Icon name="download" size={16} />
              Descargar pública
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={() => exportKey(true)}>
              Copia privada
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={() => setImporting((v) => !v)}>
              Sustituir…
            </button>
            <button type="button" className="ghost danger" disabled={busy} onClick={remove}>
              Quitar
            </button>
          </div>

          {wkd && (
            <div className="stack small pgp-import-box">
              <strong className="small-text">Publicación WKD para {wkd.email}</strong>
              <p className="muted small-text">
                WKD no tiene subida remota: la clave pública en formato binario se sirve desde el servidor web de <code>{wkd.domain}</code> (solo es posible si controlas ese dominio;
                en dominios externos como gmail.com usa <code>keys.openpgp.org</code>).
              </p>
              <div className="pgp-wkd-paths small-text">
                <div>
                  <span className="muted">Ruta directa: </span>
                  <code>https://{wkd.domain}{wkd.directPath}</code>
                </div>
                <div>
                  <span className="muted">Archivo policy (vacío): </span>
                  <code>https://{wkd.domain}{wkd.policyPath}</code>
                </div>
              </div>
              <div className="row wrap">
                <a className="secondary" href={`/api/pgp/own/${encodeURIComponent(account.id)}/wkd?download=1`} download={wkd.hash}>
                  <Icon name="download" size={16} />
                  Descargar archivo WKD ({wkd.hash.slice(0, 8)}…)
                </a>
                <button type="button" className="secondary" disabled={busy} onClick={checkWkd}>
                  <Icon name="check" size={16} />
                  Comprobar WKD
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() =>
                    void run(async () => {
                      await copyToClipboard(
                        `location = ${wkd.directPath} {\n  default_type application/octet-stream;\n  add_header Access-Control-Allow-Origin *;\n}\nlocation = ${wkd.policyPath} {\n  default_type text/plain;\n  add_header Access-Control-Allow-Origin *;\n  return 200 "";\n}`,
                      );
                      return "Bloque de nginx copiado al portapapeles.";
                    })
                  }
                >
                  Copiar snippet nginx
                </button>
              </div>
              {wkdCheck && (
                <p className={wkdCheck.ok && wkdCheck.matches ? "form-ok small-text" : "form-error small-text"}>
                  {wkdCheck.ok && wkdCheck.matches
                    ? `Verificado en ${wkdCheck.url}`
                    : wkdCheck.ok
                      ? `Encontrada otra clave distinta en ${wkdCheck.url}`
                      : `No responde todavía en ${wkd.domain}.`}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="row wrap">
          <button type="button" className="primary" disabled={busy} onClick={generate}>
            <Icon name="key" size={16} />
            Generar clave PGP
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setImporting((v) => !v)}>
            Importar clave privada (.asc)
          </button>
        </div>
      )}

      {importing && (
        <form className="stack small pgp-import-box" onSubmit={submitImport}>
          <div className="row wrap">
            <strong className="small-text">Importar clave privada OpenPGP</strong>
            <button type="button" className="link-button small-text" onClick={() => fileRef.current?.click()}>
              Cargar archivo .asc
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".asc,.gpg,.pgp,.txt"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void file.text().then(setArmored);
                e.target.value = "";
              }}
            />
          </div>
          <textarea
            rows={5}
            spellCheck={false}
            placeholder="-----BEGIN PGP PRIVATE KEY BLOCK-----"
            value={armored}
            onChange={(e) => setArmored(e.target.value)}
            required
          />
          <div className="row wrap">
            <input
              type="password"
              autoComplete="off"
              placeholder="Contraseña de la clave (si tiene)"
              aria-label="Contraseña de la clave privada"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
            <button type="submit" className="primary" disabled={busy || !armored.trim()}>
              Importar
            </button>
            <button type="button" className="ghost" onClick={() => setImporting(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {msg && (
        <p className={msg.ok ? "form-ok" : "form-error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}
    </div>
  );
}

function ContactKeysSection({ contacts, onChanged }: { contacts: ContactPgpKey[]; onChanged: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [armored, setArmored] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ ok: true, text });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const lookup = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ found: ContactPgpKey | null }>("/api/pgp/contacts/lookup", { method: "POST", body: { email: email.trim() } });
      if (!r.found) throw new Error(`No se ha encontrado clave pública para ${email.trim()} ni por WKD ni en keys.openpgp.org`);
      setEmail("");
      await onChanged();
      return `Clave encontrada (${SOURCE_LABEL[r.found.source]}) e importada: ${r.found.userIds[0] ?? r.found.emails[0]}.`;
    });
  };

  const importPub = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ imported: ContactPgpKey[] }>("/api/pgp/contacts/import", { method: "POST", body: { armored } });
      setArmored("");
      setShowPaste(false);
      await onChanged();
      return r.imported.length === 1
        ? `Importada la clave de ${r.imported[0]!.userIds[0] ?? r.imported[0]!.fingerprint}.`
        : `Importadas ${r.imported.length} claves públicas.`;
    });
  };

  const remove = (c: ContactPgpKey) =>
    void run(async () => {
      if (!confirm(`¿Quitar del llavero la clave de ${c.userIds[0] ?? c.fingerprint}?`)) return;
      await api(`/api/pgp/contacts/${encodeURIComponent(c.fingerprint)}`, { method: "DELETE" });
      await onChanged();
    });

  return (
    <div className="stack small">
      <h2>Claves públicas de contactos</h2>
      <p className="muted">
        Al cifrar un correo, se buscan primero aquí y, si faltan, automáticamente por WKD (dominio del destinatario) y en keys.openpgp.org. También puedes añadirlas antes a mano.
      </p>

      <form className="row wrap" onSubmit={lookup}>
        <input type="email" placeholder="Buscar clave por dirección de correo" aria-label="Buscar clave por correo" value={email} onChange={(e) => setEmail(e.target.value)} />
        <button type="submit" className="secondary" disabled={busy || !email.trim()}>
          <Icon name="search" size={16} />
          Buscar en WKD / keyserver
        </button>
        <button type="button" className="ghost" onClick={() => setShowPaste((v) => !v)}>
          {showPaste ? "Ocultar importación" : "Importar clave pública (.asc)"}
        </button>
      </form>

      {showPaste && (
        <form className="stack small pgp-import-box" onSubmit={importPub}>
          <div className="row wrap">
            <strong className="small-text">Pegar o cargar clave pública (.asc)</strong>
            <button type="button" className="link-button small-text" onClick={() => fileRef.current?.click()}>
              Cargar archivo .asc
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".asc,.gpg,.pgp,.txt"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void file.text().then(setArmored);
                e.target.value = "";
              }}
            />
          </div>
          <textarea
            rows={5}
            spellCheck={false}
            placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----"
            value={armored}
            onChange={(e) => setArmored(e.target.value)}
            required
          />
          <div className="row wrap">
            <button type="submit" className="primary" disabled={busy || !armored.trim()}>
              Guardar en el llavero
            </button>
            <button type="button" className="ghost" onClick={() => setShowPaste(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {msg && (
        <p className={msg.ok ? "form-ok" : "form-error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
        </p>
      )}

      {contacts.length === 0 ? (
        <p className="muted">Todavía no hay claves públicas de contactos guardadas.</p>
      ) : (
        <ul className="plain-list pgp-contact-list">
          {contacts.map((c) => (
            <li key={c.fingerprint}>
              <div className="pgp-contact-info">
                <strong>{c.userIds[0] ?? c.emails[0] ?? c.keyId}</strong>
                <span className="muted small-text">
                  <code className="pgp-fp">{formatFp(c.fingerprint.slice(-16))}</code> · {SOURCE_LABEL[c.source]}
                </span>
              </div>
              <button type="button" className="ghost danger" disabled={busy} onClick={() => remove(c)}>
                Quitar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
