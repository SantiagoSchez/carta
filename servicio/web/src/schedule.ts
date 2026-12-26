// Las horas de un envío programado o de una conversación pospuesta: las que se ofrecen y cómo se dicen. Todo en la hora de este dispositivo.

const clock = new Intl.DateTimeFormat("es-ES", { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long" });
const dayYear = new Intl.DateTimeFormat("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function at(now: Date, days: number, hour: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
}

/** Las horas habituales: esta mañana (de madrugada), esta tarde (si queda), mañana por la mañana y por la tarde, y el lunes (si no es mañana). */
export function presets(now = new Date()): { label: string; date: Date }[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    ...(now.getHours() < 6 ? [{ label: "Esta mañana", date: at(now, 0, 8) }] : []),
    ...(now.getHours() < 17 ? [{ label: "Esta tarde", date: at(now, 0, 18) }] : []),
    { label: "Mañana por la mañana", date: at(now, 1, 8) },
    { label: "Mañana por la tarde", date: at(now, 1, 15) },
    ...(toMonday > 1 ? [{ label: "El lunes por la mañana", date: at(now, toMonday, 8) }] : []),
  ];
}

/** «hoy a las 18:00», «mañana a las 8:00», «el lunes, 28 de diciembre, a las 8:00». */
export function when(date: Date, now = new Date()): string {
  const hour = `a la${date.getHours() === 1 ? "" : "s"} ${clock.format(date)}`;
  if (date.toDateString() === now.toDateString()) return `hoy ${hour}`;
  if (date.toDateString() === at(now, 1, 0).toDateString()) return `mañana ${hour}`;
  return `el ${(date.getFullYear() === now.getFullYear() ? day : dayYear).format(date)}, ${hour}`;
}

/** Para un <input type="datetime-local">, que no lleva zona horaria. */
export function toInput(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}
