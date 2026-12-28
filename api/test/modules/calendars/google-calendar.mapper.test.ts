import { CALENDAR_COLORS } from '@ismou-workspace/calendar-contracts';
import { describe, expect, it } from 'vitest';
import {
  calendarOf,
  googleColorsOf,
  paletteColorOf,
} from '../../../src/modules/calendars/google-calendar.mapper';

describe('Google calendars, as calendars', () => {
  it('maps every palette colour to a Google colour and back to itself', () => {
    for (const color of CALENDAR_COLORS) {
      expect(paletteColorOf(googleColorsOf(color).backgroundColor)).toBe(color);
    }
  });

  it("maps Google's colours to the nearest of the palette", () => {
    // Google Calendar's own names: Blueberry, Tomato, Basil, Grape, Banana, Tangerine.
    expect(paletteColorOf('#3f51b5')).toBe('blue');
    expect(paletteColorOf('#d50000')).toBe('coral');
    expect(paletteColorOf('#0b8043')).toBe('mint');
    expect(paletteColorOf('#8e24aa')).toBe('lilac');
    expect(paletteColorOf('#f6bf26')).toBe('butter');
    expect(paletteColorOf('#f4511e')).toBe('peach');
    // Greys have no hue: they stay blue, as a calendar without a colour.
    expect(paletteColorOf('#616161')).toBe('blue');
    expect(paletteColorOf(undefined)).toBe('blue');
  });

  it('names a calendar as the account renamed it for itself, else as its owner named it', () => {
    expect(calendarOf({ id: 'c', summary: 'Team', accessRole: 'reader' }).name).toBe('Team');
    expect(
      calendarOf({ id: 'c', summary: 'Team', summaryOverride: 'Work', accessRole: 'reader' }).name,
    ).toBe('Work');
  });
});
