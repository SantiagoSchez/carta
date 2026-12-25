// Escribir un correo: nuevo, respuesta, respuesta a todos, reenvío o un borrador que se retoma (también los de
// Claude). Ocupa el sitio del lector. Lo escrito se guarda solo en Borradores del servidor (y se ve en Outlook) nada más
// empezar, a los pocos segundos de dejar de escribir, al salir de la app y al cerrar. Enviar lo pasa a la bandeja de salida de Shell, que espera
// unos segundos por si se deshace.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, partUrl, uploadUrl, type MailboxAccount, type PgpRecipientCheck } from "./api";
import { AddressField, splitAddress, validAddress } from "./AddressField";
import { Editor, type EditorHandle } from "./Editor";
import { accountColor, bytes, previewable } from "./format";
import { Icon, type IconName } from "./Icon";
import { MenuButton, MenuItem } from "./Menu";
import { accountLabel } from "./names";
import { ScheduleDialog } from "./Scheduled";
import { loadShortcuts, shortcutFor } from "./shortcuts";

// Las fuentes que ofrece Outlook y se ven en casi cualquier equipo; Aptos, con sus nombres alternativos.
const FONTS: [string, string][] = [
  ["Aptos", "Aptos, Aptos_EmbeddedFont, Aptos_MSFontService, Calibri, Helvetica, sans-serif"],
  ["Calibri", "Calibri, Helvetica, sans-serif"],
  ["Arial", "Arial, Helvetica, sans-serif"],
  ["Verdana", "Verdana, Geneva, sans-serif"],
  ["Tahoma", "Tahoma, Verdana, sans-serif"],
  ["Trebuchet MS", "'Trebuchet MS', Helvetica, sans-serif"],
  ["Georgia", "Georgia, serif"],
  ["Times New Roman", "'Times New Roman', Times, serif"],
  ["Courier New", "'Courier New', Courier, monospace"],
];

export type ComposeMode = "new" | "reply" | "replyall" | "forward" | "draft";
export type AttachmentRef = { upload: string } | { message: string; part: string };

export interface ComposeStart {
  account: string;
  font: { family: string; size: string };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  attachments: { ref: AttachmentRef; filename: string; size: number; contentType: string }[];
  replyTo?: string;
  forwardOf?: string;
  thread?: { inReplyTo: string | null; references: string | null };
  replaces?: { id: string | null; messageId: string | null; account?: string };
  /** Imágenes de las firmas enlazadas por URL: el editor las deja cargar (y nada más de fuera). */
  signatureImages?: string[];
  /** Estado PGP de la cuenta. */
  pgp?: { available: boolean; signByDefault: boolean; fingerprint?: string };
  /** Opciones PGP elegidas (conservadas al deshacer un envío). */
  pgpChoice?: { sign: boolean; encrypt: boolean };
  /** Seguimiento elegido (conservado al deshacer un envío). */
  trackChoice?: boolean;
}

export interface Outgoing {
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  replyTo?: string;
  forwardOf?: string;
  thread?: { inReplyTo: string | null; references: string | null };
  attachments: AttachmentRef[];
  replaces?: { id: string | null; messageId: string | null; account?: string };
  pgp?: { sign?: boolean; encrypt?: boolean };
  track?: boolean;
}

/** Lo que hace falta para volver a abrir el editor tal cual (al deshacer un envío o si falla). */
export interface ComposeSnapshot {
  spec: string;
  start: ComposeStart;
}

/** «new», «reply:<id>», «replyall:<id>», «forward:<id>», «draft:<id>». */
export function parseSpec(spec: string): { mode: ComposeMode; id?: string } {
  const [mode, ...rest] = spec.split(":");
  return { mode: (["new", "reply", "replyall", "forward", "draft"].includes(mode!) ? mode : "new") as ComposeMode, id: rest.join(":") || undefined };
}

interface Attachment {
  key: string;
  ref: AttachmentRef | null;
  filename: string;
  size: number;
  error?: string;
}

const MAX_TOTAL = 25 * 1024 * 1024;
const FIRST_SAVE_MS = 1000; // el borrador se crea al empezar a escribir, sin esperar a que se pare
const AUTOSAVE_MS = 6000; // después, al dejar de escribir…
const MAX_UNSAVED_MS = 20_000; // …y como mucho cada tanto, si no se para
let keys = 0;

