import type { Recurrence, Weekday } from '@ismou-workspace/calendar-contracts';

/* A series' rule, as Google keeps it (RFC 5545 lines) and as the platform says it. */

const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
const WEEKDAYS: readonly string[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const MAX_INTERVAL = 99;
const MAX_COUNT = 999;

const isWeekday = (value: string): value is Weekday => WEEKDAYS.includes(value);

/** A series, as Google's `RRULE` line. */
export function rruleOf({ frequency, interval, weekdays, nth, end }: Recurrence): string {
  const parts = [`FREQ=${frequency.toUpperCase()}`, `INTERVAL=${interval}`];
  if (frequency === 'weekly' && weekdays.length > 0) parts.push(`BYDAY=${weekdays.join(',')}`);
  if (frequency === 'monthly' && nth) parts.push(`BYDAY=${nth.week}${nth.day}`);
  if (end.kind === 'count') parts.push(`COUNT=${end.count}`);
  if (end.kind === 'until') parts.push(`UNTIL=${end.date.replaceAll('-', '')}T235959Z`);
  return `RRULE:${parts.join(';')}`;
}

/** When a rule stops, from `COUNT` or `UNTIL`; `undefined` when the platform can't say it. */
function endOf(parts: Map<string, string>): Recurrence['end'] | undefined {
  const count = parts.get('COUNT');
  const until = parts.get('UNTIL');
  if (count !== undefined && until !== undefined) return undefined;
  if (count !== undefined) {
    const value = Number(count);
    return Number.isInteger(value) && value >= 1 && value <= MAX_COUNT
      ? { kind: 'count', count: value }
      : undefined;
  }
  if (until !== undefined) {
    const day = /^(\d{4})(\d{2})(\d{2})(T\d{6}Z?)?$/.exec(until);
    return day ? { kind: 'until', date: `${day[1]}-${day[2]}-${day[3]}` } : undefined;
  }
  return { kind: 'never' };
}

/** `BYDAY`, `BYMONTHDAY` and `BYMONTH`, for each frequency: what the platform can't say is `undefined`. */
function daysOf(
  frequency: Recurrence['frequency'],
  parts: Map<string, string>,
  start: { month: number; day: number },
): Pick<Recurrence, 'weekdays' | 'nth'> | undefined {
  const byDay = parts.get('BYDAY');
  const byMonthDay = parts.get('BYMONTHDAY');
  const byMonth = parts.get('BYMONTH');
  if (byMonth !== undefined && !(frequency === 'yearly' && Number(byMonth) === start.month)) {
    return undefined;
  }
  if (byMonthDay !== undefined) {
    const redundant = frequency === 'monthly' || frequency === 'yearly';
    if (!redundant || Number(byMonthDay) !== start.day || byDay !== undefined) return undefined;
  }
  if (byDay === undefined) return { weekdays: [], nth: null };
  if (frequency === 'weekly') {
    const days = byDay.split(',');
    return days.every(isWeekday) ? { weekdays: days, nth: null } : undefined;
  }
  const nth = /^(\+?[1-4]|-1)([A-Z]{2})$/.exec(byDay);
  const day = nth?.[2];
  if (frequency !== 'monthly' || !nth || !day || !isWeekday(day)) return undefined;
  return { weekdays: [], nth: { week: Number(nth[1]) as 1 | 2 | 3 | 4 | -1, day } };
}

/**
 * A series' lines as the platform's rule, `null` when it can't say it (several rules, extra
 * dates, `BYSETPOS`...). `start`: the month and day of its first occurrence.
 */
export function recurrenceOf(
  lines: readonly string[],
  start: { month: number; day: number },
): Recurrence | null {
  const rules = lines.filter((line) => line.startsWith('RRULE:'));
  const others = lines.filter((line) => !line.startsWith('RRULE:') && !line.startsWith('EXDATE'));
  const [rule] = rules;
  if (rules.length !== 1 || !rule || others.length > 0) return null;
  const parts = new Map<string, string>();
  for (const part of rule.slice('RRULE:'.length).split(';')) {
    const [name, value] = part.split('=');
    if (name && value) parts.set(name, value);
  }
  const known = ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'COUNT', 'UNTIL', 'WKST'];
  if ([...parts.keys()].some((name) => !known.includes(name))) return null;
  const frequency = FREQUENCIES.find((value) => value === parts.get('FREQ'));
  const interval = Number(parts.get('INTERVAL') ?? 1);
  if (!frequency || !Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) {
    return null;
  }
  // A week starting another day changes which weeks a rule of every other week falls in.
  const weekStart = parts.get('WKST');
  if (frequency === 'WEEKLY' && interval > 1 && weekStart && weekStart !== 'MO') return null;
  const name = frequency.toLowerCase() as Recurrence['frequency'];
  const days = daysOf(name, parts, start);
  const end = endOf(parts);
  return days && end ? { frequency: name, interval, ...days, end } : null;
}
