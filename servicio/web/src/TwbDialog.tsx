// «Abrir en twb»: añade al tablero de twb una tarea sobre el correo abierto, a la cola o ejecutada ya, con el diálogo del
// propio twb (TwbFrame.tsx). Lo que recuerda (la carpeta y la rama base de cada cuenta, el agente de cada carpeta y las
// casillas) se guarda en este dispositivo.

import { useEffect, useRef } from "react";
import { api } from "./api";
import { TwbFrame, type FrameRequest } from "./TwbFrame";
import { keepFor, mailWorktreeName, notices, rememberedFor, type LaunchMemory, type TaskAdded } from "./twbTask";

export interface TwbStatus {
  configured: boolean;
  url: string;
  /** La dirección con la que el navegador abre twb. */
  browserUrl: string;
  access?: "read" | "write";
  error?: string;
}

export const TWB_PROMPT_KEY = "correo.twb.prompt";
const MEMORY_KEY = "correo.twb.memoria";
export const DEFAULT_PROMPT = "Revisa el correo {url}";

export function twbPrompt(): string {
  return localStorage.getItem(TWB_PROMPT_KEY) || DEFAULT_PROMPT;
}

interface Targets {
  hosts?: { id: string; name: string }[];
}

export const twbTargets = () => api<Targets>("/api/twb/targets");

/** Las ramas de origin de la carpeta que pide el diálogo. */
function branches(m: FrameRequest): Promise<unknown> {
  const { folder, sub } = m.target as { folder: string; sub?: string };
  return api(`/api/twb/branches?${new URLSearchParams({ host: String(m.host), folder, ...(sub ? { sub } : {}) })}`);
}

interface Props {
  url: string;
  messageId: string;
  account: string;
  subject: string;
  onClose: () => void;
  /** Lo que ha dicho twb; puede llegar con el diálogo ya cerrado. */
  say: (text: string, error: boolean) => void;
}

export function TwbDialog({ url, messageId, account, subject, onClose, say }: Props) {
  const targets = useRef<Targets>({});
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const add = async (m: FrameRequest) => {
    const request = m.request as { host: string };
    try {
      const r = await api<TaskAdded>("/api/twb/tasks", { method: "POST", body: { id: messageId, request } });
      localStorage.setItem(MEMORY_KEY, keepFor(localStorage.getItem(MEMORY_KEY), account, m.remember as LaunchMemory));
      if (gone.current) {
        const n = notices(r, targets.current.hosts?.find((h) => h.id === request.host)?.name ?? request.host);
        say(n.text, n.error);
      }
      return r;
    } catch (e) {
      if (gone.current) say(`No se ha añadido a twb: ${(e as Error).message}`, true);
      throw e;
    }
  };

  const answer = async (m: FrameRequest): Promise<unknown> => {
    if (m.what === "context") {
      targets.current = await twbTargets();
      return { targets: targets.current, item: { prompt: twbPrompt(), worktree: mailWorktreeName(subject) }, remembered: rememberedFor(localStorage.getItem(MEMORY_KEY), account) };
    }
    if (m.what === "branches") return branches(m);
    if (m.what === "add") return add(m);
    throw new Error("Carta no conoce lo que pide twb: actualízala");
  };

  return (
    <TwbFrame
      url={url}
      init={{
        title: "Añadir una tarea a twb",
        subtitle: subject || "(sin asunto)",
        promptHelp: "{url} se cambia por el enlace al correo, con el que el agente lo lee por el MCP del correo.",
      }}
      answer={answer}
      onClose={onClose}
      onDone={(list) => {
        onClose();
        say(list.map((n) => n.text).join(" · ") || "Añadida a twb", list.some((n) => n.kind === "error"));
      }}
    />
  );
}
