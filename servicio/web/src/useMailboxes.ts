import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Mailboxes } from "./api";

/** Buzones y estado de la sincronización. Pide una vuelta al abrir la app y al volver a ella. El servidor avisa por
 *  /api/events cuando cambian los correos («changed») o una cuenta empieza o acaba de sincronizar («sync»); por si
 *  esos avisos no llegan, se consulta además cada 5 s mientras sincroniza y cada minuto si no. `version` cambia
 *  cuando hay correos nuevos o cambiados: es la señal para recargar la lista. */
export function useMailboxes() {
  const [data, setData] = useState<Mailboxes | null>(null);
  const [version, setVersion] = useState(0);
  const lastSyncs = useRef("");

  const refresh = useCallback(async (changed = false) => {
    const next = await api<Mailboxes>("/api/mailboxes").catch(() => null);
    if (!next) return null;
    setData(next);
    const key = Object.values(next.sync).map((s) => `${s.lastSync}|${s.done}`).join(",");
    if (changed || key !== lastSyncs.current) {
      lastSyncs.current = key;
      setVersion((v) => v + 1);
    }
    return next;
  }, []);

  const syncNow = useCallback(async () => {
    await api("/api/sync", { method: "POST" }).catch(() => undefined);
    await refresh();
  }, [refresh]);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const loop = async () => {
      const next = await refresh();
      if (stopped) return;
      const syncing = next && Object.values(next.sync).some((s) => s.state === "syncing");
      timer = window.setTimeout(loop, syncing ? 5_000 : 60_000);
    };
    void syncNow().then(loop);
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    // El navegador vuelve a conectar solo si se corta.
    // Mientras llegan muchos (la primera vuelta inserta por lotes), la lista se recarga como mucho cada segundo y medio.
    const events = new EventSource("/api/events");
    let changedTimer: number | undefined;
    let lastChanged = 0;
    events.addEventListener("changed", () => {
      if (changedTimer !== undefined) return;
      changedTimer = window.setTimeout(() => {
        changedTimer = undefined;
        lastChanged = Date.now();
        void refresh(true);
      }, Math.max(0, lastChanged + 1500 - Date.now()));
    });
    events.addEventListener("sync", () => void refresh());
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(changedTimer);
      events.close();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, syncNow]);

  return { data, version, refresh, syncNow };
}
