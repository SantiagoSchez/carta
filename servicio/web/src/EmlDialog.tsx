// Visor modal del correo original (.eml / RFC 5322), con opción para copiarlo y descargarlo.

import { useEffect, useRef, useState } from "react";
import { emlUrl, fetchFile, saveBlob, type FullMessage } from "./api";
import { bytes } from "./format";
import { Icon } from "./Icon";
import { useDialog } from "./modals";

const PREVIEW_LIMIT = 512 * 1024;

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text;
  document.body.append(t);
  t.select();
  document.execCommand("copy");
  t.remove();
}

interface Props {
  msg: Pick<FullMessage, "id" | "subject">;
  onClose: () => void;
}

export function EmlDialog({ msg, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<{ blob: Blob; filename: string } | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  useDialog(ref);
  useEffect(() => {
    const ac = new AbortController();
    const fallback = `${(msg.subject || "correo").replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").trim() || "correo"}.eml`;
    fetchFile(emlUrl(msg.id), fallback, ac.signal)
      .then(async (res) => {
        if (ac.signal.aborted) return;
        const isBig = res.blob.size > PREVIEW_LIMIT;
        const preview = await (isBig ? res.blob.slice(0, PREVIEW_LIMIT) : res.blob).text();
        if (ac.signal.aborted) return;
        setData(res);
        setText(preview);
        setTruncated(isBig);
      })
      .catch((e: Error) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => {
      ac.abort();
      clearTimeout(copyTimer.current);
    };
  }, [msg.id, msg.subject]);

  const showAll = async () => {
    if (!data || loadingFull) return;
    setLoadingFull(true);
    try {
      setText(await data.blob.text());
      setTruncated(false);
    } finally {
      setLoadingFull(false);
    }
  };

  const copy = async () => {
    if (!data) return;
    const full = truncated ? await data.blob.text() : (text ?? "");
    await copyText(full).catch(() => undefined);
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <dialog
      ref={ref}
      className="eml-dialog"
      onClose={onClose}
      aria-labelledby="eml-title"
      onClick={(e) => {
        if (e.target === ref.current) ref.current.close();
      }}
    >
      <div className="eml-dialog-inner">
        <div className="eml-head">
          <div className="eml-head-text">
            <h2 id="eml-title">Correo original (.eml)</h2>
            <p className="muted eml-meta">
              {data ? `${data.filename} · ${bytes(data.blob.size)}` : msg.subject || "(sin asunto)"}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label="Cerrar" title="Cerrar" onClick={() => ref.current?.close()}>
            <Icon name="close" />
          </button>
        </div>

        <div className="eml-body">
          {!data && !error && <p className="muted">Cargando el correo original…</p>}
          {error && (
            <p className="form-error" role="alert">
              No se ha podido cargar el correo: {error}
            </p>
          )}
          {data && truncated && (
            <p className="eml-trunc-note">
              Mostrando los primeros {bytes(PREVIEW_LIMIT)} de {bytes(data.blob.size)}. Al descargar se guarda el .eml completo.{" "}
              <button type="button" className="link-button" disabled={loadingFull} onClick={() => void showAll()}>
                {loadingFull ? "Cargando…" : "Mostrar todo"}
              </button>
            </p>
          )}
          {text !== null && <pre className="eml-source">{text}</pre>}
        </div>

        <div className="row eml-actions">
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cerrar
          </button>
          <span className="spacer" />
          <button type="button" className="secondary" disabled={!data} onClick={() => void copy()}>
            <Icon name={copied ? "check" : "copy"} size={16} />
            <span>{copied ? "Copiado" : "Copiar"}</span>
          </button>
          <button
            type="button"
            className="primary"
            disabled={!data}
            onClick={() => data && saveBlob(data.blob, data.filename)}
          >
            <Icon name="download" size={16} />
            <span>Descargar .eml</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