async function upload(file: File): Promise<AttachmentRef> {
  const res = await fetch(`/api/uploads?filename=${encodeURIComponent(file.name)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Mail-Client": "pwa", "Content-Type": "application/octet-stream" },
    body: file,
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !data.id) throw new Error(data.error ?? `Error ${res.status}`);
  return { upload: data.id };
}

function attachmentUrl(ref: AttachmentRef, download = false): string {
  return "upload" in ref ? uploadUrl(ref.upload, download) : partUrl(ref.message, ref.part, download);
}

/** Las firmas para abrir esos adjuntos en otra ventana, que en el móvil no lleva la sesión. Se piden antes de pulsar: un
 *  enlace que espera una respuesta lo bloquea el navegador. */
function useViewKeys(files: { ref: AttachmentRef | null; filename: string }[]): Record<string, string> {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const paths = JSON.stringify(files.flatMap((f) => (f.ref && previewable(f.filename) ? [attachmentUrl(f.ref)] : [])));
  useEffect(() => {
    if (paths === "[]") return;
    const ask = () => void api<{ keys: Record<string, string> }>("/api/view-keys", { method: "POST", body: { paths: JSON.parse(paths) } }).then((r) => setKeys(r.keys), () => undefined);
    // Caducan a las dos horas; al volver a la app se piden otra vez, que el temporizador puede haberse parado.
    const onVisible = () => document.visibilityState === "visible" && ask();
    ask();
    const timer = window.setInterval(ask, 60 * 60_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [paths]);
  return keys;
}

const TITLES: Record<ComposeMode, string> = { new: "Correo nuevo", reply: "Responder", replyall: "Responder a todos", forward: "Reenviar", draft: "Borrador" };

interface Props {
  spec: string;
  defaultAccount?: string;
  accounts: MailboxAccount[];
  /** El seguimiento de aperturas: si se puede y si va activado de fábrica. */
  tracking?: { enabled: boolean; byDefault: boolean };
  restore: ComposeSnapshot | null;
  onClose: (message?: string) => void;
  /** Con `at`, no se envía: se programa para esa hora. */
  onSend: (payload: Outgoing, snapshot: ComposeSnapshot, at?: Date) => void;
  onDraftSaved?: (draftId: string) => void;
  say: (text: string, error?: boolean) => void;
}

export function Composer(props: Props) {
  const { spec, defaultAccount, restore } = props;
  const [start, setStart] = useState<ComposeStart | null>(restore?.spec === spec ? restore.start : null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (restore?.spec === spec) return;
    const { mode, id } = parseSpec(spec);
    const q = new URLSearchParams({ mode, ...(id ? { id } : {}), ...(mode === "new" && defaultAccount ? { account: defaultAccount } : {}) });
    let cancelled = false;
    api<ComposeStart>(`/api/compose?${q}`).then(
      (s) => !cancelled && setStart(s),
      (e: Error) => !cancelled && setError(e.message),
    );
    return () => {
      cancelled = true;
    };
    // Solo se pide al montar cada sesión de redacción (Shell cambia la key cuando se abre otra).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error)
    return (
      <section className="reader-pane composer" aria-label="Escribir">
        <div className="reader-toolbar">
          <button className="tool" onClick={() => props.onClose()}>
            <Icon name="back" />
            <span>Volver</span>
          </button>
        </div>
        <p className="reader-note error">No se puede abrir el editor: {error}</p>
      </section>
    );
  if (!start)
    return (
      <section className="reader-pane composer" aria-label="Escribir">
        <p className="reader-note">Preparando…</p>
      </section>
    );
  return <ComposerForm {...props} start={start} />;
}

/** Una opción activada, a la vista bajo el asunto. */
function Option({ icon, name, onRemove }: { icon: IconName; name: string; onRemove: () => void }) {
  return (
    <li>
      <Icon name={icon} size={16} />
      {name}
      <button type="button" aria-label={`Quitar: ${name}`} title="Quitar" onClick={onRemove}>
        <Icon name="close" size={14} />
      </button>
    </li>
  );
}

function ComposerForm({ spec, accounts, tracking, start, onClose, onSend, onDraftSaved, say }: Props & { start: ComposeStart }) {
  const { mode } = parseSpec(spec);
  const [account, setAccount] = useState(start.account);
  const [to, setTo] = useState(start.to);
  const [cc, setCc] = useState(start.cc);
  const [bcc, setBcc] = useState(start.bcc);
  const [showCc, setShowCc] = useState(start.cc.length > 0);
  const [showBcc, setShowBcc] = useState(start.bcc.length > 0);
  const [subject, setSubject] = useState(start.subject);
  const [files, setFiles] = useState<Attachment[]>(() => start.attachments.map((a) => ({ key: `a${keys++}`, ref: a.ref, filename: a.filename, size: a.size })));
  const [pgpInfo, setPgpInfo] = useState(() => start.pgp ?? { available: false, signByDefault: false });
  const [pgpSign, setPgpSign] = useState(() => start.pgpChoice?.sign ?? (!!start.pgp?.available && !!start.pgp?.signByDefault));
  const [pgpEncrypt, setPgpEncrypt] = useState(() => start.pgpChoice?.encrypt ?? false);
  // Hasta que se toca el botón, lo que digan los ajustes, que pueden llegar después de abrirse el editor.
  const [trackChoice, setTrackChoice] = useState(start.trackChoice);
  const track = !!tracking?.enabled && !pgpEncrypt && (trackChoice ?? tracking.byDefault);
  const [keyCheck, setKeyCheck] = useState<PgpRecipientCheck | null>(null);
  const [checkingKeys, setCheckingKeys] = useState(false);
  const [status, setStatus] = useState<string>("");
  const viewKeys = useViewKeys(files);
  const viewUrl = (ref: AttachmentRef) => {
    const url = attachmentUrl(ref);
    return viewKeys[url] ? `${url}?key=${encodeURIComponent(viewKeys[url])}` : url;
  };
  const editor = useRef<EditorHandle>(null);
  const subjectInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  // Solo cuenta en el móvil: en pantallas anchas el formato está siempre a la vista.
  const [showFormat, setShowFormat] = useState(false);

  // Lo último de todo, para los temporizadores y el desmontaje (al desmontar, editor.current ya es null).
  const latest = useRef({ account, to, cc, bcc, subject, files, pgpSign, pgpEncrypt, track });
  latest.current = { account, to, cc, bcc, subject, files, pgpSign, pgpEncrypt, track };
  const latestHtml = useRef(start.html);
  const draft = useRef(start.replaces ?? null);
  const dirty = useRef(false);
  const changes = useRef(0);
  const unsavedSince = useRef(0);
  const saving = useRef<Promise<void> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const closed = useRef(false);
  const unmounted = useRef(false);

  const payload = useCallback((): Outgoing => {
    const l = latest.current;
    return {
      account: l.account,
      to: l.to,
      cc: l.cc,
      bcc: l.bcc,
      subject: l.subject,
      html: editor.current?.html() ?? latestHtml.current,
      ...(start.replyTo ? { replyTo: start.replyTo } : {}),
      ...(start.forwardOf ? { forwardOf: start.forwardOf } : {}),
      ...(start.thread ? { thread: start.thread } : {}),
      attachments: l.files.flatMap((f) => (f.ref ? [f.ref] : [])),
      ...(draft.current ? { replaces: draft.current } : {}),
      ...(l.pgpSign || l.pgpEncrypt ? { pgp: { sign: l.pgpSign, encrypt: l.pgpEncrypt } } : {}),
      ...(l.track ? { track: true } : {}),
    };
  }, [start]);

  const save = useCallback(
    async (fromUnmount = false): Promise<void> => {
      if (latest.current.pgpEncrypt) return;
      // Foto de lo escrito antes de esperar un guardado anterior: al desmontar el iframe ya no existe.
      const snap = { ...latest.current, html: editor.current?.html() ?? latestHtml.current };
      if (saving.current) await saving.current.catch(() => undefined);
      if (!dirty.current) return;
      const seq = changes.current;
      if (!unmounted.current) setStatus("Guardando…");
      const body: Outgoing = {
        account: snap.account,
        to: snap.to,
        cc: snap.cc,
        bcc: snap.bcc,
        subject: snap.subject,
        html: snap.html,
        ...(start.replyTo ? { replyTo: start.replyTo } : {}),
        ...(start.forwardOf ? { forwardOf: start.forwardOf } : {}),
        ...(start.thread ? { thread: start.thread } : {}),
        attachments: snap.files.flatMap((f) => (f.ref ? [f.ref] : [])),
        ...(draft.current ? { replaces: draft.current } : {}),
        ...(snap.pgpSign || snap.pgpEncrypt ? { pgp: { sign: snap.pgpSign, encrypt: snap.pgpEncrypt } } : {}),
      };
      const job = api<{ draftId: string | null; messageId: string }>("/api/compose/draft", { method: "POST", body }).then((r) => {
        draft.current = { id: r.draftId, messageId: r.messageId, account: snap.account };
        if (changes.current === seq) dirty.current = false;
        if (!unmounted.current) {
          setStatus(`Guardado ${new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`);
          if (r.draftId && !closed.current) onDraftSaved?.(r.draftId);
        }
      });
      saving.current = job;
      try {
        await job;
      } catch (e) {
        if (!unmounted.current) setStatus("No se ha guardado");
        else if (fromUnmount) say(`No se ha podido guardar el borrador: ${(e as Error).message}`, true);
        throw e;
      } finally {
        if (saving.current === job) saving.current = null;
      }
    },
    [start, onDraftSaved, say],
  );

  const changed = useCallback(() => {
    if (closed.current) return;
    if (!dirty.current || !unsavedSince.current) unsavedSince.current = Date.now();
    dirty.current = true;
    changes.current++;
    clearTimeout(timer.current);
    if (latest.current.pgpEncrypt) return;
    const elapsed = Date.now() - unsavedSince.current;
    const wait = draft.current || saving.current ? Math.min(AUTOSAVE_MS, MAX_UNSAVED_MS - elapsed) : FIRST_SAVE_MS - elapsed;
    timer.current = window.setTimeout(() => {
      unsavedSince.current = 0;
      void save().catch(() => undefined);
    }, Math.max(wait, 0));
  }, [save]);

  // Al salir de la app (otra app, un adjunto en otra ventana, bloquear el móvil) se guarda ya: puede que no se vuelva.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden" || !dirty.current || closed.current) return;
      clearTimeout(timer.current);
      void save().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [save]);

  const onEditorChange = useCallback(
    (html: string) => {
      latestHtml.current = html;
      changed();
    },
    [changed],
  );

  const checkRecipientKeys = useCallback(async (recipients: string[]) => {
    const valid = recipients.filter(validAddress).map((a) => splitAddress(a).address.toLowerCase());
    const unique = [...new Set(valid)];
    if (!unique.length) {
      setKeyCheck(null);
      setCheckingKeys(false);
      return null;
    }
    setCheckingKeys(true);
    try {
      const r = await api<PgpRecipientCheck>("/api/pgp/check", { method: "POST", body: { recipients: unique, lookup: true } });
      setKeyCheck(r);
      return r;
    } catch {
      return null;
    } finally {
      setCheckingKeys(false);
    }
  }, []);

  useEffect(() => {
    if (!pgpEncrypt) {
      setKeyCheck(null);
      setCheckingKeys(false);
      return;
    }
    clearTimeout(timer.current);
    const list = [...to, ...cc];
    const t = window.setTimeout(() => void checkRecipientKeys(list), 350);
    return () => clearTimeout(t);
  }, [pgpEncrypt, to, cc, checkRecipientKeys]);

  // Si se va a otro sitio sin cerrar (otro correo de la lista, otra carpeta), lo escrito se guarda igual (salvo si va cifrado).
  useEffect(
    () => () => {
      unmounted.current = true;
      clearTimeout(timer.current);
      if (!closed.current && dirty.current && !latest.current.pgpEncrypt) void save(true).catch(() => undefined);
    },
    [save],
  );
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current && !closed.current) e.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, []);

  // Tras pintar el editor, el cursor va a Para si está vacío y, si no, al cuerpo.
  useEffect(() => {
    if (to.length) setTimeout(() => editor.current?.focus(), 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setter(v);
      changed();
    };

  async function addFiles(list: File[]) {
    const total = latest.current.files.reduce((n, f) => n + f.size, 0) + list.reduce((n, f) => n + f.size, 0);
    if (total > MAX_TOTAL) {
      say("Los adjuntos pasan de 25 MB, el máximo de un correo", true);
      return;
    }
    const fresh = list.map((f) => ({ key: `a${keys++}`, ref: null, filename: f.name, size: f.size, file: f }));
    setFiles((prev) => [...prev, ...fresh.map(({ file: _f, ...a }) => a)]);
    await Promise.all(
      fresh.map(async (f) => {
        try {
          const ref = await upload(f.file);
          setFiles((prev) => prev.map((x) => (x.key === f.key ? { ...x, ref } : x)));
          changed();
        } catch (e) {
          setFiles((prev) => prev.map((x) => (x.key === f.key ? { ...x, error: (e as Error).message } : x)));
        }
      }),
    );
  }

  async function changeAccount(id: string) {
    setAccount(id);
    changed();
    try {
      const fresh = await api<ComposeStart>(`/api/compose?mode=new&account=${encodeURIComponent(id)}`);
      editor.current?.replaceSignature(fresh.html);
      const info = fresh.pgp ?? { available: false, signByDefault: false };
      setPgpInfo(info);
      setPgpSign(info.available && info.signByDefault);
    } catch {
      // Sin firma nueva se queda la que había.
    }
  }

  /** El atajo de enviar (Ctrl+Intro, si no se ha cambiado), en el asunto y en el cuerpo. */
  function sendKey(e: KeyboardEvent): boolean {
    if (!shortcutFor(e, loadShortcuts(), (id) => id === "send")) return false;
    if (!e.repeat) void send();
    return true;
  }

  const sending = useRef(false);
  const [scheduling, setScheduling] = useState(false);
  /** `at`: cuándo programarlo; «ask», comprobarlo todo y preguntar la hora; sin él, enviarlo. */
  async function send(at?: Date | "ask") {
    // Dos pulsaciones seguidas, mientras se comprueba o se guarda algo, no lo envían dos veces.
    if (sending.current || closed.current) return;
    sending.current = true;
    try {
      if (at === "ask") {
        if (latest.current.pgpEncrypt) say("Un correo marcado para cifrar no se puede programar: hasta su hora estaría sin cifrar en el servidor", true);
        else if (await ready()) setScheduling(true);
      } else if (at || (await ready())) await deliver(at);
    } finally {
      sending.current = false;
    }
  }

  /** ¿Se puede enviar tal como está? Si no, dice por qué. */
  async function ready(): Promise<boolean> {
    const problem = await findProblem();
    if (problem) say(problem, true);
    return !problem && (!!latest.current.subject.trim() || confirm("¿Enviar sin asunto?"));
  }

  async function findProblem(): Promise<string | null> {
    const l = latest.current;
    if (l.files.some((f) => !f.ref && !f.error)) return "Espera a que terminen de subir los adjuntos";
    if (l.files.some((f) => f.error)) return "Quita los adjuntos que no se han podido subir";
    const all = [...l.to, ...l.cc, ...l.bcc];
    if (!all.length) return "Falta a quién enviarlo";
    const bad = all.find((a) => !validAddress(a));
    if (bad) return `«${splitAddress(bad).address}» no es una dirección de correo`;
    if (l.pgpSign && !pgpInfo.available) return "Esta cuenta no tiene clave PGP: configúrala en Ajustes › PGP";
    if (l.pgpEncrypt) {
      if (l.bcc.length > 0) return "No se puede cifrar un correo con CCO (delataría al destinatario oculto)";
      const res = await checkRecipientKeys([...l.to, ...l.cc]);
      if (!res) return "No se han podido comprobar las claves públicas de los destinatarios";
      if (res.missing.length) return `Falta clave pública PGP de: ${res.missing.join(", ")}`;
    }
    return null;
  }

  async function deliver(at?: Date) {
    clearTimeout(timer.current);
    if (saving.current) await saving.current.catch(() => undefined);
    closed.current = true;
    const l = latest.current;
    const body = payload();
    const snapshot: ComposeSnapshot = {
      spec,
      start: {
        ...start,
        account: l.account,
        to: l.to,
        cc: l.cc,
        bcc: l.bcc,
        subject: l.subject,
        html: body.html,
        attachments: l.files.flatMap((f) => (f.ref ? [{ ref: f.ref, filename: f.filename, size: f.size, contentType: "" }] : [])),
        replaces: draft.current ?? undefined,
        pgp: pgpInfo,
        pgpChoice: { sign: l.pgpSign, encrypt: l.pgpEncrypt },
        trackChoice,
      },
    };
    onSend(body, snapshot, at);
  }

  async function close() {
    clearTimeout(timer.current);
    if (latest.current.pgpEncrypt) {
      if (dirty.current && !confirm("Este correo está marcado para cifrar y no se guarda en Borradores en claro. ¿Cerrar y descartarlo?")) return;
      closed.current = true;
      onClose();
      return;
    }
    if (dirty.current) {
      try {
        await save();
      } catch (e) {
        if (!confirm(`No se ha podido guardar el borrador (${(e as Error).message}). ¿Cerrar igualmente y perder lo escrito?`)) return;
      }
      closed.current = true;
      onClose("Guardado en Borradores");
      return;
    }
    if (saving.current) await saving.current.catch(() => undefined);
    closed.current = true;
    onClose();
  }

  async function discard() {
    if ((dirty.current || draft.current) && !confirm("¿Descartar este correo? Se borra también su borrador.")) return;
    closed.current = true;
    clearTimeout(timer.current);
    if (saving.current) await saving.current.catch(() => undefined);
    if (draft.current) {
      try {
        await api("/api/compose/discard", { method: "POST", body: { account: latest.current.account, replaces: draft.current } });
      } catch (e) {
        say(`No se ha podido borrar el borrador: ${(e as Error).message}`, true);
      }
    }
    onClose(draft.current ? "Descartado" : undefined);
  }

  const fmt = (cmd: string, value?: string) => () => editor.current?.exec(cmd, value);
  const tool = (icon: IconName, label: string, run: () => void) => (
    <button type="button" className="icon-button small" title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      <Icon name={icon} size={18} />
    </button>
  );
  const acc = accounts.find((a) => a.id === account);
  // Lo que responde a otro correo sale de la cuenta que lo recibió, también si se retoma desde Borradores.
  const canChangeAccount = accounts.length > 1 && (mode === "new" || (mode === "draft" && !start.replyTo && !start.thread?.inReplyTo));

  return (
    <section
      className="reader-pane composer"
      aria-label={TITLES[mode]}
      // Sobre el texto, las imágenes se insertan (Editor.tsx); en el resto del editor, todo se adjunta.
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="reader-toolbar">
        <button className="icon-button" onClick={() => void close()} aria-label="Cerrar y guardar en Borradores" title="Cerrar (se guarda en Borradores)">
          <span className="only-narrow">
            <Icon name="back" />
          </span>
          <span className="only-wide">
            <Icon name="close" />
          </span>
        </button>
        <span className="compose-status" role="status">
          {pgpEncrypt ? "Cifrado: sin borrador" : status}
        </span>
        <MenuButton label="Más opciones del correo" text="Más" icon="more" className="tool">
          <MenuItem icon="shield" checked={pgpSign} disabled={!pgpInfo.available} note={pgpInfo.available ? undefined : "Configura tu clave en Ajustes › PGP"} onClick={() => setPgpSign(!pgpSign)}>
            Firmar con PGP
          </MenuItem>
          <MenuItem icon="lock" checked={pgpEncrypt} onClick={() => setPgpEncrypt(!pgpEncrypt)}>
            Cifrar con PGP
          </MenuItem>
          {tracking?.enabled && (
            <MenuItem icon="eye" checked={track} disabled={pgpEncrypt} note={pgpEncrypt ? "Un correo cifrado no lo lleva" : undefined} onClick={() => setTrackChoice(!track)}>
              Saber si lo abren
            </MenuItem>
          )}
          <hr />
          <MenuItem icon="trash" danger onClick={() => void discard()}>
            Descartar
          </MenuItem>
        </MenuButton>
        <div className="send-split">
          <button className="primary send-button" onClick={() => void send()}>
            <Icon name="sent" size={18} />
            <span>Enviar</span>
          </button>
          <MenuButton label="Más formas de enviar" icon="down" className="primary send-more">
            <MenuItem icon="clock" onClick={() => void send("ask")}>
              Programar el envío
            </MenuItem>
          </MenuButton>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <input
          ref={imageInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void editor.current?.insertImages([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      <div className="composer-body">
        <div className="composer-fields" style={{ "--acc": accountColor(acc?.color) } as React.CSSProperties}>
          <div className="compose-from">
            <span className="field-label">De</span>
            {canChangeAccount ? (
              <select value={account} onChange={(e) => void changeAccount(e.target.value)} aria-label="Cuenta desde la que se envía">
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="compose-account">
                <span className="account-dot" aria-hidden="true" />
                {acc ? accountLabel(acc) : account}
              </span>
            )}
          </div>
          <AddressField
            label="Para"
            value={to}
            onChange={set(setTo)}
            autoFocus={!to.length}
            extra={
              // Fuera del orden de Tab (tabIndex -1): de Para se pasa al asunto y de ahí al cuerpo.
              <span className="cc-toggles">
                {!showCc && (
                  <button type="button" className="link-button" tabIndex={-1} onClick={() => setShowCc(true)}>
                    CC
                  </button>
                )}
                {!showBcc && (
                  <button type="button" className="link-button" tabIndex={-1} onClick={() => setShowBcc(true)}>
                    CCO
                  </button>
                )}
              </span>
            }
          />
          {showCc && <AddressField label="CC" value={cc} onChange={set(setCc)} />}
          {showBcc && <AddressField label="CCO" value={bcc} onChange={set(setBcc)} />}
          <div className="compose-subject">
            <label htmlFor="compose-subject" className="field-label">
              Asunto
            </label>
            <input
              id="compose-subject"
              ref={subjectInput}
              value={subject}
              onChange={(e) => set(setSubject)(e.target.value)}
              onKeyDown={(e) => {
                if (sendKey(e.nativeEvent)) return e.preventDefault();
                // Del asunto, Tab lleva al cuerpo sin pasar por la barra de formato (como en Outlook).
                if (e.key === "Tab" && !e.shiftKey) {
                  e.preventDefault();
                  editor.current?.focus();
                }
              }}
              autoComplete="off"
            />
          </div>
        </div>

        {(pgpSign || pgpEncrypt || track) && (
          <ul className="compose-options" aria-label="Opciones activadas">
            {pgpSign && <Option icon="shieldCheck" name="Firmado" onRemove={() => setPgpSign(false)} />}
            {pgpEncrypt && <Option icon="lock" name="Cifrado" onRemove={() => setPgpEncrypt(false)} />}
            {track && <Option icon="eye" name="Con seguimiento" onRemove={() => setTrackChoice(false)} />}
          </ul>
        )}

        {pgpEncrypt && (
          <div className={`pgp-banner ${bcc.length > 0 || (keyCheck && keyCheck.missing.length > 0) ? "warn" : keyCheck && keyCheck.found.length > 0 ? "ok" : ""}`} role="status">
            <Icon name="lock" size={16} />
            <p>
              {bcc.length > 0
                ? "Quita el CCO para poder cifrar este correo (delataría al destinatario oculto)."
                : ![...to, ...cc].some(validAddress)
                  ? "Cifrado PGP activo: añade destinatarios para comprobar sus claves públicas."
                  : checkingKeys
                    ? "Buscando claves públicas (llavero, WKD y keys.openpgp.org)…"
                    : keyCheck?.missing.length
                      ? `Falta la clave pública de: ${keyCheck.missing.join(", ")}. Impórtala en Ajustes › PGP.`
                      : keyCheck?.found.length
                        ? `Listo para cifrar a ${keyCheck.found.length} ${keyCheck.found.length === 1 ? "destinatario" : "destinatarios"}${!pgpInfo.available ? " (configura tu clave en Ajustes › PGP para poder leer la copia en Enviados)" : ""}.`
                        : "Cifrado PGP activo."}
            </p>
            {keyCheck && keyCheck.missing.length > 0 && !checkingKeys && (
              <button type="button" onClick={() => void checkRecipientKeys([...to, ...cc])}>
                Reintentar
              </button>
            )}
          </div>
        )}

        {files.length > 0 && (
          <ul className="compose-files">
            {files.map((f) => (
              <li key={f.key} className={f.error ? "error" : f.ref ? "" : "uploading"} title={f.error ?? f.filename}>
                <Icon name="clip" size={16} />
                {f.ref ? (
                  // Lo que el navegador sabe enseñar se abre en otra pestaña; lo demás se descarga.
                  <a
                    className="att-name"
                    href={previewable(f.filename) ? viewUrl(f.ref) : attachmentUrl(f.ref, true)}
                    title={previewable(f.filename) ? `Ver ${f.filename}` : `Descargar ${f.filename}`}
                    {...(previewable(f.filename) ? { target: "_blank", rel: "noopener" } : { download: f.filename })}
                  >
                    {f.filename}
                  </a>
                ) : (
                  <span className="att-name">{f.filename}</span>
                )}
                <span className="att-size">{f.error ? "No se ha subido" : f.ref ? bytes(f.size) : "Subiendo…"}</span>
                <button
                  type="button"
                  className="icon-button small"
                  aria-label={`Quitar ${f.filename}`}
                  onClick={() => {
                    setFiles((prev) => prev.filter((x) => x.key !== f.key));
                    changed();
                  }}
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="format-bar">
          <div className="insert-tools">
            <button type="button" className="tool" onClick={() => fileInput.current?.click()}>
              <Icon name="clip" size={18} />
              <span>Adjuntar</span>
            </button>
            <button type="button" className="tool" title="Insertar una imagen en el texto" onMouseDown={(e) => e.preventDefault()} onClick={() => imageInput.current?.click()}>
              <Icon name="image" size={18} />
              <span>Imagen</span>
            </button>
            <button type="button" className={`tool format-toggle ${showFormat ? "active" : ""}`} aria-expanded={showFormat} onMouseDown={(e) => e.preventDefault()} onClick={() => setShowFormat(!showFormat)}>
              <Icon name="textColor" size={18} />
              <span>Formato</span>
            </button>
          </div>
          <div className={`format-tools ${showFormat ? "open" : ""}`} role="toolbar" aria-label="Formato">
            <button type="button" className="icon-button small fmt-letter" title="Negrita (Ctrl+B)" aria-label="Negrita" onMouseDown={(e) => e.preventDefault()} onClick={fmt("bold")}>
              <b>N</b>
            </button>
            <button type="button" className="icon-button small fmt-letter" title="Cursiva (Ctrl+I)" aria-label="Cursiva" onMouseDown={(e) => e.preventDefault()} onClick={fmt("italic")}>
              <i>K</i>
            </button>
            <button type="button" className="icon-button small fmt-letter" title="Subrayado (Ctrl+U)" aria-label="Subrayado" onMouseDown={(e) => e.preventDefault()} onClick={fmt("underline")}>
              <u>S</u>
            </button>
            <select
              className="fmt-size fmt-font"
              aria-label="Fuente"
              title="Fuente"
              value=""
              onChange={(e) => {
                if (e.target.value) editor.current?.exec("fontName", e.target.value);
              }}
            >
              <option value="">Fuente</option>
              {FONTS.map(([name, family]) => (
                <option key={name} value={family} style={{ fontFamily: family }}>
                  {name}
                </option>
              ))}
            </select>
            <select
              className="fmt-size"
              aria-label="Tamaño de la letra"
              value=""
              onChange={(e) => {
                if (e.target.value) editor.current?.exec("fontSize", e.target.value);
              }}
            >
              <option value="">Tamaño</option>
              <option value="2">Pequeño</option>
              <option value="3">Normal</option>
              <option value="5">Grande</option>
              <option value="6">Muy grande</option>
            </select>
            <label className="icon-button small fmt-color" title="Color de la letra" onMouseDown={(e) => e.stopPropagation()}>
              <Icon name="textColor" size={18} />
              <input type="color" aria-label="Color de la letra" defaultValue="#c00000" onChange={(e) => editor.current?.exec("foreColor", e.target.value)} />
            </label>
            {tool("highlight", "Resaltar", fmt("hiliteColor", "#ffff00"))}
            {tool("listBullet", "Viñetas", fmt("insertUnorderedList"))}
            {tool("listNumber", "Numeración", fmt("insertOrderedList"))}
            {tool("outdent", "Reducir sangría", fmt("outdent"))}
            {tool("indent", "Aumentar sangría", fmt("indent"))}
            {tool("link", "Enlace (Ctrl+K)", () => {
              const url = prompt("Dirección del enlace");
              if (url) editor.current?.exec("createLink", /^[a-z]+:/i.test(url) ? url : `https://${url}`);
            })}
            {tool("clearFormat", "Quitar el formato", fmt("removeFormat"))}
          </div>
        </div>

        <Editor ref={editor} initial={start.html} font={start.font} images={start.signatureImages ?? []} onChange={onEditorChange} onFiles={(f) => void addFiles(f)} onKey={sendKey} onBack={() => subjectInput.current?.focus()} label="Cuerpo del correo" />
      </div>
      {scheduling && (
        <ScheduleDialog
          onClose={() => setScheduling(false)}
          onPick={(at) => {
            setScheduling(false);
            void send(at);
          }}
        />
      )}
    </section>
  );
}
