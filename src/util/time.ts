/** A calendar day in the user's timezone, "YYYY-MM-DD". Lexicographic order == chronological order. */
export type DayKey = string;

export function safeTimeZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

function parts(instant: Date, tz: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(instant).map((x) => [x.type, x.value]));
  return { y: +p.year!, mo: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, s: +p.second! };
}

/**
 * A Date whose *local* fields equal the wall clock in `tz`. Lets us reason about the user's calendar
 * (via chrono / getDate()) without caring what timezone the server runs in.
 */
export function wallClock(instant: Date, tz: string): Date {
  const p = parts(instant, tz);
  return new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
}

export function dayKey(instant: Date, tz: string): DayKey {
  const p = parts(instant, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}

/** DayKey from a wall-clock Date's local fields. */
export function localDayKey(d: Date): DayKey {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(day: DayKey, n: number): DayKey {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return localDayKey(new Date(y, m - 1, d + n));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Tue 3 Nov 2026" — unambiguous, includes the weekday so the model never has to compute one. */
export function dayLabel(day: DayKey): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  return `${WEEKDAYS[date.getDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}

export function timeLabel(instant: Date, tz: string): string {
  const p = parts(instant, tz);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
