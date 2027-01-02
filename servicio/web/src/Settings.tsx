import { ActionsSettings } from "./TwbActions";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AccountColor, type AccountConfig, type AccountsResponse, type Mailboxes } from "./api";
import { accountColor, ago } from "./format";
import { Icon } from "./Icon";
import { AboutTab, type Updates } from "./updates";
import { accountLabel } from "./names";
import { UNDO_KEY, undoSeconds } from "./sending";
import { href, type Route } from "./route";
import { ShortcutsSettings } from "./ShortcutsSettings";
import { TrackingSettings } from "./Tracking";
import { SignatureEditor } from "./SignatureEditor";
import { PgpSettings } from "./PgpSettings";
import { PALETTES, type Mode, type Theme } from "./theme";
import { SWIPE_ACTIONS, swipeLook, useSwipe, type SwipeAction } from "./swipe";
import { DEFAULT_PROMPT, TWB_PROMPT_KEY, twbPrompt, type TwbStatus } from "./TwbDialog";

const COLORS: { id: AccountColor; name: string }[] = [
  { id: "red", name: "Rojo" },
  { id: "purple", name: "Morado" },
  { id: "yellow", name: "Amarillo" },
  { id: "blue", name: "Azul" },
  { id: "green", name: "Verde" },
  { id: "teal", name: "Turquesa" },
];

const TABS = [
  { id: "cuentas", name: "Cuentas" },
  { id: "firmas", name: "Firmas" },
  { id: "pgp", name: "PGP" },
  { id: "envio", name: "Envío" },
  { id: "seguimiento", name: "Seguimiento" },
  { id: "apariencia", name: "Apariencia" },
  { id: "gestos", name: "Gestos" },
  { id: "atajos", name: "Atajos" },
  { id: "privacidad", name: "Privacidad" },
  { id: "twb", name: "twb" },
  { id: "sincronizacion", name: "Sincronización" },
  { id: "acceso", name: "Acceso" },
  { id: "acerca", name: "Acerca de" },
] as const;

interface Props {
  route: Route;
  go: (r: Route, replace?: boolean) => void;
  mailboxes: Mailboxes | null;
  onChanged: () => void;
  onLogout: () => void;
  onMenu: () => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  updates: Updates;
}

export function Settings({ route, go, mailboxes, onChanged, onLogout, onMenu, theme, setTheme, updates }: Props) {
  const tab = TABS.find((t) => t.id === route.tab)?.id ?? "cuentas";
  const [accounts, setAccounts] = useState<AccountsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<AccountsResponse>("/api/accounts").then(setAccounts, (e: Error) => setError(e.message)), []);
  useEffect(() => void load(), [load]);

  return (
    <main className="settings">
      <header className="settings-head">
        <button className="icon-button only-narrow-nav" onClick={onMenu} aria-label="Abrir el menú">
          <Icon name="menu" />
        </button>
        <h1>Ajustes</h1>
      </header>
      <nav className="tabs" aria-label="Secciones de los ajustes">
        {TABS.map((t) => (
          <a
            key={t.id}
            href={href({ page: "settings", tab: t.id })}
            className={tab === t.id ? "active" : ""}
            aria-current={tab === t.id ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              go({ page: "settings", tab: t.id }, true);
            }}
          >
            {t.name}
          </a>
        ))}
      </nav>
      {error && <p className="form-error">{error}</p>}
      <div className="settings-body">
        {tab === "cuentas" && accounts && <AccountsTab data={accounts} mailboxes={mailboxes} reload={() => void load().then(onChanged)} />}
        {tab === "firmas" && accounts && <SignaturesTab accounts={accounts.accounts} />}
        {tab === "pgp" && accounts && <PgpSettings accounts={accounts.accounts} />}
        {tab === "apariencia" && <AppearanceTab theme={theme} setTheme={setTheme} />}
        {tab === "gestos" && <GesturesTab />}
        {tab === "atajos" && <ShortcutsSettings />}
        {tab === "envio" && <SendingTab />}
        {tab === "seguimiento" && <TrackingSettings onChanged={onChanged} />}
        {tab === "privacidad" && <PrivacyTab mailboxes={mailboxes} onChanged={onChanged} />}
        {tab === "twb" && <TwbTab />}
        {tab === "sincronizacion" && <SyncTab mailboxes={mailboxes} onChanged={onChanged} />}
        {tab === "acceso" && <AccessTab onLogout={onLogout} />}
        {tab === "acerca" && <AboutTab {...updates} />}
      </div>
    </main>
  );
}

// Cuentas

function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ ok: true, text });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return { busy, message, run, setMessage };
}

function Feedback({ message }: { message: { ok: boolean; text: string } | null }) {
  if (!message) return null;
  return (
    <p className={message.ok ? "form-ok" : "form-error"} role={message.ok ? "status" : "alert"}>
      {message.text}
    </p>
  );
}

