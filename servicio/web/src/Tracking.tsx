// El panel de seguimiento: cuánto se envía, cuánto se responde y quién abre lo enviado con seguimiento (tracking.ts, en el
// servidor). Las aperturas son orientativas, y se dice.

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { api, type MailboxAccount } from "./api";
import { splitAddress } from "./AddressField";
import { ago, longDate, shortDate } from "./format";
import { Icon, type IconName } from "./Icon";
import { accountLabel } from "./names";
import { href, type Route } from "./route";
import { axisTop, byHour, duration, overTime, percent, realOpens, slice, stateOf, summarize, unitFor, type Bucket, type MailState, type TrackedMail, type TrackingReport } from "./tracking";

const PERIODS = [
  { days: 7, name: "Últimos 7 días" },
  { days: 30, name: "Últimos 30 días" },
  { days: 90, name: "Últimos 90 días" },
  { days: 0, name: "Todo" },
];
const PERIOD_KEY = "correo.seguimiento.dias";
const PAGE = 25;

const STATES: Record<MailState, { icon: IconName; text: string }> = {
  opened: { icon: "eye", text: "Abierto" },
  maybe: { icon: "clock", text: "Sin confirmar" },
  unopened: { icon: "mail", text: "Sin abrir" },
};

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>
        <span className="stat-value">{value}</span>
        {note && <span className="stat-note">{note}</span>}
      </dd>
    </div>
  );
}

