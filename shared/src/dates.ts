/** Calendar dates are ISO strings ("2027-01-09"), which compare correctly as strings. */

export const TIME_ZONE = "America/New_York";

/** Weekend requests are offered up to this day (month-day). */
export const SEASON_END = "05-01";

/**
 * Days around a Saturday during which weekend gear is held: picked up at
 * Thursday/Friday office hours, returned at the following Tuesday's. The gear DB
 * only lets an approved item be checked out on days covered by its approval, so
 * the approval has to span pickup and return, not just the weekend itself.
 */
export const WEEKEND_HOLD = { daysBefore: 2, daysAfter: 3 } as const;

/** MITOC limits every rental to 10 weeks. */
export const MAX_RANGE_DAYS = 70;

export interface DateRange {
  start: string;
  end: string;
}

export function today(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now);
}

export function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysBetween(start: string, end: string): number {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000;
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

/** Saturdays still to come, through the next May 1. */
export function upcomingWeekends(from: string): string[] {
  const year = Number(from.slice(0, 4));
  let last = `${year}-${SEASON_END}`;
  if (last <= from) last = `${year + 1}-${SEASON_END}`;

  const weekends: string[] = [];
  // On a Saturday it's too late to pick anything up, so start with the next one.
  let saturday = addDays(from, (6 - weekday(from) + 7) % 7 || 7);
  for (; saturday <= last; saturday = addDays(saturday, 7)) weekends.push(saturday);
  return weekends;
}

export function weekendHold(saturday: string): DateRange {
  return {
    start: addDays(saturday, -WEEKEND_HOLD.daysBefore),
    end: addDays(saturday, WEEKEND_HOLD.daysAfter),
  };
}

/** Whether two ranges share at least one day (both ends inclusive). */
export function overlaps(a: DateRange, b: DateRange): boolean {
  return a.start <= b.end && b.start <= a.end;
}

const format = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(new Date(`${iso}T00:00:00Z`));

export function formatDate(iso: string): string {
  return format(iso, { weekday: "short", month: "short", day: "numeric" });
}

export function formatRange({ start, end }: DateRange): string {
  if (start === end) return `${formatDate(start)}, ${end.slice(0, 4)}`;
  return `${formatDate(start)} – ${formatDate(end)}, ${end.slice(0, 4)}`;
}
