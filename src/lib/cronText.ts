/**
 * A cron expression in the words a person would use for it.
 *
 * `30 8 * * 1,4` is exact and takes a moment to read; a list of twenty of them
 * takes a minute. The Prompts sidebar shows "Mon, Thu 08:30" instead and keeps the
 * expression for the tooltip and the editor.
 *
 * Only shapes that can be said whole are said. Anything else comes back as the
 * expression it was: a phrase that leaves a field out would be a schedule
 * somebody plans around that is not the one that runs.
 */

import { MONTH_NAMES, parseCron, WEEKDAY_NAMES, type Cron } from "./cron";

/** Most separate times of day a phrase will list before giving up on listing. */
const MAX_TIMES = 4;
/** Most separate days or months a phrase will list. */
const MAX_LISTED = 4;

const pad = (n: number): string => String(n).padStart(2, "0");
const sorted = (values: ReadonlySet<number>): number[] => [...values].sort((a, b) => a - b);
const isRun = (values: readonly number[]): boolean =>
  values.every((value, at) => at === 0 || value === values[at - 1] + 1);

/** `1st`, `22nd`, `13th`. */
function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** The N of a set that is exactly "every N from zero, all the way round". */
function stepOf(values: readonly number[], size: number): number | null {
  if (values.length < 2 || values[0] !== 0) return null;
  const step = values[1];
  if (size % step !== 0 || values.length !== size / step) return null;
  return values.every((value, at) => value === at * step) ? step : null;
}

/** The times of day, and whether they are a list of clock times or a frequency. */
function timesPhrase(cron: Cron): { text: string; frequency: boolean } | null {
  const minutes = sorted(cron.minute);
  const hours = sorted(cron.hour);
  const past = minutes.map((minute) => `:${pad(minute)}`).join(", ");
  const minuteStep = minutes.length === 60 ? 1 : stepOf(minutes, 60);
  const everyMinutes = minuteStep === 1 ? "every minute" : `every ${minuteStep} min`;

  if (cron.hourAny) {
    if (minuteStep !== null) return { text: everyMinutes, frequency: true };
    if (minutes.length > MAX_TIMES) return null;
    return { text: past === ":00" ? "hourly" : `hourly at ${past}`, frequency: true };
  }
  const hourStep = stepOf(hours, 24);
  if (hourStep !== null && hours.length > 2 && minutes.length === 1) {
    const at = minutes[0] === 0 ? "" : ` at ${past}`;
    return { text: `every ${hourStep} hours${at}`, frequency: true };
  }
  if (hours.length * minutes.length <= MAX_TIMES) {
    const times = hours.flatMap((hour) => minutes.map((minute) => `${pad(hour)}:${pad(minute)}`));
    return { text: times.join(", "), frequency: false };
  }
  if (!isRun(hours)) return null;
  const between = `${pad(hours[0])}:${pad(minutes[0])} to ${pad(hours[hours.length - 1])}:${pad(
    minutes[minutes.length - 1],
  )}`;
  if (minuteStep !== null) return { text: `${everyMinutes}, ${between}`, frequency: true };
  return minutes.length === 1 ? { text: `hourly, ${between}`, frequency: true } : null;
}

/** `Weekdays`, `Mon, Thu`, `Sun to Thu`. Null for every day. */
function weekdaysPhrase(cron: Cron): string | null {
  if (cron.dow.size === 7) return null;
  const has = (day: number): boolean => cron.dow.has((day + 7) % 7);
  const key = sorted(cron.dow).join("");
  if (key === "12345") return "Weekdays";
  if (key === "06") return "Weekends";
  // The first day of the run is the one whose eve is not in it, so a run over
  // the week's edge is found the same way as any other.
  const starts = sorted(cron.dow).filter((day) => !has(day - 1));
  if (starts.length === 1 && cron.dow.size >= 3) {
    const last = (starts[0] + cron.dow.size - 1) % 7;
    return `${WEEKDAY_NAMES[starts[0]]} to ${WEEKDAY_NAMES[last]}`;
  }
  // Monday first, as a week is planned.
  return [1, 2, 3, 4, 5, 6, 0].filter(has).map((day) => WEEKDAY_NAMES[day]).join(", ");
}

/** A set of days of the month: `1`, `1, 15`, `25 to 31`, each through `say`. */
function listed(values: readonly number[], say: (value: number) => string): string | null {
  if (values.length > 2 && isRun(values)) return `${say(values[0])} to ${say(values[values.length - 1])}`;
  return values.length <= MAX_LISTED ? values.map(say).join(", ") : null;
}

export function describeCron(expression: string): string {
  const raw = expression.trim();
  const parsed = parseCron(raw);
  if (!parsed.ok) return raw;
  const { cron } = parsed;

  const times = timesPhrase(cron);
  if (times === null) return raw;
  const weekdays = cron.dowAny ? null : weekdaysPhrase(cron);
  const everyDate = cron.dom.size === 31;
  const months =
    cron.month.size === 12 ? "" : listed(sorted(cron.month), (month) => MONTH_NAMES[month - 1]);
  if (months === null) return raw;

  if (everyDate || cron.domAny) {
    // A restricted weekday beside a full list of dates matches every day, by
    // cron's either-field rule. Nobody writes it; the expression is safest.
    if (weekdays !== null && !cron.domAny) return raw;
    const suffix = months === "" ? "" : ` in ${months}`;
    if (weekdays !== null) return `${weekdays} ${times.text}${suffix}`;
    const text = times.frequency
      ? `${times.text[0].toUpperCase()}${times.text.slice(1)}`
      : `Daily ${times.text}`;
    return `${text}${suffix}`;
  }

  const dates = sorted(cron.dom);
  if (months === "") {
    const days = listed(dates, ordinal);
    if (days === null) return raw;
    if (weekdays !== null) return `${days} or ${weekdays} ${times.text}`;
    return `${days} of the month ${times.text}`;
  }
  // "25 to 31 Dec" reads as a date range only for one month.
  const days = listed(dates, String);
  if (days === null || weekdays !== null || cron.month.size > 1) return raw;
  return `${days} ${months} ${times.text}`;
}
