// El diálogo de twb para lanzar una tarea, en un iframe sobre la página: twb pone los desplegables, las mascotas y los
// colores, y Carta, lo que el diálogo le pide con postMessage. El contrato, en docs/launch-dialog.md de twb.

import { useEffect, useRef, useState } from "react";

/** Lo que pide el diálogo: `context`, `branches` o `add`, con sus campos. */
export interface FrameRequest {
  what: string;
  [field: string]: unknown;
}

export interface FrameInit {
  title: string;
  subtitle?: string;
  promptHelp?: string;
  mode?: "task" | "destination";
}

interface Props {
  /** La dirección de twb para el navegador. */
  url: string;
  init: FrameInit;
  answer: (request: FrameRequest) => Promise<unknown>;
  onClose: () => void;
  onDone: (notices: { text: string; kind: string }[], saved?: unknown) => void;
}

// Un iframe no dice por qué no carga: se espera esto a que el diálogo salude.
const PATIENCE = 8000;
const ID = "launch-dialog";

interface Problem {
  text: string;
  reload?: boolean;
}

export function TwbFrame(props: Props) {
  const { url, init } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const listOpen = useRef(false);
  const live = useRef(props);
  live.current = props;
  // Una página https no puede enseñar una http.
  const mixed = location.protocol === "https:" && !url.startsWith("https:");
  const [problem, setProblem] = useState<Problem | null>(
    !url
      ? { text: "Falta la dirección de twb: ponla en Ajustes › twb." }
      : mixed
        ? { text: `El navegador no deja abrir ${url} desde aquí, porque no es https. Pon en Ajustes › twb una dirección https de tu twb.` }
        : null,
  );

  const post = (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ twb: ID, ...message }, url);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  useEffect(() => {
    if (problem) return;
    const theme = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    let ready = false;
    const timer = setTimeout(
      () => setProblem({ text: `El diálogo de twb no se abre: ${url} no responde, no admite este navegador o es una versión de twb anterior a la 1.58.` }),
      PATIENCE,
    );

    // En el móvil, «atrás» con una lista abierta cierra la lista, no el correo: mientras lo está hay una entrada más.
    const onList = (open: boolean) => {
      if (open === listOpen.current) return;
      listOpen.current = open;
      if (open) history.pushState({ ...(history.state as object | null), twbList: true }, "");
      else if ((history.state as { twbList?: boolean } | null)?.twbList) history.back();
    };
    const onPop = () => {
      if (!listOpen.current) return;
      listOpen.current = false;
      post({ type: "closeList" });
    };

    const reply = async (m: FrameRequest & { id: number }) => {
      try {
        post({ type: "answer", id: m.id, ok: true, data: await live.current.answer(m) });
      } catch (e) {
        post({ type: "answer", id: m.id, ok: false, error: (e as Error).message });
      }
    };
    const onMessage = (ev: MessageEvent) => {
      if (!frame.current || ev.source !== frame.current.contentWindow || ev.origin !== url) return;
      const m = ev.data as { twb?: string; type?: string; [field: string]: unknown } | null;
      if (m?.twb !== ID) return;
      if (m.type === "ready") {
        ready = true;
        clearTimeout(timer);
        // Primero el foco: un iframe de otro origen no puede cogerlo por su cuenta.
        frame.current.focus();
        post({ type: "init", theme: theme(), ...live.current.init });
      } else if (m.type === "request") void reply(m as unknown as FrameRequest & { id: number });
      else if (m.type === "list") onList(m.open === true);
      // Con una tarea en camino también se quita: lo que diga twb lo cuenta quien la envió.
      else if (m.type === "close") live.current.onClose();
      else if (m.type === "done") live.current.onDone(Array.isArray(m.notices) ? (m.notices as { text: string; kind: string }[]) : [], m.saved);
    };
    // La página se cargó antes de que la dirección de twb estuviera en su política de seguridad.
    const onBlocked = (ev: SecurityPolicyViolationEvent) => {
      if (ev.effectiveDirective === "frame-src") setProblem({ text: "La dirección de twb ha cambiado desde que se abrió Carta: hay que recargar la página.", reload: true });
    };
    const colours = new MutationObserver(() => ready && post({ type: "update", theme: theme() }));
    colours.observe(document.documentElement, { attributeFilter: ["data-theme"] });

    // Dentro del iframe no se puede medir el teclado del móvil: el diálogo mide lo que se ve.
    const view = window.visualViewport;
    const el = dialog.current;
    const fit = () => {
      if (!view || !el) return;
      el.style.height = `${view.height}px`;
      el.style.top = `${view.offsetTop}px`;
    };
    fit();

    addEventListener("message", onMessage);
    addEventListener("popstate", onPop);
    document.addEventListener("securitypolicyviolation", onBlocked);
    view?.addEventListener("resize", fit);
    view?.addEventListener("scroll", fit);
    // El iframe se carga con todo ya escuchando.
    if (frame.current) frame.current.src = `${url}/launch-dialog.html`;
    return () => {
      clearTimeout(timer);
      onList(false);
      colours.disconnect();
      removeEventListener("message", onMessage);
      removeEventListener("popstate", onPop);
      document.removeEventListener("securitypolicyviolation", onBlocked);
      view?.removeEventListener("resize", fit);
      view?.removeEventListener("scroll", fit);
      el?.removeAttribute("style");
    };
    // El diálogo no cambia de dirección mientras está abierto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem]);

  return (
    <dialog
      ref={dialog}
      className={problem ? "twb-dialog" : "twb-frame"}
      aria-label={init.title}
      onCancel={(e) => {
        // El gesto de atrás de Android llega aquí.
        if (!listOpen.current) return;
        e.preventDefault();
        post({ type: "closeList" });
      }}
      onClose={() => live.current.onClose()}
    >
      {problem ? (
        <div className="stack small">
          <div className="twb-head">
            <h2>{init.title}</h2>
          </div>
          <p className="form-error" role="alert">
            {problem.text}
          </p>
          <div className="row twb-actions">
            {!problem.reload && !mixed && url && (
              <a href={`${url}/launch-dialog.html`} target="_blank" rel="noreferrer">
                Ver qué responde
              </a>
            )}
            <span className="spacer" />
            <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
              Cerrar
            </button>
            {problem.reload && (
              <button type="button" className="primary" onClick={() => location.reload()}>
                Recargar
              </button>
            )}
          </div>
        </div>
      ) : (
        <iframe ref={frame} title={init.title} />
      )}
    </dialog>
  );
}
