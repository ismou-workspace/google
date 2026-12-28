import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CALENDAR_TYPE_ID,
  type CalendarColor,
  type CalendarFields,
  CalendarInputSchema,
  CreateCalendarToolSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import { type GoogleApiGateway, unlessNotFound } from '../connections/google-api.gateway';
import { parseInput } from '../providing/provider-input';
import {
  CALENDAR_API,
  calendarListEntryUrl,
  calendarUrl,
  type GoogleCalendarGateway,
} from './google-calendar.gateway';
import {
  calendarEntityOf,
  calendarOf,
  type GoogleCalendarListEntry,
  googleCalendarOf,
  googleColorsOf,
} from './google-calendar.mapper';

export interface GoogleCalendarProvidersOptions {
  google: Pick<GoogleApiGateway, 'requestLinked'>;
  calendars: GoogleCalendarGateway;
}

/** A new calendar proposes this colour. */
const NEW_CALENDAR_COLOR = 'lilac';
/** Colours are the account's own, in its list: set as RGB, which wins over Google's index. */
const RGB_COLORS = new URLSearchParams({ colorRgbFormat: 'true' });

/**
 * The owner's Google calendars (its calendar list), provided as `calendar.calendar`: created,
 * renamed, recoloured and deleted at Google, never copied. Every calendar of the list shows,
 * those Google lets the account only read included.
 *
 * - A calendar's name is its owner's at Google: renaming one the account doesn't own is a 403.
 *   Its colour is the account's own (its list), whoever owns it.
 * - Deleting the account's own calendar deletes it at Google; deleting one it doesn't own
 *   removes it from its list (the calendar stays with its owner). The main calendar can't be
 *   deleted: a 409.
 */
export function createGoogleCalendarProviders({
  google,
  calendars,
}: GoogleCalendarProvidersOptions): Providers {
  /** A new calendar, in the colour asked. */
  async function make(ownerId: string, fields: CalendarFields): Promise<ProviderEntity> {
    const { id } = await google.requestLinked<{ id: string }>(
      ownerId,
      `${CALENDAR_API}/calendars`,
      { method: 'POST', body: JSON.stringify(googleCalendarOf(fields)) },
    );
    // Google adds it to the account's list: its colour goes there.
    return calendarEntityOf(await recolor(ownerId, id, fields.color));
  }

  async function read({ ownerId }: ProviderCall, calendarId: string): Promise<ProviderEntity> {
    return calendarEntityOf(await calendars.find(ownerId, calendarId));
  }

  /** Sets the calendar's colour in the account's list: its entry, as Google now has it. */
  const recolor = (ownerId: string, calendarId: string, color: CalendarColor) =>
    google.requestLinked<GoogleCalendarListEntry>(
      ownerId,
      `${calendarListEntryUrl(calendarId)}?${RGB_COLORS}`,
      { method: 'PATCH', body: JSON.stringify(googleColorsOf(color)) },
    );

  const provider: TypeProvider = {
    async list(call) {
      const { ownerId, within } = call;
      if (!within) return ((await calendars.list(ownerId)) ?? []).map(calendarEntityOf);
      // A shared calendar: itself only, while it still exists.
      if (within.type !== CALENDAR_TYPE_ID) return [];
      const calendar = await unlessNotFound(read(call, within.id));
      return calendar ? [calendar] : [];
    },

    read,

    async create({ ownerId }, _parentId, input) {
      return make(ownerId, await parseInput(CalendarInputSchema, input));
    },

    tools: {
      async create(call, { input }) {
        const { name, color = NEW_CALENDAR_COLOR } = CreateCalendarToolSchema.parse(input);
        return { entity: await make(call.ownerId, { name, color }) };
      },
    },

    async update(call, calendarId, { input }) {
      // A calendar has no parent: there is nothing to move it to.
      if (!input) return read(call, calendarId);
      const fields = await parseInput(CalendarInputSchema, input);
      const entry = await google.requestLinked<GoogleCalendarListEntry>(
        call.ownerId,
        calendarListEntryUrl(calendarId),
      );
      const current = calendarOf(entry);
      if (fields.name !== current.name) {
        if (entry.accessRole !== 'owner') {
          throw new HTTPException(403, {
            message: `Only its owner at Google can rename “${current.name}”.`,
          });
        }
        await google.requestLinked(call.ownerId, calendarUrl(calendarId), {
          method: 'PATCH',
          body: JSON.stringify(googleCalendarOf(fields)),
        });
      }
      return calendarEntityOf(await recolor(call.ownerId, calendarId, fields.color));
    },

    async delete({ ownerId }, calendarId) {
      const entry = await google.requestLinked<GoogleCalendarListEntry>(
        ownerId,
        calendarListEntryUrl(calendarId),
      );
      if (entry.primary) {
        throw new HTTPException(409, {
          message: "The main calendar of a Google account can't be deleted.",
        });
      }
      await google.requestLinked(
        ownerId,
        entry.accessRole === 'owner' ? calendarUrl(calendarId) : calendarListEntryUrl(calendarId),
        { method: 'DELETE' },
      );
    },
  };

  return { [CALENDAR_TYPE_ID]: provider };
}