function AccountsTab({ data, mailboxes, reload }: { data: AccountsResponse; mailboxes: Mailboxes | null; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="stack">
      {data.accounts.length === 0 && <p>Aún no hay cuentas. Añade la primera para empezar a sincronizar.</p>}
      {data.accounts.map((a) => (
        <AccountCard key={a.id} account={a} color={mailboxes?.accounts.find((x) => x.id === a.id)?.color ?? a.color ?? "blue"} secrets={data.secrets[a.id] ?? {}} sync={mailboxes?.sync[a.id]} all={data.accounts} reload={reload} />
      ))}
      {adding ? (
        <AddAccount
          existing={data.accounts}
          onDone={() => {
            setAdding(false);
            reload();
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button className="secondary self-start" onClick={() => setAdding(true)}>
          Añadir cuenta
        </button>
      )}
    </div>
  );
}

function AccountCard({ account: a, color, secrets, sync, all, reload }: { account: AccountConfig; color: AccountColor; secrets: { password?: boolean; connected?: boolean }; sync?: Mailboxes["sync"][string]; all: AccountConfig[]; reload: () => void }) {
  const action = useAction();
  const [password, setPassword] = useState("");
  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [editing, setEditing] = useState(false);
  const microsoft = a.auth.type === "microsoft-oauth";
  const ready = microsoft ? secrets.connected : secrets.password;
  const id = encodeURIComponent(a.id);

  return (
    <section className="account-card" style={{ "--acc": accountColor(color) } as React.CSSProperties}>
      <header>
        <h2>{accountLabel(a)}</h2>
        <p className="muted">
          {a.name.trim() ? `${a.address.toLowerCase()}, por ` : "Por "}
          {a.imap.host}
        </p>
      </header>
      {editing && (
        <EditAccount
          account={a}
          all={all}
          onDone={() => {
            setEditing(false);
            reload();
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      <fieldset className="swatches">
        <legend>Color</legend>
        {COLORS.map((c) => (
          <label key={c.id} title={c.name}>
            <input
              type="radio"
              name={`color-${a.id}`}
              checked={color === c.id}
              onChange={() =>
                action.run(async () => {
                  await api("/api/accounts", { method: "PUT", body: { accounts: all.map((x) => (x.id === a.id ? { ...x, color: c.id } : x)) } });
                  reload();
                })
              }
            />
            <span className="swatch" style={{ background: accountColor(c.id) }} />
            <span className="visually-hidden">{c.name}</span>
          </label>
        ))}
      </fieldset>
      <dl className="facts">
        <dt>Acceso</dt>
        <dd>{microsoft ? (ready ? "Sesión de Microsoft iniciada" : "Falta iniciar sesión en Microsoft") : ready ? "Contraseña guardada" : "Falta la contraseña"}</dd>
        <dt>Copia local</dt>
        <dd>{sync ? (sync.state === "error" ? `Error: ${sync.lastError}` : sync.state === "syncing" ? (sync.pending ? `Sincronizando (${sync.done} de ${sync.pending})` : "Sincronizando…") : `Al día ${ago(sync.lastSync)}`) : "Sin datos"}</dd>
      </dl>

      {microsoft ? (
        <div className="stack small">
          {!oauthUrl ? (
            <button
              className="secondary self-start"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  const r = await api<{ url: string }>(`/api/accounts/${id}/oauth/start`, { method: "POST" });
                  setOauthUrl(r.url);
                })
              }
            >
              {ready ? "Volver a iniciar sesión en Microsoft" : "Iniciar sesión en Microsoft"}
            </button>
          ) : (
            <form
              className="stack small"
              onSubmit={(e) => {
                e.preventDefault();
                void action.run(async () => {
                  const r = await api<{ user: string }>(`/api/accounts/${id}/oauth/redeem`, { method: "POST", body: { url: pasted.trim() } });
                  setOauthUrl(null);
                  setPasted("");
                  reload();
                  return `Sesión iniciada como ${r.user}.`;
                });
              }}
            >
              <ol className="steps">
                <li>
                  <a href={oauthUrl} target="_blank" rel="noopener noreferrer">
                    Abre la página de Microsoft
                  </a>{" "}
                  e inicia sesión con {a.address}.
                </li>
                <li>Al terminar, el navegador irá a una página de localhost que no carga. Es lo esperado.</li>
                <li>Copia la dirección completa de esa página (empieza por https://localhost/?code=) y pégala aquí.</li>
              </ol>
              <label htmlFor={`oauth-${a.id}`}>Dirección de la página de localhost</label>
              <input id={`oauth-${a.id}`} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="https://localhost/?code=…" />
              <div className="row">
                <button type="submit" className="primary" disabled={action.busy || !pasted.startsWith("https://localhost")}>
                  Conectar
                </button>
                <button type="button" className="ghost" onClick={() => setOauthUrl(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </div>
      ) : (
        <form
          className="row wrap"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await api(`/api/accounts/${id}/password`, { method: "PUT", body: { password } });
              setPassword("");
              reload();
              return "Contraseña guardada.";
            });
          }}
        >
          <label className="visually-hidden" htmlFor={`pw-${a.id}`}>
            Contraseña de {accountLabel(a)}
          </label>
          <input id={`pw-${a.id}`} type="password" autoComplete="new-password" placeholder={a.gmail ? "Contraseña de aplicación" : "Contraseña"} value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="submit" className="secondary" disabled={action.busy || !password}>
            {ready ? "Cambiar la contraseña" : "Guardar la contraseña"}
          </button>
        </form>
      )}

      <div className="row wrap">
        {!editing && (
          <button className="ghost" onClick={() => setEditing(true)}>
            Editar la cuenta
          </button>
        )}
        <button
          className="ghost"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              const r = await api<{ folders: number; lastMessage: string | null }>(`/api/accounts/${id}/check`, { method: "POST" });
              return `Conexión correcta: ${r.folders} carpetas${r.lastMessage ? `, último correo ${ago(r.lastMessage)}` : ""}.`;
            })
          }
        >
          Probar la conexión
        </button>
        <button
          className="ghost danger"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              if (!confirm(`¿Quitar la cuenta ${accountLabel(a)}? Se borra su copia local; el correo del servidor no se toca.`)) return;
              await api("/api/accounts", { method: "PUT", body: { accounts: all.filter((x) => x.id !== a.id) } });
              reload();
            })
          }
        >
          Quitar la cuenta
        </button>
      </div>
      <Feedback message={action.message} />
    </section>
  );
}

