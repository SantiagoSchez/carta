// Las últimas líneas del registro del servicio, en memoria, para /api/logs: sin entrar en el servidor, es la forma
// de ver qué pasa en producción. Copia lo que se escribe con console.log/warn/error, que sigue saliendo por la salida
// estándar (docker logs). No se registran secretos.

import { format } from "node:util";

const MAX = 2000;
const lines: string[] = [];

export function captureConsole(): void {
  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      lines.push(`${new Date().toISOString()} ${level === "log" ? "info" : level} ${format(...args)}`);
      if (lines.length > MAX) lines.splice(0, lines.length - MAX);
      original(...args);
    };
  }
}

export function recentLogs(n = 200): string[] {
  return lines.slice(-Math.min(Math.max(n, 1), MAX));
}
