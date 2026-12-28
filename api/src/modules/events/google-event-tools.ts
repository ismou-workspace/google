import type { ProviderCall, ToolContext, TypeProvider } from '@ismou-workspace/app-server';
import {
  type CalendarEvent,
  CalendarEventInputSchema,
  CancelEventSchema,
  EditEventSchema,
  eventInputOf,
  RescheduleSchema,
  RespondToolSchema,
  ScheduleSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ToolResult } from '@ismou-workspace/contracts';
import { NeedsError } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import type { GoogleCalendarGateway } from '../calendars/google-calendar.gateway';
import { isWritable } from '../calendars/google-calendar.mapper';
import { notLinked } from '../connections/google-api.gateway';
import type { GoogleEventService } from './google-event.service';

export interface GoogleEventToolsOptions {
  service: GoogleEventService;
  calendars: GoogleCalendarGateway;
}

const INVITE = 'Google tells its guests: agree to go on.';
const ANSWER = 'Google tells the organizer: agree to go on.';

/** The target of a tool of `target: "entity"`: the platform checked there is one. */
const targetOf = ({ entityId }: ToolContext) => entityId as string;

/** What reaches guests asks first: Google emails them on any write. */
function agreedToInvite(
  { confirmed }: ToolContext,
  ...guests: readonly (readonly unknown[])[]
): void {
  if (guests.some((list) => list.length > 0) && !confirmed) throw new NeedsError('invite', INVITE);
}

const inputOf = (event: CalendarEvent) => ({
  ...eventInputOf(event),
  recurrence: event.recurrence,
});

/**
 * The tools of `calendar.event` at Google: each answers the event as it is now and the call that
 * takes it back, unless guests were told, which nothing takes back.
 */
export function createGoogleEventTools({
  service,
  calendars,
}: GoogleEventToolsOptions): NonNullable<TypeProvider['tools']> {
  /** The owner's main calendar, else the first they may write to. */
  async function defaultCalendarOf({ ownerId }: ProviderCall): Promise<string> {
    const entries = await calendars.list(ownerId);
    if (!entries) throw notLinked();
    const writable = entries.filter(isWritable);
    const entry = writable.find(({ primary }) => primary) ?? writable[0];
    if (!entry) throw new HTTPException(422, { message: 'There is no calendar to add to.' });
    return entry.id;
  }

  /** Changes an event, or with `occurrence` one of its series, and answers what takes it back. */
  async function change(
    call: ProviderCall,
    tool: ToolContext,
    occurrence: string | undefined,
    build: (before: CalendarEvent) => object,
    back: (before: CalendarEvent) => NonNullable<ToolResult['undo']>,
  ): Promise<ToolResult> {
    const id = targetOf(tool);
    const found = await service.target(call.ownerId, id, occurrence);
    const before = service.dataOf(call.ownerId, found);
    const fields = CalendarEventInputSchema.parse(build(before));
    agreedToInvite(tool, before.guests, fields.guests);
    const entity =
      occurrence === undefined
        ? await service.update(call.ownerId, id, undefined, fields)
        : await service.updateOccurrence(call.ownerId, id, occurrence, fields);
    const told = before.guests.length > 0 || fields.guests.length > 0;
    return {
      entity,
      ...(!told && {
        undo:
          occurrence === undefined
            ? back(before)
            : { tool: 'restore', entity: id, input: { occurrence } },
      }),
    };
  }

  return {
    async schedule(call, tool): Promise<ToolResult> {
      const { notes, ...input } = ScheduleSchema.parse(tool.input);
      const fields = CalendarEventInputSchema.parse({ ...input, description: notes });
      agreedToInvite(tool, fields.guests);
      const calendarId = tool.parentId ?? (await defaultCalendarOf(call));
      const entity = await service.create(call.ownerId, calendarId, fields);
      return {
        entity,
        ...(fields.guests.length === 0 && {
          undo: { tool: 'cancel', entity: entity.id, input: {} },
        }),
      };
    },

    reschedule(call, tool) {
      const { occurrence, ...times } = RescheduleSchema.parse(tool.input);
      return change(
        call,
        tool,
        occurrence,
        (before) => ({ ...inputOf(before), ...times }),
        ({ start, end, allDay, timeZone }) => ({
          tool: 'reschedule',
          entity: targetOf(tool),
          input: { start, end, allDay, timeZone },
        }),
      );
    },

    edit(call, tool) {
      const { occurrence, notes, ...patch } = EditEventSchema.parse(tool.input);
      return change(
        call,
        tool,
        occurrence,
        (before) => ({
          ...inputOf(before),
          ...patch,
          ...(notes !== undefined && { description: notes }),
        }),
        (before) => ({
          tool: 'edit',
          entity: targetOf(tool),
          input: {
            ...(patch.title !== undefined && { title: before.title }),
            ...(patch.location !== undefined && { location: before.location }),
            ...(notes !== undefined && { notes: before.description }),
            ...(patch.guests !== undefined && { guests: eventInputOf(before).guests ?? [] }),
          },
        }),
      );
    },

    async cancel(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { occurrence } = CancelEventSchema.parse(tool.input);
      const found = await service.target(call.ownerId, id, occurrence);
      const guests = service.hasGuests(found.event) ? [true] : [];
      agreedToInvite(tool, guests);
      const input: Record<string, string> = occurrence ? { occurrence } : {};
      const undo = !guests.length && { undo: { tool: 'restore', entity: id, input } };
      if (occurrence === undefined) {
        await service.remove(call.ownerId, found);
        // No entity in the answer: the platform reports it gone.
        return { ...undo };
      }
      await service.removeOccurrence(call.ownerId, id, occurrence);
      return { entity: await service.read(call.ownerId, id), ...undo };
    },

    async restore(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { occurrence } = CancelEventSchema.parse(tool.input);
      if (occurrence === undefined) return { entity: await service.restore(call.ownerId, id) };
      const found = await service.target(call.ownerId, id, occurrence);
      agreedToInvite(tool, service.hasGuests(found.event) ? [true] : []);
      return { entity: await service.restoreOccurrence(call.ownerId, id, occurrence) };
    },

    async respond(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { answer, occurrence } = RespondToolSchema.parse(tool.input);
      if (call.actorId !== call.ownerId) {
        throw new HTTPException(403, { message: 'Only the invited person answers.' });
      }
      if (!tool.confirmed) throw new NeedsError('send', ANSWER);
      return { entity: await service.respond(call.ownerId, id, answer, occurrence) };
    },
  };
}
