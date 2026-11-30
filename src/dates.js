// @ts-check
// Calendar dates are plain "YYYY-MM-DD" strings (no time, no timezone drift).
// "Today" is computed in the business timezone, so a reminder for a client in another
// country still goes out on the freelancer's calendar day.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(s) {
  if (typeof s !== 'string' || !ISO.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function assertDate(s, label = 'date') {
  if (!isIsoDate(s)) throw new Error(`Invalid ${label} "${s}" (expected YYYY-MM-DD)`);
  return s;
}

/** Today's date in an IANA timezone, e.g. todayIn('Europe/Berlin'). */
export function todayIn(timeZone = 'UTC', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Hour (0-23) and weekday (0 = Sunday) in a timezone. */
export function clockIn(timeZone = 'UTC', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { hour: Number(get('hour')), minute: Number(get('minute')), weekday: days[get('weekday') || 'Mon'] };
}

export function addDays(date, days) {
  const d = new Date(`${assertDate(date)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Add months, clamping to the month end (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date, months) {
  const [y, m, day] = assertDate(date).split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

/** b - a in whole days. */
export function diffDays(a, b) {
  return Math.round((Date.parse(`${assertDate(b)}T00:00:00Z`) - Date.parse(`${assertDate(a)}T00:00:00Z`)) / 86_400_000);
}

export function weekdayOf(date) {
  return new Date(`${assertDate(date)}T00:00:00Z`).getUTCDay();
}

export function formatDate(date, locale = 'en') {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