// La de config.ts (DEFAULT_FONT_FAMILY): la del Outlook nuevo, con sus nombres alternativos.
const DEFAULT_FONT = "Aptos, Aptos_EmbeddedFont, Aptos_MSFontService, Calibri, Helvetica, sans-serif";

/**
 * Edita lo que se puede cambiar de una cuenta sin rehacerla: cómo se llama, con qué nombre firma, la fuente de lo que
 * se escribe y, en las de servidor IMAP propio, los servidores y el usuario. El identificador no cambia: es la clave
 * de la copia local, las firmas y los secretos.
 */
function EditAccount({ account: a, all, onDone, onCancel }: { account: AccountConfig; all: AccountConfig[]; onDone: () => void; onCancel: () => void }) {
  const action = useAction();
  const custom = !a.gmail && a.auth.type === "password";
  const [f, setF] = useState({
    name: a.name,
    address: a.address,
    fromName: a.fromName,
    fontFamily: a.font?.family === DEFAULT_FONT ? "" : (a.font?.family ?? ""),
    fontSize: a.font?.size ?? "",
    imapHost: a.imap.host,
    imapPort: String(a.imap.port),
    smtpHost: a.smtp?.host ?? "",
    smtpPort: String(a.smtp?.port ?? 587),
    user: a.auth.type === "password" ? (a.auth.user ?? "") : "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const fid = (k: string) => `edit-${a.id}-${k}`;

  function build(): AccountConfig {
    const next: AccountConfig = {
      ...a,
      name: f.name.trim(),
      address: f.address.trim(),
      fromName: f.fromName.trim(),
      font: { family: f.fontFamily.trim() || DEFAULT_FONT, size: f.fontSize.trim() || "12pt" },
    };
    if (!custom) return next;
    const smtpPort = Number(f.smtpPort) || 587;
    const { smtp: _smtp, ...noSmtp } = next;
    return {
      ...noSmtp,
      imap: { ...a.imap, host: f.imapHost.trim(), port: Number(f.imapPort) || 993 },
      ...(f.smtpHost.trim() ? { smtp: { host: f.smtpHost.trim(), port: smtpPort, secure: smtpPort === 465 } } : {}),
      auth: f.user.trim() ? { type: "password", user: f.user.trim() } : { type: "password" },
    };
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      await api("/api/accounts", { method: "PUT", body: { accounts: all.map((x) => (x.id === a.id ? build() : x)) } });
      onDone();
    });
  }

  return (
    <form className="stack small edit-account" onSubmit={submit}>
      <div className="grid-2">
        <Field id={fid("name")} label="Nombre" hint="Cómo se llama la cuenta en la app y para Claude. Vacío: la dirección." value={f.name} onChange={set("name")} placeholder={a.address.toLowerCase()} />
        <Field id={fid("address")} label="Dirección" type="email" value={f.address} onChange={set("address")} required />
        <Field id={fid("from")} label="Nombre del remitente" hint="El que verán al recibir tus correos." value={f.fromName} onChange={set("fromName")} />
        <Field id={fid("font")} label="Fuente de lo que escribes" hint="Vacío: Aptos, la del Outlook nuevo." value={f.fontFamily} onChange={set("fontFamily")} placeholder="Aptos, Calibri, Helvetica, sans-serif" />
        <Field id={fid("size")} label="Tamaño de la fuente" value={f.fontSize} onChange={set("fontSize")} placeholder="12pt" />
      </div>
      {custom && (
        <div className="grid-2">
          <Field id={fid("imap")} label="Servidor IMAP" value={f.imapHost} onChange={set("imapHost")} required />
          <Field id={fid("imap-port")} label="Puerto IMAP" value={f.imapPort} onChange={set("imapPort")} inputMode="numeric" />
          <Field id={fid("smtp")} label="Servidor SMTP" value={f.smtpHost} onChange={set("smtpHost")} />
          <Field id={fid("smtp-port")} label="Puerto SMTP" value={f.smtpPort} onChange={set("smtpPort")} inputMode="numeric" />
          <Field id={fid("user")} label="Usuario" hint="Si no es la dirección." value={f.user} onChange={set("user")} />
        </div>
      )}
      <div className="row">
        <button type="submit" className="primary" disabled={action.busy}>
          Guardar los cambios
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <Feedback message={action.message} />
    </form>
  );
}

type Preset = "gmail" | "microsoft" | "imap";

