/** Calendar dates are ISO strings ("2027-01-09"), which compare correctly as strings. */

export const TIME_ZONE = "America/New_York";

/** The ski season (month-day). Weekend requests are offered up to its last day. */
export const SEASON_START = "12-13";
export const SEASON_END = "05-01";

/**
 * Days around a Saturday during which weekend gear is held: picked up at
 * Thursday/Friday office hours, returned at the following Tuesday's. The gear DB
 * only lets an approved item be checked out on days covered by its approval, so
 * the approval has to span pickup and return, not just the weekend itself.
 */
export const WEEKEND_HOLD = { daysBefore: 2, daysAfter: 3 } as const;

/** The first Saturday of Winter School, and how many weekends it runs. Update this every year. */
export const WINTER_SCHOOL = { start: "2027-01-09", weeks: 4 } as const;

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

/** The season that a day is in, or else the next one. */
export function seasonOf(day: string): DateRange {
  const year = Number(day.slice(0, 4)) + (day.slice(5) >= SEASON_END ? 1 : 0);
  return { start: `${year - 1}-${SEASON_START}`, end: `${year}-${SEASON_END}` };
}

/** Saturdays still to come this season. */
export function upcomingWeekends(from: string): string[] {
  const last = seasonOf(from).end;

  const weekends: string[] = [];
  // On a Saturday it's too late to pick anything up, so start with the next one.
  let saturday = addDays(from, (6 - weekday(from) + 7) % 7 || 7);
  for (; saturday <= last; saturday = addDays(saturday, 7)) weekends.push(saturday);
  return weekends;
}

/** "Jan 9–10, 2027 (Winter School Week 1)" */
export function formatWeekend(saturday: string): string {
  const sunday = addDays(saturday, 1);
  const day: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  const sameMonth = saturday.slice(0, 7) === sunday.slice(0, 7);
  const days = sameMonth
    ? `${format(saturday, day)}–${Number(sunday.slice(8))}`
    : `${format(saturday, day)} – ${format(sunday, day)}`;
  const week = daysBetween(WINTER_SCHOOL.start, saturday) / 7 + 1;
  const isWinterSchool = Number.isInteger(week) && week >= 1 && week <= WINTER_SCHOOL.weeks;
  return `${days}, ${sunday.slice(0, 4)}${isWinterSchool ? ` (Winter School Week ${week})` : ""}`;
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

/** Whether any of these days fall between the first and last weekends of Winter School. */
export function isDuringWinterSchool(days: DateRange): boolean {
  const { start, weeks } = WINTER_SCHOOL;
  return overlaps(days, { start, end: addDays(start, (weeks - 1) * 7 + 1) });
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
