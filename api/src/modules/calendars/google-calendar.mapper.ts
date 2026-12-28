import {
  CALENDAR_COLORS,
  type Calendar,
  type CalendarColor,
  type CalendarFields,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';

/** What the account may do with a calendar at Google. */
export type GoogleAccessRole = 'owner' | 'writer' | 'reader' | 'freeBusyReader';

/** A calendar of the account's calendar list at Google (Calendar API's `CalendarListEntry`). */
export interface GoogleCalendarListEntry {
  id: string;
  summary?: string;
  /** The name the account gave it for itself. */
  summaryOverride?: string;
  backgroundColor?: string;
  accessRole: GoogleAccessRole;
  /** The Google account's main calendar: it can't be deleted. */
  primary?: boolean;
  timeZone?: string;
}

/**
 * Each colour of the palette, as the Google calendar colour that stands for it (from Google's
 * own calendar palette, so that Google shows it as one of its own).
 */
const GOOGLE_COLORS: Record<CalendarColor, string> = {
  blue: '#4986e7',
  coral: '#f83a22',
  mint: '#16a765',
  butter: '#fad165',
  peach: '#ff7537',
  lilac: '#a47ae2',
};

/** Below this saturation, a colour is a grey: it has no hue to match. */
const GREY_SATURATION = 0.15;

/** The hue (degrees) and saturation (HSL, 0 to 1) of `#rrggbb`. */
function hueOf(hex: string): { hue: number; saturation: number } {
  const value = Number.parseInt(hex.slice(1), 16);
  const [red, green, blue] = [value >> 16, value >> 8, value].map(
    (channel) => (channel & 0xff) / 255,
  ) as [number, number, number];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const chroma = max - min;
  const lightness = (max + min) / 2;
  const saturation = chroma === 0 ? 0 : chroma / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (chroma > 0) {
    if (max === red) hue = ((green - blue) / chroma) % 6;
    else if (max === green) hue = (blue - red) / chroma + 2;
    else hue = (red - green) / chroma + 4;
  }
  return { hue: (hue * 60 + 360) % 360, saturation };
}

/**
 * The colour of the palette nearest in hue to a Google colour (`#rrggbb`); blue for a grey or
 * none.
 */
export function paletteColorOf(googleColor: string | undefined): CalendarColor {
  if (!googleColor || !/^#[0-9a-f]{6}$/i.test(googleColor)) return 'blue';
  const { hue, saturation } = hueOf(googleColor);
  if (saturation < GREY_SATURATION) return 'blue';
  const distance = (color: CalendarColor) => {
    const gap = Math.abs(hueOf(GOOGLE_COLORS[color]).hue - hue);
    return Math.min(gap, 360 - gap);
  };
  return CALENDAR_COLORS.reduce((nearest, color) =>
    distance(color) < distance(nearest) ? color : nearest,
  );
}

/** A palette colour, as the colours of a calendar list entry (`colorRgbFormat=true`). */
export const googleColorsOf = (color: CalendarColor) => ({
  backgroundColor: GOOGLE_COLORS[color],
  foregroundColor: '#000000',
});

/** Whether the account may change the calendar's events at Google. */
export const isWritable = ({ accessRole }: GoogleCalendarListEntry) =>
  accessRole === 'owner' || accessRole === 'writer';

/** Where Google Calendar shows a calendar. */
export const googleCalendarUrl = (calendarId: string) =>
  `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(calendarId)}`;

export function calendarOf(entry: GoogleCalendarListEntry): Calendar {
  return {
    name: entry.summaryOverride ?? entry.summary ?? entry.id,
    color: paletteColorOf(entry.backgroundColor),
    // Google emails an event's guests itself.
    invites: isWritable(entry) ? 'source' : 'none',
  };
}

/** A Google calendar, in the envelope a provider answers: its id is Google's. */
export const calendarEntityOf = (entry: GoogleCalendarListEntry): ProviderEntity => ({
  id: entry.id,
  parentId: null,
  url: googleCalendarUrl(entry.id),
  createdAt: null,
  updatedAt: null,
  ...(!isWritable(entry) && { writable: false }),
  data: calendarOf(entry),
});

/** A calendar's name, as Google's calendar (`calendars.insert`, `calendars.patch`). */
export const googleCalendarOf = ({ name }: Pick<CalendarFields, 'name'>) => ({ summary: name });
