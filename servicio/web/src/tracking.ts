// Los números del panel de seguimiento, a partir de lo que da /api/tracking. Días y horas, los de este dispositivo.

export interface TrackedMail {
  code: string;
  account: string;
  /** Su id, si sigue en Carta. */
  id: string | null;
  subject: string;
  to: string[];
  sentAt: number;
  replied: boolean;
  opens: { at: number; client: string; automatic: boolean }[];
}

export interface TrackingReport {
  enabled: true;
  url: string;
  byDefault: boolean;
  sent: { account: string; at: number; replied: boolean }[];
  mails: TrackedMail[];
}

/** «Sin confirmar»: solo la han pedido programas por su cuenta. */
export type MailState = "opened" | "maybe" | "unopened";

export const realOpens = (m: TrackedMail) => m.opens.filter((o) => !o.automatic);
export const stateOf = (m: TrackedMail): MailState => (realOpens(m).length ? "opened" : m.opens.length ? "maybe" : "unopened");

export interface Slice {
  sent: TrackingReport["sent"];
  mails: TrackedMail[];
  /** El primer día del periodo. */
  from: Date;
}

const midnight = (t: number | Date, plus = 0) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus);
};

/** Lo enviado en los últimos `days` días, contando hoy (0: todo), desde una cuenta o desde todas. */
export function slice(r: TrackingReport, days: number, account: string, now = Date.now()): Slice {
  const mine = <T extends { account: string }>(list: T[]) => (account ? list.filter((x) => x.account === account) : list);
  const sent = mine(r.sent);
  const mails = mine(r.mails);
  const first = [...sent.map((x) => x.at), ...mails.map((x) => x.sentAt)].reduce((a, b) => Math.min(a, b), now);
  const from = days ? midnight(now, 1 - days) : midnight(first);
  return { from, sent: sent.filter((x) => x.at >= +from), mails: mails.filter((x) => x.sentAt >= +from) };
}

export interface Summary {
  sent: number;
  replied: number;
  tracked: number;
  opened: number;
  /** Lo que tarda en abrirse la mitad de los abiertos, en ms. */
  firstOpen: number | null;
}

export function summarize({ sent, mails }: Slice): Summary {
  const waits = mails.flatMap((m) => (realOpens(m)[0] ? [realOpens(m)[0]!.at - m.sentAt] : [])).sort((a, b) => a - b);
  const mid = Math.floor(waits.length / 2);
  return {
    sent: sent.length,
    replied: sent.filter((x) => x.replied).length,
    tracked: mails.length,
    opened: waits.length,
    firstOpen: !waits.length ? null : waits.length % 2 ? waits[mid]! : (waits[mid - 1]! + waits[mid]!) / 2,
  };
}

export interface Bucket {
  /** Bajo la columna. */
  label: string;
  /** Entero, para el aviso y la tabla. */
  name: string;
  value: number;
}

const dayMonth = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" });
const dayLong = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long" });
const monthShort = new Intl.DateTimeFormat("es-ES", { month: "short", year: "2-digit" });
const monthLong = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" });

export type Unit = "día" | "semana" | "mes";

export function unitFor(from: Date, now = Date.now()): Unit {
  const days = (now - +from) / 86_400_000;
  return days <= 31 ? "día" : days <= 186 ? "semana" : "mes";
}

/** Cuántos hay en cada día, semana (desde el lunes) o mes del periodo, también los que no tienen ninguno. */
export function overTime(times: number[], from: Date, now = Date.now()): Bucket[] {
  const unit = unitFor(from, now);
  const start = unit === "día" ? midnight(from) : unit === "semana" ? midnight(from, -((from.getDay() + 6) % 7)) : new Date(from.getFullYear(), from.getMonth(), 1);
  const next = (d: Date) => (unit === "mes" ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : midnight(d, unit === "día" ? 1 : 7));
  const out: Bucket[] = [];
  for (let d = start; +d <= now; d = next(d)) {
    const end = next(d);
    out.push({
      label: unit === "mes" ? monthShort.format(d) : dayMonth.format(d),
      name: unit === "día" ? dayLong.format(d) : unit === "semana" ? `semana del ${dayMonth.format(d)}` : monthLong.format(d),
      value: times.filter((t) => t >= +d && t < +end).length,
    });
  }
  return out;
}

export function byHour(times: number[]): Bucket[] {
  const out = Array.from({ length: 24 }, (_, h): Bucket => ({ label: `${h}h`, name: `de ${h}:00 a ${h}:59`, value: 0 }));
  for (const t of times) out[new Date(t).getHours()]!.value++;
  return out;
}

export function percent(part: number, total: number): string {
  return total ? `${Math.round((part / total) * 100)} %` : "—";
}

export function duration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "menos de 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} días`;
}

/** Un tope redondo para el eje, con su mitad también entera. */
export function axisTop(max: number): number {
  if (max <= 2) return 2;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 4, 6, 8, 10]) if (m * pow >= max && (m * pow) % 2 === 0) return m * pow;
  return 2 * Math.ceil(max / 2);
}
