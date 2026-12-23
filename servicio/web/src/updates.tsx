// Versión en marcha y aviso de una nueva. Lo consulta el servidor una vez al día (src/updates.ts).

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Icon } from "./Icon";

export interface UpdateInfo {
  enabled: boolean;
  current: string;
  branch: string | null;
  released: { url: string; date: string } | null;
  latest: { version: string; url: string } | null;
  outdated: boolean;
  dismissed: boolean;
}

export interface Updates {
  info: UpdateInfo | null;
  change: (body: { enabled: boolean } | { dismissed: string }) => Promise<void>;
}

export function useUpdates(): Updates {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    const load = () => {
      if (document.visibilityState === "visible") void api<UpdateInfo>("/api/updates").then(setInfo, () => undefined);
    };
    load();
    const timer = window.setInterval(load, 3600_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  const change = useCallback(async (body: object) => setInfo(await api<UpdateInfo>("/api/updates", { method: "PUT", body })), []);
  return { info, change };
}

/** Hay una versión nueva: se queda arriba hasta que se cierra, y entonces no vuelve hasta la siguiente. */
export function UpdateBanner({ info, change }: Updates) {
  if (!info?.outdated || info.dismissed || !info.latest) return null;
  const { version, url } = info.latest;
  return (
    <div className="update-banner" role="status">
      <span>
        Carta {version} disponible (este servidor tiene la {info.current}).{" "}
        <a href={url} target="_blank" rel="noopener noreferrer">
          Ver novedades
        </a>
      </span>
      <button className="icon-button small" aria-label="Cerrar aviso" title="Cerrar aviso" onClick={() => void change({ dismissed: version }).catch(() => undefined)}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

/** Al pie de la barra lateral: la versión, su fecha y, si no es una release, la rama desplegada. */
export function VersionFooter({ info }: { info: UpdateInfo | null }) {
  if (!info) return null;
  const date = info.released && new Date(info.released.date).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
  return (
    <div className="version-footer">
      <span>
        Carta v{info.current}
        {date && ` · ${date}`}
      </span>
      {info.branch && <span title={info.branch}>rama {info.branch}</span>}
    </div>
  );
}

/** Ajustes › Acerca de. */
export function AboutTab({ info, change }: Updates) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!info) return null;
  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    await change({ enabled }).catch((e: Error) => setError(e.message));
    setBusy(false);
  };
  return (
    <div className="stack">
      <div className="stack small">
        <h2>Versión</h2>
        <p>
          Carta {info.current}
          {info.branch && ` · rama ${info.branch}`}
          {info.released && (
            <>
              {" · "}
              <a href={info.released.url} target="_blank" rel="noopener noreferrer">
                notas de la versión
              </a>
            </>
          )}
        </p>
      </div>
      <div className="stack small">
        <h2>Actualizaciones</h2>
        <label className="twb-check">
          <input type="checkbox" checked={info.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
          <span>Buscar actualizaciones</span>
        </label>
        <p className="muted">Una vez al día, el servidor mira en GitHub si hay una versión nueva. No se envía ningún dato. Vale para todos los dispositivos.</p>
        {info.enabled && (
          <p>
            {info.outdated && info.latest ? (
              <>
                Hay una versión nueva, la {info.latest.version}.{" "}
                <a href={info.latest.url} target="_blank" rel="noopener noreferrer">
                  Ver novedades
                </a>
              </>
            ) : info.latest ? (
              "Al día."
            ) : (
              "Todavía no se ha podido consultar la última versión."
            )}
          </p>
        )}
        {error && <p className="form-error">{error}</p>}
      </div>
    </div>
  );
}