function AddAccount({ existing, onDone, onCancel }: { existing: AccountConfig[]; onDone: () => void; onCancel: () => void }) {
  const action = useAction();
  const [preset, setPreset] = useState<Preset>("imap");
  const [f, setF] = useState({ id: "", name: "", address: "", fromName: "", imapHost: "", imapPort: "993", smtpHost: "", smtpPort: "587", user: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  function build(): AccountConfig {
    const base = { id: f.id.trim(), name: f.name.trim(), address: f.address.trim(), fromName: f.fromName.trim() };
    if (preset === "gmail")
      return { ...base, imap: { host: "imap.gmail.com", port: 993, secure: true }, smtp: { host: "smtp.gmail.com", port: 465, secure: true }, auth: { type: "password" }, gmail: true };
    if (preset === "microsoft")
      return { ...base, imap: { host: "outlook.office365.com", port: 993, secure: true }, smtp: { host: "smtp.office365.com", port: 587, secure: false }, auth: { type: "microsoft-oauth" }, gmail: false };
    const smtpPort = Number(f.smtpPort) || 587;
    return {
      ...base,
      imap: { host: f.imapHost.trim(), port: Number(f.imapPort) || 993, secure: true },
      ...(f.smtpHost.trim() ? { smtp: { host: f.smtpHost.trim(), port: smtpPort, secure: smtpPort === 465 } } : {}),
      auth: f.user.trim() ? { type: "password", user: f.user.trim() } : { type: "password" },
      gmail: false,
    };
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      await api("/api/accounts", { method: "PUT", body: { accounts: [...existing, build()] } });
      onDone();
    });
  }

  return (
    <form className="account-card adding stack small" onSubmit={submit}>
      <h2>Nueva cuenta</h2>
      <fieldset className="segmented">
        <legend>Tipo</legend>
        {(
          [
            ["gmail", "Gmail"],
            ["microsoft", "Microsoft 365"],
            ["imap", "Otro servidor IMAP"],
          ] as const
        ).map(([v, label]) => (
          <label key={v}>
            <input type="radio" name="preset" value={v} checked={preset === v} onChange={() => setPreset(v)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <div className="grid-2">
        <Field label="Identificador" hint="Minúsculas, cifras y guiones. No se puede cambiar." value={f.id} onChange={set("id")} pattern="[a-z0-9-]+" required />
        <Field label="Nombre" hint="Cómo se llama la cuenta en la app y para Claude. Vacío: la dirección." value={f.name} onChange={set("name")} />
        <Field label="Dirección" type="email" value={f.address} onChange={set("address")} required />
        <Field label="Nombre del remitente" hint="El que verán al recibir tus correos." value={f.fromName} onChange={set("fromName")} />
      </div>
      {preset === "imap" && (
        <div className="grid-2">
          <Field label="Servidor IMAP" value={f.imapHost} onChange={set("imapHost")} required />
          <Field label="Puerto IMAP" value={f.imapPort} onChange={set("imapPort")} inputMode="numeric" />
          <Field label="Servidor SMTP" value={f.smtpHost} onChange={set("smtpHost")} />
          <Field label="Puerto SMTP" value={f.smtpPort} onChange={set("smtpPort")} inputMode="numeric" />
          <Field label="Usuario" hint="Si no es la dirección." value={f.user} onChange={set("user")} />
        </div>
      )}
      <p className="muted">
        {preset === "gmail" && "Después guarda una contraseña de aplicación de Google (Cuenta de Google, Seguridad, Contraseñas de aplicaciones)."}
        {preset === "microsoft" && "Después inicia sesión en Microsoft desde la tarjeta de la cuenta."}
        {preset === "imap" && "Después guarda la contraseña desde la tarjeta de la cuenta."}
      </p>
      <div className="row">
        <button type="submit" className="primary" disabled={action.busy}>
          Añadir la cuenta
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
      <Feedback message={action.message} />
    </form>
  );
}

function Field({ label, hint, id: given, ...input }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = given ?? `f-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} {...input} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && (
        <small id={`${id}-hint`} className="muted">
          {hint}
        </small>
      )}
    </div>
  );
}

// Firmas

function SignaturesTab({ accounts }: { accounts: AccountConfig[] }) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [kind, setKind] = useState<"new" | "reply">("new");
  const [html, setHtml] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const action = useAction();

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    api<{ html: string | null }>(`/api/signatures/${encodeURIComponent(accountId)}/${kind}`).then((r) => {
      if (cancelled) return;
      setHtml(r.html ?? "");
      setSaved(r.html ?? "");
      setLoads((n) => n + 1);
      action.setMessage(null);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, kind]);

  if (!accounts.length) return <p>Añade una cuenta para configurar su firma.</p>;

  return (
    <div className="stack">
      <div className="row wrap">
        <label className="field inline">
          <span>Cuenta</span>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="segmented">
          <legend className="visually-hidden">Para qué correos</legend>
          <label>
            <input type="radio" name="kind" checked={kind === "new"} onChange={() => setKind("new")} />
            <span>Correos nuevos</span>
          </label>
          <label>
            <input type="radio" name="kind" checked={kind === "reply"} onChange={() => setKind("reply")} />
            <span>Respuestas</span>
          </label>
        </fieldset>
      </div>
      <p className="muted">
        Copia la firma tal como se ve (en Outlook, desde Configuración, Firmas) y pégala en el recuadro. Si tienes su HTML, pégalo en la pestaña HTML.
        {kind === "reply" && " Sin firma de respuestas, se usa la de correos nuevos."}
      </p>
      <SignatureEditor key={loads} html={html} onChange={setHtml} />
      <div className="row">
        <button
          className="primary"
          disabled={action.busy || html === saved}
          onClick={() =>
            action.run(async () => {
              await api(`/api/signatures/${encodeURIComponent(accountId)}/${kind}`, { method: "PUT", body: { html } });
              setSaved(html);
              return html ? "Firma guardada." : "Firma borrada.";
            })
          }
        >
          Guardar la firma
        </button>
        {html !== saved && (
          <button
            className="ghost"
            onClick={() => {
              setHtml(saved ?? "");
              setLoads((n) => n + 1);
            }}
          >
            Descartar los cambios
          </button>
        )}
      </div>
      <Feedback message={action.message} />
    </div>
  );
}

// Sincronización

function SyncTab({ mailboxes, onChanged }: { mailboxes: Mailboxes | null; onChanged: () => void }) {
  const [stats, setStats] = useState<{ account: string; messages: number }[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const load = useCallback(() => {
    api<{ stats: { account: string; messages: number }[] }>("/api/sync").then((r) => setStats(r.stats));
    api<{ lines: string[] }>("/api/logs?lines=80").then((r) => setLogs(r.lines));
  }, []);
  useEffect(load, [load, mailboxes]);

  return (
    <div className="stack">
      <p className="muted">La copia local guarda los correos de los últimos 90 días, más los antiguos que hayas cargado, y se pone al día cada 5 minutos y al abrir la app.</p>
      <table className="sync-table">
        <thead>
          <tr>
            <th scope="col">Cuenta</th>
            <th scope="col">Correos</th>
            <th scope="col">Estado</th>
          </tr>
        </thead>
        <tbody>
          {(mailboxes?.accounts ?? []).map((a) => {
            const s = mailboxes?.sync[a.id];
            return (
              <tr key={a.id} style={{ "--acc": accountColor(a.color) } as React.CSSProperties}>
                <th scope="row">{accountLabel(a)}</th>
                <td>{stats.find((x) => x.account === a.id)?.messages ?? 0}</td>
                <td>{!s ? "Sin datos" : s.state === "error" ? <span className="error-text">{s.lastError}</span> : s.state === "syncing" ? `Sincronizando ${s.folder ?? ""}${s.pending ? ` (${s.done} de ${s.pending})` : ""}` : `Al día ${ago(s.lastSync)}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button
        className="secondary self-start"
        onClick={async () => {
          await api("/api/sync", { method: "POST" });
          onChanged();
        }}
      >
        Sincronizar ahora
      </button>
      <details className="logs">
        <summary>Registro del servicio</summary>
        <pre>{logs.join("\n")}</pre>
      </details>
    </div>
  );
}

// Acceso

function AccessTab({ onLogout }: { onLogout: () => void }) {
  const action = useAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");

  return (
    <div className="stack">
      <form
        className="stack small narrow"
        onSubmit={(e) => {
          e.preventDefault();
          if (next !== repeat) return action.setMessage({ ok: false, text: "Las dos contraseñas nuevas no coinciden." });
          void action.run(async () => {
            await api("/api/auth/password", { method: "PUT", body: { current, password: next } });
            onLogout();
          });
        }}
      >
        <h2>Cambiar la contraseña</h2>
        <p className="muted">Al cambiarla se cierran las sesiones de todos los dispositivos, también esta.</p>
        <div className="field">
          <label htmlFor="pw-current">Contraseña actual</label>
          <input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pw-new">Contraseña nueva</label>
          <input id="pw-new" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
          <small className="muted">Al menos 12 caracteres.</small>
        </div>
        <div className="field">
          <label htmlFor="pw-repeat">Repite la contraseña nueva</label>
          <input id="pw-repeat" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </div>
        <button type="submit" className="primary self-start" disabled={action.busy || !current || next.length < 12}>
          Cambiar la contraseña
        </button>
        <Feedback message={action.message} />
      </form>
      <div className="stack small">
        <h2>Esta sesión</h2>
        <button
          className="secondary self-start"
          onClick={async () => {
            await api("/api/logout", { method: "POST" }).catch(() => undefined);
            onLogout();
          }}
        >
          Cerrar sesión
        </button>
      </div>
    </div>
  );
}

// Apariencia

const MODES: { id: Mode; name: string }[] = [
  { id: "system", name: "Como el sistema" },
  { id: "light", name: "Claro" },
  { id: "dark", name: "Oscuro" },
];

function AppearanceTab({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <div className="stack">
      <p className="muted">Se guarda en este dispositivo.</p>
      <div className="stack small">
        <h2>Tema</h2>
        <fieldset className="segmented">
          <legend className="visually-hidden">Tema</legend>
          {MODES.map((m) => (
            <label key={m.id}>
              <input type="radio" name="mode" checked={theme.mode === m.id} onChange={() => setTheme({ ...theme, mode: m.id })} />
              <span>{m.name}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="stack small">
        <h2>Paleta</h2>
        <p className="muted">La lista y los correos van siempre sobre blanco en el tema claro, como los cuerpos de los correos; la paleta cambia la barra lateral y el color de acento.</p>
        <fieldset className="palettes">
          <legend className="visually-hidden">Paleta</legend>
          {PALETTES.map((p) => (
            <label key={p.id} className={theme.palette === p.id ? "on" : ""}>
              <input type="radio" name="palette" checked={theme.palette === p.id} onChange={() => setTheme({ ...theme, palette: p.id })} />
              <span className="palette-sample" aria-hidden="true">
                <span style={{ background: p.swatch[0] }} />
                <span style={{ background: "#fff" }} />
                <span style={{ background: p.swatch[1] }} />
              </span>
              <span>{p.name}</span>
            </label>
          ))}
        </fieldset>
      </div>
    </div>
  );
}

// Gestos

function GesturesTab() {
  const [swipe, setSwipe] = useSwipe();
  const sides: { key: "right" | "left"; name: string }[] = [
    { key: "right", name: "Deslizar hacia la derecha" },
    { key: "left", name: "Deslizar hacia la izquierda" },
  ];
  return (
    <div className="stack">
      <p className="muted">
        En el móvil, deslizar una conversación de la lista hasta que cambie de color hace esta acción al soltarla. Desde el borde izquierdo de la pantalla
        se abre el menú. Se guarda en este dispositivo.
      </p>
      {sides.map((side) => {
        const look = swipeLook(swipe[side.key], { unread: true, flagged: false, pinned: false });
        return (
          <div key={side.key} className="stack small">
            <h2>{side.name}</h2>
            <div className="gesture-row">
              <select value={swipe[side.key]} onChange={(e) => setSwipe({ ...swipe, [side.key]: e.target.value as SwipeAction })} aria-label={side.name}>
                {SWIPE_ACTIONS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {swipe[side.key] !== "none" && (
                <span className={`gesture-sample act-${swipe[side.key]} ${side.key === "right" ? "to-right" : "to-left"}`} aria-hidden="true">
                  <Icon name={look.icon} size={18} />
                  {look.label}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Envío

function SendingTab() {
  const [seconds, setSeconds] = useState(undoSeconds);
  return (
    <div className="stack">
      <div className="stack small">
        <h2>Deshacer el envío</h2>
        <p className="muted">Tras pulsar Enviar, el correo espera estos segundos antes de salir, con un botón para deshacerlo. Se guarda en este dispositivo.</p>
        <select
          className="self-start"
          value={seconds}
          aria-label="Segundos para deshacer el envío"
          onChange={(e) => {
            const v = Number(e.target.value);
            setSeconds(v);
            localStorage.setItem(UNDO_KEY, String(v));
          }}
        >
          <option value={0}>Enviar enseguida</option>
          {[5, 10, 20, 30].map((n) => (
            <option key={n} value={n}>
              {n} segundos
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

// twb

/** La dirección con la que el navegador abre twb, para enseñar su diálogo. */
function TwbAddress({ status }: { status: TwbStatus }) {
  const [url, setUrl] = useState(status.browserUrl);
  const action = useAction();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const r = await api<TwbStatus>("/api/twb/browser-url", { method: "PUT", body: { url } });
      // La política de seguridad de la página lleva esta dirección: vale al volver a cargarla.
      if (r.browserUrl !== status.browserUrl) location.reload();
      else setUrl(r.browserUrl);
      return "Dirección guardada.";
    });
  };
  return (
    <div className="stack small">
      <h2>Dirección en el navegador</h2>
      <p className="muted">
        El diálogo para lanzar tareas es el de tu twb, así que este navegador tiene que poder abrirlo: escribe la dirección con la que entras en él. Si la dejas vacía, se usa la del
        servidor del correo. Vale en todos los dispositivos.
      </p>
      <form className="row wrap" onSubmit={save}>
        <input type="text" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="https://twb.example.com" aria-label="Dirección de twb en el navegador" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button type="submit" className="secondary" disabled={action.busy || url.trim() === status.browserUrl}>
          Guardar la dirección
        </button>
      </form>
      <Feedback message={action.message} />
    </div>
  );
}

function TwbTab() {
  const [status, setStatus] = useState<TwbStatus | null>(null);
  const [token, setToken] = useState("");
  const [prompt, setPrompt] = useState(twbPrompt);
  const action = useAction();
  useEffect(() => {
    api<TwbStatus>("/api/twb")
      .then(setStatus)
      .catch((e: Error) => action.setMessage({ ok: false, text: e.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      setStatus(await api<TwbStatus>("/api/twb/token", { method: "PUT", body: { token } }));
      setToken("");
      return "Token guardado: twb lo acepta para crear tareas.";
    });
  };
  return (
    <div className="stack">
      <div className="stack small">
        <h2>Conexión</h2>
        <p className="muted">
          Con «Abrir en twb», en la barra de un correo, se lanza en una máquina de twb un agente que lo revisa. El servidor del correo habla con twb con un token de acceso de lectura y escritura,
          que se crea en twb (Ajustes › Tokens de acceso). Se guarda en el servidor y no vuelve a mostrarse.
        </p>
        {status && (
          <p className={status.error ? "form-error" : status.configured ? "form-ok" : undefined}>
            {!status.configured ? "Sin token: «Abrir en twb» no sale." : status.error ? status.error : status.access === "write" ? `Conectado a ${status.url}, con permiso de lectura y escritura.` : `Conectado a ${status.url}, pero el token es de solo lectura: no puede crear tareas.`}
          </p>
        )}
        <form className="row wrap" onSubmit={save}>
          <input type="password" autoComplete="off" spellCheck={false} placeholder={status?.configured ? "Token nuevo" : "Token de twb"} aria-label="Token de twb" value={token} onChange={(e) => setToken(e.target.value)} />
          <button type="submit" className="secondary" disabled={action.busy || !token.trim()}>
            {status?.configured ? "Cambiar el token" : "Guardar el token"}
          </button>
          {status?.configured && (
            <button
              type="button"
              className="ghost danger"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  if (!confirm("¿Quitar el token de twb? «Abrir en twb» deja de salir; revócalo también en twb si ya no se usa.")) return;
                  setStatus(await api<TwbStatus>("/api/twb/token", { method: "DELETE" }));
                  return "Token quitado.";
                })
              }
            >
              Quitar
            </button>
          )}
        </form>
        <Feedback message={action.message} />
      </div>
      {status?.configured && <TwbAddress key={status.browserUrl} status={status} />}
      {status?.configured && <ActionsSettings url={status.browserUrl} />}
      <div className="stack small">
        <h2>Prompt por defecto</h2>
        <p className="muted">Con el que se abre el diálogo de «Abrir en twb». {"{url}"} se cambia por el enlace al correo, con el que el agente lo lee por el MCP de Carta. Se guarda en este dispositivo.</p>
        <textarea
          rows={3}
          value={prompt}
          aria-label="Prompt por defecto"
          onChange={(e) => {
            setPrompt(e.target.value);
            if (e.target.value.trim() && e.target.value !== DEFAULT_PROMPT) localStorage.setItem(TWB_PROMPT_KEY, e.target.value);
            else localStorage.removeItem(TWB_PROMPT_KEY);
          }}
        />
      </div>
    </div>
  );
}

// Privacidad

function SenderImagesSetting({ enabled, onChanged }: { enabled: boolean; onChanged: () => void }) {
  const [on, setOn] = useState(enabled);
  const action = useAction();
  useEffect(() => setOn(enabled), [enabled]);
  const toggle = (next: boolean) => {
    setOn(next);
    void action.run(async () => {
      try {
        await api("/api/avatars", { method: "PUT", body: { enabled: next } });
      } catch (e) {
        setOn(!next);
        throw e;
      }
      onChanged();
    });
  };
  return (
    <div className="stack small">
      <h2>Imágenes de los remitentes</h2>
      <label className="twb-check">
        <input type="checkbox" checked={on} disabled={action.busy} onChange={(e) => toggle(e.target.checked)} />
        <span>Mostrar la foto o el logotipo de cada persona en lugar de sus iniciales</span>
      </label>
      <p className="muted">
        La foto es la de Gravatar y, si no tiene, se usa el logotipo de su dominio. Las pide el servidor de Carta, que las guarda, así que los remitentes no se enteran. Para encontrarlas se envía a
        DuckDuckGo el dominio de las personas con las que te escribes, salvo los de correo personal como gmail.com, y a Gravatar un hash de cada dirección, con el que puede reconocer las que ya
        conoce. Vale para todos los dispositivos.
      </p>
      <Feedback message={action.message} />
    </div>
  );
}

/** Las imágenes de fuera de todos los correos, sin mirar reglas ni excepciones, que se conservan. */
function AllRemoteImagesSetting({ enabled, onSaved }: { enabled: boolean; onSaved: (r: RemoteImages) => void }) {
  const [on, setOn] = useState(enabled);
  const action = useAction();
  useEffect(() => setOn(enabled), [enabled]);
  const toggle = (next: boolean) => {
    setOn(next);
    void action.run(async () => {
      try {
        onSaved(await api<RemoteImages>("/api/remote-images", { method: "PUT", body: { all: next } }));
      } catch (e) {
        setOn(!next);
        throw e;
      }
    });
  };
  return (
    <div className="stack small">
      <h2>Imágenes de fuera</h2>
      <label className="twb-check">
        <input type="checkbox" checked={on} disabled={action.busy} onChange={(e) => toggle(e.target.checked)} />
        <span>Mostrar siempre las imágenes de todos los correos</span>
      </label>
      <p className="muted">
        Cualquier remitente podrá saber si has abierto su correo, cuándo y desde qué dirección IP, también en los de Correo no deseado. Las direcciones permitidas y las excepciones bloqueadas no se
        aplican mientras esté activado, pero se guardan por si lo desactivas. Vale para todos los dispositivos.
      </p>
      <Feedback message={action.message} />
    </div>
  );
}

interface RemoteImages {
  addresses: string[];
  blocked: string[];
  all: boolean;
}

function PrivacyTab({ mailboxes, onChanged }: { mailboxes: Mailboxes | null; onChanged: () => void }) {
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [allImages, setAllImages] = useState<boolean | null>(null);
  const [trusted, setTrusted] = useState<string[]>([]);
  const [junk, setJunk] = useState<string[]>([]);
  const [rule, setRule] = useState("");
  const [blockAddr, setBlockAddr] = useState("");
  const [trustedRule, setTrustedRule] = useState("");
  const [junkRule, setJunkRule] = useState("");
  const allowAction = useAction();
  const blockAction = useAction();
  const trustedAction = useAction();
  const junkAction = useAction();
  const apply = (r: RemoteImages) => {
    setAddresses(r.addresses);
    setBlocked(r.blocked);
    setAllImages(r.all);
  };
  const applySpam = (r: { trusted: string[]; junk: string[] }) => {
    setTrusted(r.trusted);
    setJunk(r.junk);
  };
  useEffect(() => {
    api<RemoteImages>("/api/remote-images").then(apply);
    api<{ trusted: string[]; junk: string[] }>("/api/spam-rules").then(applySpam);
  }, []);
  const addAllowed = (e: FormEvent) => {
    e.preventDefault();
    void allowAction.run(async () => {
      apply(await api<RemoteImages>("/api/remote-images", { method: "PUT", body: { address: rule.trim(), allowed: true } }));
      setRule("");
      return "Regla añadida.";
    });
  };
  const addBlocked = (e: FormEvent) => {
    e.preventDefault();
    void blockAction.run(async () => {
      apply(await api<RemoteImages>("/api/remote-images", { method: "PUT", body: { address: blockAddr.trim(), blocked: true } }));
      setBlockAddr("");
      return "Excepción bloqueada añadida.";
    });
  };
  const addTrusted = (e: FormEvent) => {
    e.preventDefault();
    void trustedAction.run(async () => {
      applySpam(await api<{ trusted: string[]; junk: string[] }>("/api/spam-rules", { method: "PUT", body: { address: trustedRule.trim(), kind: "trusted" } }));
      setTrustedRule("");
      return "Remitente deseado añadido.";
    });
  };
  const addJunk = (e: FormEvent) => {
    e.preventDefault();
    void junkAction.run(async () => {
      applySpam(await api<{ trusted: string[]; junk: string[] }>("/api/spam-rules", { method: "PUT", body: { address: junkRule.trim(), kind: "junk" } }));
      setJunkRule("");
      return "Remitente no deseado añadido.";
    });
  };
  return (
    <div className="stack">
      {mailboxes && <SenderImagesSetting enabled={mailboxes.senderImages} onChanged={onChanged} />}

      {allImages !== null && <AllRemoteImagesSetting enabled={allImages} onSaved={apply} />}

      <div className="stack small">
        <h2>Remitentes deseados</h2>
        <p className="muted">
          Si un correo de estas direcciones o dominios cae en Correo no deseado, se mueve automáticamente a la bandeja de entrada al sincronizar.
        </p>
        <form className="row wrap" onSubmit={addTrusted}>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="Dirección (ana@universidad.example) o dominio (universidad.example)"
            aria-label="Dirección o dominio deseado"
            value={trustedRule}
            onChange={(e) => setTrustedRule(e.target.value)}
          />
          <button type="submit" className="secondary" disabled={trustedAction.busy || !trustedRule.trim()}>
            Añadir
          </button>
        </form>
        <Feedback message={trustedAction.message} />
        {trusted.length === 0 && <p className="muted">Aún no hay ninguno.</p>}
        <ul className="plain-list">
          {trusted.map((a) => (
            <li key={a}>
              <span>{a.startsWith("*@") ? a.slice(2) : a}</span>
              <button
                className="ghost danger"
                onClick={async () => {
                  applySpam(await api<{ trusted: string[]; junk: string[] }>("/api/spam-rules", { method: "PUT", body: { address: a, kind: "none" } }));
                }}
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="stack small">
        <h2>Remitentes no deseados</h2>
        <p className="muted">
          Los correos nuevos de estas direcciones o dominios que entren en la bandeja de entrada se mueven automáticamente a Correo no deseado.
        </p>
        <form className="row wrap" onSubmit={addJunk}>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="Dirección (spam@ejemplo.com) o dominio (ejemplo.com)"
            aria-label="Dirección o dominio no deseado"
            value={junkRule}
            onChange={(e) => setJunkRule(e.target.value)}
          />
          <button type="submit" className="secondary" disabled={junkAction.busy || !junkRule.trim()}>
            Añadir
          </button>
        </form>
        <Feedback message={junkAction.message} />
        {junk.length === 0 && <p className="muted">Aún no hay ninguno.</p>}
        <ul className="plain-list">
          {junk.map((a) => (
            <li key={a}>
              <span>{a.startsWith("*@") ? a.slice(2) : a}</span>
              <button
                className="ghost"
                onClick={async () => {
                  applySpam(await api<{ trusted: string[]; junk: string[] }>("/api/spam-rules", { method: "PUT", body: { address: a, kind: "none" } }));
                }}
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      </div>

      {allImages === false && (
        <>
          <div className="stack small">
            <h2>Imágenes de fuera permitidas</h2>
            <p className="muted">
              Se bloquean para que el remitente no sepa si has abierto el correo. De estas direcciones o dominios (como <code>universidad.example</code>) se muestran siempre automáticamente.
            </p>
            <form className="row wrap" onSubmit={addAllowed}>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="Dirección (ana@universidad.example) o dominio (universidad.example)"
                aria-label="Dirección o dominio permitido"
                value={rule}
                onChange={(e) => setRule(e.target.value)}
              />
              <button type="submit" className="secondary" disabled={allowAction.busy || !rule.trim()}>
                Añadir
              </button>
            </form>
            <Feedback message={allowAction.message} />
            {addresses?.length === 0 && <p className="muted">Aún no hay ninguno.</p>}
            <ul className="plain-list">
              {addresses?.map((a) => (
                <li key={a}>
                  <span>{a.startsWith("*@") ? a.slice(2) : a}</span>
                  <button
                    className="ghost danger"
                    onClick={async () => {
                      apply(await api<RemoteImages>("/api/remote-images", { method: "PUT", body: { address: a, allowed: false } }));
                    }}
                  >
                    Bloquearlas otra vez
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="stack small">
            <h2>Excepciones bloqueadas</h2>
            <p className="muted">
              Direcciones exactas cuyas imágenes siguen bloqueadas aunque su dominio esté permitido arriba (tienen prioridad sobre el dominio).
            </p>
            <form className="row wrap" onSubmit={addBlocked}>
              <input
                type="email"
                autoComplete="off"
                spellCheck={false}
                placeholder="Dirección exacta (p. ej. boletin@universidad.example)"
                aria-label="Dirección exacta bloqueada"
                value={blockAddr}
                onChange={(e) => setBlockAddr(e.target.value)}
              />
              <button type="submit" className="secondary" disabled={blockAction.busy || !blockAddr.trim()}>
                Bloquear
              </button>
            </form>
            <Feedback message={blockAction.message} />
            {blocked.length === 0 && <p className="muted">No hay excepciones bloqueadas.</p>}
            <ul className="plain-list">
              {blocked.map((a) => (
                <li key={a}>
                  <span>{a}</span>
                  <button
                    className="ghost"
                    onClick={async () => {
                      apply(await api<RemoteImages>("/api/remote-images", { method: "PUT", body: { address: a, blocked: false } }));
                    }}
                  >
                    Quitar excepción
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
