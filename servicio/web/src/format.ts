import type { Address } from "./api";

const time = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" });
const dayMonth = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" });
const full = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "numeric", year: "numeric" });
const long = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat("es-ES", { weekday: "short" });

/** Hoy, la hora; esta semana, el día; este año, día y mes; antes, la fecha entera. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (d.toDateString() === now.toDateString()) return time.format(d);
  if (days < 6) return `${weekday.format(d)} ${time.format(d)}`;
  if (d.getFullYear() === now.getFullYear()) return dayMonth.format(d).replace(".", "");
  return full.format(d);
}

export function longDate(iso: string): string {
  return long.format(new Date(iso));
}

export function who(a: Address | null | undefined): string {
  if (!a) return "(sin remitente)";
  return a.name || a.address;
}

export function addressList(list: Address[]): string {
  return list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "nunca";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} días`;
}

/** Color de una cuenta (variable de styles.css). */
export function accountColor(color: string | undefined): string {
  return `var(--acc-${color ?? "blue"})`;
}

/** Iniciales para el avatar: «Ana García» → «AG»; «ana@x.es» → «A». */
export function initials(a: { name: string; address: string } | null | undefined): string {
  const source = (a?.name || a?.address.split("@")[0] || "?").replace(/[^\p{L}\p{N} ]+/gu, " ").trim();
  const words = source.split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "?";
  const second = words.length > 1 ? words[words.length - 1]![0] : "";
  return (first + (second ?? "")).toUpperCase();
}

const AVATAR_COLORS = 8;
/** Color estable del avatar según la dirección. */
export function avatarColor(address: string | undefined): string {
  let h = 0;
  for (const ch of (address ?? "").toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `var(--avatar-${h % AVATAR_COLORS})`;
}

const monthYear = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" });
/** El navegador sabe enseñarlo en una pestaña (el servidor da el tipo según la extensión: attachmentHeaders, en web.ts). */
export function previewable(filename: string): boolean {
  return /\.(pdf|png|jpe?g|gif|webp|avif|bmp|svg|txt|csv|md|log)$/i.test(filename);
}

const month = new Intl.DateTimeFormat("es-ES", { month: "long" });

/** Grupo de fecha de la lista, como Outlook: Hoy, Ayer, Esta semana, La semana pasada, Este mes, El mes pasado y,
 *  antes, el mes. */
export function dateGroup(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const today = startOfDay(now);
  const day = startOfDay(d);
  const weekStart = today - ((now.getDay() + 6) % 7) * 86_400_000; // lunes
  if (day >= today) return "Hoy";
  if (day >= today - 86_400_000) return "Ayer";
  if (day >= weekStart) return "Esta semana";
  if (day >= weekStart - 7 * 86_400_000) return "La semana pasada";
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return "Este mes";
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  if (d.getFullYear() === last.getFullYear() && d.getMonth() === last.getMonth()) return "El mes pasado";
  const label = d.getFullYear() === now.getFullYear() ? month.format(d) : monthYear.format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}
