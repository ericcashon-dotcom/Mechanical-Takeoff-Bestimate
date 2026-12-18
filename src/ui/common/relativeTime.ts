/**
 * "3 days ago": how long ago something happened, in the words of a card on Home
 * (docs/ui-notes.md). Pure: the caller passes the present.
 *
 * Under a minute "just now"; then minutes and hours; "yesterday" for the calendar day
 * before today; then days up to 30; after that the date itself, "17 Dec 2026". A time in
 * the future (a clock that was set back) also reads "just now". Null when `iso` is not a date.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const plural = (n: number, unit: string): string => `${String(n)} ${unit}${n === 1 ? '' : 's'} ago`;

/** The number of local calendar days from `then` to `now`. */
function calendarDaysBetween(then: Date, now: Date): number {
  const a = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((b - a) / 86_400_000);
}

export function relativeTime(iso: string, now: Date): string | null {
  const then = new Date(iso);
  const thenMs = then.getTime();
  if (Number.isNaN(thenMs)) return null;
  const seconds = Math.floor((now.getTime() - thenMs) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const days = calendarDaysBetween(then, now);
  if (days === 0) return plural(Math.floor(minutes / 60), 'hour');
  if (days === 1) return 'yesterday';
  if (days <= 30) return plural(days, 'day');
  return `${String(then.getDate())} ${MONTHS[then.getMonth()] ?? ''} ${String(then.getFullYear())}`;
}
