import * as chrono from "chrono-node";
import { addDays, localDayKey, wallClock, type DayKey } from "../util/time.ts";

export interface DayRange {
  from: DayKey;
  to: DayKey;
  /** The phrase in the user's message that produced this range, e.g. "last Tuesday". */
  phrase: string;
}

/**
 * Resolve the past-date references in a message ("on 3 November", "last Tuesday", "on Monday",
 * "yesterday", "last week", "in October") to concrete day ranges in the user's timezone.
 *
 * Deterministic on purpose: LLMs are unreliable at weekday arithmetic, and this runs in ~1ms on
 * the hot path. Users asking about memory talk about the past, so ambiguous references resolve backwards.
 */
export function extractDayRanges(text: string, now: Date, tz: string): DayRange[] {
  const ref = wallClock(now, tz);
  const today = localDayKey(ref);
  const ranges: DayRange[] = [];
  const spans: [number, number][] = [];

  for (const m of text.matchAll(/\b(last|this|past|previous)\s+(week|month)\b/gi)) {
    spans.push([m.index, m.index + m[0].length]);
    const which = m[1]!.toLowerCase();
    const unit = m[2]!.toLowerCase();
    if (unit === "week") {
      const mondayOffset = (ref.getDay() + 6) % 7;
      const thisMonday = addDays(today, -mondayOffset);
      ranges.push(
        which === "this"
          ? { from: thisMonday, to: today, phrase: m[0] }
          : which === "past"
            ? { from: addDays(today, -7), to: today, phrase: m[0] }
            : { from: addDays(thisMonday, -7), to: addDays(thisMonday, -1), phrase: m[0] },
      );
    } else {
      const first = new Date(ref.getFullYear(), ref.getMonth(), 1);
      const prevFirst = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
      ranges.push(
        which === "this"
          ? { from: localDayKey(first), to: today, phrase: m[0] }
          : which === "past"
            ? { from: addDays(today, -30), to: today, phrase: m[0] }
            : { from: localDayKey(prevFirst), to: addDays(localDayKey(first), -1), phrase: m[0] },
      );
    }
  }
  const handled = (index: number) => spans.some(([s, e]) => index >= s && index < e);

  for (const r of chrono.casual.parse(text, ref, { forwardDate: false })) {
    if (handled(r.index)) continue;
    const phrase = r.text.trim();
    if (/^(now|right now|currently|tonight)$/i.test(phrase)) continue;
    if (/^\d{1,2}$/.test(phrase)) continue; // bare numbers ("5 tools") are not dates

    let start = r.start.date();
    // Pull future-looking resolutions back into the past: "Monday" said on a Friday means the Monday just gone.
    if (localDayKey(start) > today) {
      if (!r.start.isCertain("day") && r.start.isCertain("weekday")) start = shiftDays(start, -7);
      else if (!r.start.isCertain("year")) start = new Date(start.getFullYear() - 1, start.getMonth(), start.getDate());
      if (localDayKey(start) > today) continue;
    }
    // "What did I ask on Friday?" asked on a Friday means last week's Friday.
    const weekdayOnly = !r.start.isCertain("day") && r.start.isCertain("weekday");
    if (weekdayOnly && localDayKey(start) === today && !/\bthis\b/i.test(phrase)) start = shiftDays(start, -7);

    let from = localDayKey(start);
    let to = r.end ? localDayKey(r.end.date()) : from;
    // "in October" / "October" → the whole month.
    if (!r.start.isCertain("day") && !r.start.isCertain("weekday") && r.start.isCertain("month") && !r.end) {
      from = localDayKey(new Date(start.getFullYear(), start.getMonth(), 1));
      to = localDayKey(new Date(start.getFullYear(), start.getMonth() + 1, 0));
    }
    // "since Monday" → Monday through today.
    if (/\bsince\s*$/i.test(text.slice(Math.max(0, r.index - 7), r.index))) to = today;
    if (to > today) to = today;

    ranges.push({ from, to, phrase });
  }

  // "Is that still correct today?" is about the present, not a memory lookup, when another date is in play.
  const nonToday = ranges.filter((r) => !(r.from === today && r.to === today && /^today$/i.test(r.phrase)));
  return nonToday.length ? nonToday : ranges;
}

function shiftDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