/** Columnas de una sola serie. Con el ratón, el valor de cada una; con el teclado, las flechas; y todo, en una tabla. */
function Columns({ title, unit, data, every }: { title: string; unit: [string, string]; data: Bucket[]; every: number }) {
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const top = axisTop(Math.max(...data.map((d) => d.value), 0));
  const total = data.reduce((n, d) => n + d.value, 0);
  const say = (n: number) => `${n} ${n === 1 ? unit[0] : unit[1]}`;
  const shown = active === null ? undefined : data[active];
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.min(Math.max((i ?? (step > 0 ? -1 : data.length)) + step, 0), data.length - 1));
  };
  return (
    <figure className="chart" aria-labelledby={id}>
      <figcaption id={id}>{title}</figcaption>
      {total === 0 ? (
        <p className="chart-empty">Nada en este periodo</p>
      ) : (
        <div className="chart-plot">
          <div className="chart-axis" aria-hidden="true">
            <span>{top}</span>
            <span>{top / 2}</span>
            <span>0</span>
          </div>
          <div className="chart-area" tabIndex={0} role="img" aria-label={`${title}: ${say(total)} en total${shown ? `. ${shown.name}: ${say(shown.value)}` : ". Usa las flechas para recorrerlo"}`} onKeyDown={onKey} onBlur={() => setActive(null)} onPointerLeave={() => setActive(null)}>
            {data.map((d, i) => (
              <div key={i} className={i === active ? "chart-slot active" : "chart-slot"} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
                {d.value > 0 && <div className="chart-bar" style={{ height: `${(d.value / top) * 100}%` }} />}
              </div>
            ))}
            {shown && active !== null && (
              <div className="chart-tip" style={{ left: `${((active + 0.5) / data.length) * 100}%`, translate: `${-((active + 0.5) / data.length) * 100}% 0` }}>
                <strong>{say(shown.value)}</strong>
                <span>{shown.name}</span>
              </div>
            )}
          </div>
          <div className="chart-labels" aria-hidden="true">
            {data.map((d, i) => (
              <span key={i}>{i % every === 0 ? d.label : ""}</span>
            ))}
          </div>
        </div>
      )}
      {total > 0 && (
        <details className="chart-table">
          <summary>Ver en una tabla</summary>
          <table>
            <tbody>
              {data
                .filter((d) => d.value)
                .map((d) => (
                  <tr key={d.name}>
                    <th scope="row">{d.name}</th>
                    <td>{d.value}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </details>
      )}
    </figure>
  );
}

function Mail({ mail, go }: { mail: TrackedMail; go: (r: Route) => void }) {
  const state = stateOf(mail);
  const opens = realOpens(mail);
  const to = mail.to.map((a) => splitAddress(a).name || splitAddress(a).address).join(", ");
  const open: Route = { page: "mail", view: "sent", account: mail.account, m: mail.id ?? undefined };
  return (
    <li>
      <details className="tracked">
        <summary>
          <span className={`tracked-state ${state}`}>
            <Icon name={STATES[state].icon} size={18} />
            <span>{state === "opened" ? (opens.length === 1 ? "Abierto 1 vez" : `Abierto ${opens.length} veces`) : STATES[state].text}</span>
          </span>
          <span className="tracked-subject">{mail.subject || "(sin asunto)"}</span>
          <span className="tracked-to">{to}</span>
          <span className="tracked-when">
            {opens.length ? `Última, ${ago(new Date(opens.at(-1)!.at).toISOString())}` : `Enviado: ${shortDate(new Date(mail.sentAt).toISOString())}`}
            {mail.replied && " · Respondido"}
          </span>
        </summary>
        <div className="tracked-detail">
          <p>Enviado el {longDate(new Date(mail.sentAt).toISOString())}</p>
          {mail.opens.length > 0 && (
            <ul>
              {[...mail.opens].reverse().map((o, i) => (
                <li key={i}>
                  {longDate(new Date(o.at).toISOString())} · {o.client}
                  {o.automatic && " (automática: puede que nadie lo haya abierto)"}
                </li>
              ))}
            </ul>
          )}
          {mail.id && (
            <a
              href={href(open)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                go(open);
              }}
            >
              Ver el correo
            </a>
          )}
        </div>
      </details>
    </li>
  );
}

export function TrackingPage({ accounts, version, go, onMenu }: { accounts: MailboxAccount[]; version: number; go: (r: Route) => void; onMenu: () => void }) {
  const [report, setReport] = useState<TrackingReport | { enabled: false } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(() => {
    const saved = Number(localStorage.getItem(PERIOD_KEY) ?? 30);
    return PERIODS.some((p) => p.days === saved) ? saved : 30;
  });
  const [account, setAccount] = useState("");
  const [state, setState] = useState<MailState | "">("");
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    let cancelled = false;
    api<TrackingReport | { enabled: false }>("/api/tracking").then(
      (r) => {
        if (cancelled) return;
        setReport(r);
        setError(null);
      },
      (e: Error) => !cancelled && setError(e.message),
    );
    return () => {
      cancelled = true;
    };
  }, [version]);

  const view = useMemo(() => {
    if (!report?.enabled) return null;
    const part = slice(report, days, account);
    const opens = part.mails.flatMap((m) => realOpens(m).map((o) => o.at));
    return { ...part, summary: summarize(part), unit: unitFor(part.from), sentOver: overTime(part.sent.map((x) => x.at), part.from), opensOver: overTime(opens, part.from), hours: byHour(opens) };
  }, [report, days, account]);
  const mails = view?.mails.filter((m) => !state || stateOf(m) === state) ?? [];

  return (
    <main className="settings">
      <header className="settings-head">
        <button className="icon-button only-narrow-nav" onClick={onMenu} aria-label="Abrir el menú">
          <Icon name="menu" />
        </button>
        <h1>Seguimiento</h1>
      </header>
      {error && <p className="form-error">No se puede cargar: {error}</p>}
      {report && !report.enabled && <p className="muted">El seguimiento no está configurado. En Ajustes › Seguimiento se explica cómo activarlo.</p>}
      {view && (
        <div className="tracking">
          <div className="tracking-filters">
            <select
              value={days}
              aria-label="Periodo"
              onChange={(e) => {
                setDays(Number(e.target.value));
                setLimit(PAGE);
                localStorage.setItem(PERIOD_KEY, e.target.value);
              }}
            >
              {PERIODS.map((p) => (
                <option key={p.days} value={p.days}>
                  {p.name}
                </option>
              ))}
            </select>
            {accounts.length > 1 && (
              <select value={account} aria-label="Cuenta" onChange={(e) => setAccount(e.target.value)}>
                <option value="">Todas las cuentas</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <dl className="stats">
            <Tile label="Enviados" value={String(view.summary.sent)} note="los que hay en Carta" />
            <Tile label="Respondidos" value={percent(view.summary.replied, view.summary.sent)} note={`${view.summary.replied} de ${view.summary.sent}`} />
            <Tile label="Con seguimiento" value={String(view.summary.tracked)} />
            <Tile label="Abiertos" value={percent(view.summary.opened, view.summary.tracked)} note={`${view.summary.opened} de ${view.summary.tracked}`} />
            <Tile label="Tardan en abrirse" value={view.summary.firstOpen === null ? "—" : duration(view.summary.firstOpen)} note="mediana" />
          </dl>

          <div className="charts">
            <Columns title={`Correos enviados por ${view.unit}`} unit={["enviado", "enviados"]} data={view.sentOver} every={Math.ceil(view.sentOver.length / 6)} />
            <Columns title={`Aperturas por ${view.unit}`} unit={["apertura", "aperturas"]} data={view.opensOver} every={Math.ceil(view.opensOver.length / 6)} />
            <Columns title="A qué hora los abren" unit={["apertura", "aperturas"]} data={view.hours} every={4} />
          </div>

          <section className="stack small">
            <div className="tracking-list-head">
              <h2>Correos con seguimiento</h2>
              <select
                value={state}
                aria-label="Estado"
                onChange={(e) => {
                  setState(e.target.value as MailState | "");
                  setLimit(PAGE);
                }}
              >
                <option value="">Todos</option>
                <option value="opened">Abiertos</option>
                <option value="maybe">Sin confirmar</option>
                <option value="unopened">Sin abrir</option>
              </select>
            </div>
            {!mails.length && <p className="muted">{view.mails.length ? "Ninguno con ese estado." : "Ninguno en este periodo. Al escribir un correo, activa «Saber si lo abren» en el menú ⋯."}</p>}
            <ul className="tracked-list">
              {mails.slice(0, limit).map((m) => (
                <Mail key={m.code} mail={m} go={go} />
              ))}
            </ul>
            {mails.length > limit && (
              <button className="ghost self-start" onClick={() => setLimit((n) => n + PAGE)}>
                Ver más
              </button>
            )}
          </section>
          <p className="muted tracking-note">
            Las aperturas son orientativas. Si el programa del destinatario no carga las imágenes, no se ve que lo ha abierto; con varios destinatarios, no se sabe cuál ha sido; y Apple Mail puede cargarlas sin que nadie lo abra: esos salen como «Sin confirmar». Si abres tú la copia de Enviados en otro programa, también puede contar.
          </p>
        </div>
      )}
    </main>
  );
}

/** Ajustes › Seguimiento. */
export function TrackingSettings({ onChanged }: { onChanged: () => void }) {
  const [report, setReport] = useState<TrackingReport | { enabled: false } | null>(null);
  const [test, setTest] = useState<{ state: "busy" | "ok" | "error"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void api<TrackingReport | { enabled: false }>("/api/tracking").then(setReport, (e: Error) => setError(e.message)), []);

  async function tryIt() {
    setTest({ state: "busy", text: "Probando…" });
    try {
      const { id, url } = await api<{ id: string; url: string }>("/api/tracking/test", { method: "POST" });
      const loaded = await new Promise<boolean>((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(false), 15_000);
        const done = (ok: boolean) => () => {
          clearTimeout(timer);
          resolve(ok);
        };
        img.onload = done(true);
        img.onerror = done(false);
        img.referrerPolicy = "no-referrer";
        img.src = url;
      });
      const { seen } = await api<{ seen: boolean }>(`/api/tracking/test/${id}`);
      if (seen && loaded) setTest({ state: "ok", text: "Funciona: este dispositivo ha llegado a la imagen. Si está en la red de tu servidor o en tu VPN, pruébalo también desde otra red, como los datos del móvil: es desde donde la pedirán." });
      else if (loaded) setTest({ state: "error", text: "Esa dirección responde, pero no es Carta quien contesta: revisa a qué puerto apunta el proxy o el túnel." });
      else setTest({ state: "error", text: "No se llega a la imagen. Revisa el DNS, el certificado y que el proxy o el túnel apunte al puerto del seguimiento." });
    } catch (e) {
      setTest({ state: "error", text: (e as Error).message });
    }
  }

  if (error) return <p className="form-error">{error}</p>;
  if (!report) return null;
  return (
    <div className="stack">
      <div className="stack small">
        <h2>Saber si abren tus correos</h2>
        <p className="muted">Los correos que envíes con seguimiento llevan al final una imagen invisible. Cuando el destinatario los abre, su programa la pide a tu servidor, y lo ves en Seguimiento. Se guarda la hora y el tipo de programa, no la dirección IP.</p>
      </div>
      {!report.enabled ? (
        <div className="stack small">
          <h2>No está configurado</h2>
          <p>
            La imagen tiene que poder pedirse desde internet, así que necesita una dirección pública propia. Se publica solo un puerto que no da acceso a la app ni al correo. Pon la dirección en <code>MAIL_TRACKING_URL</code>, en el <code>.env</code> del servidor.
          </p>
          <p>
            <a href="https://github.com/SantiagoSchez/carta#seguimiento-de-aperturas-opcional" target="_blank" rel="noopener noreferrer">
              Cómo configurarlo
            </a>
          </p>
        </div>
      ) : (
        <>
          <label className="twb-check">
            <input
              type="checkbox"
              checked={report.byDefault}
              onChange={(e) => {
                const byDefault = e.target.checked;
                setReport({ ...report, byDefault });
                void api("/api/tracking", { method: "PUT", body: { byDefault } }).then(onChanged, (err: Error) => {
                  setReport({ ...report, byDefault: !byDefault });
                  setError(err.message);
                });
              }}
            />
            <span>Activar el seguimiento en todos los correos nuevos. Se puede quitar en cada uno.</span>
          </label>
          <div className="stack small">
            <h2>Dirección pública</h2>
            <p>
              <code>{report.url}</code>
            </p>
            <button className="ghost self-start" disabled={test?.state === "busy"} onClick={() => void tryIt()}>
              Probar
            </button>
            {test && (
              <p role="status" className={test.state === "error" ? "form-error" : "muted"}>
                {test.text}
              </p>
            )}
          </div>
        </>
      )}
      <p className="muted">El destinatario no ve ningún aviso. Según dónde esté y para qué lo uses, puede que tengas que informarle o pedirle permiso.</p>
    </div>
  );
}
