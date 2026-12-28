import type { ActionHandler, Handlers } from '@ismou-workspace/app-server';
import type { Reply } from '@ismou-workspace/calendar-contracts';
import {
  type InvitationState,
  MAIL_INVITATION_ACTIONS,
  MAIL_INVITATION_TYPE_ID,
} from '@ismou-workspace/mail-contracts';
import { HTTPException } from 'hono/http-exception';
import type { GoogleCalendarGateway } from '../calendars/google-calendar.gateway';
import type { GoogleCalendarListEntry } from '../calendars/google-calendar.mapper';
import type { GoogleConnectionService } from '../connections/google-connection.service';
import type { GoogleEventGateway } from '../events/google-event.gateway';
import { eventEntityIdOf } from '../events/google-event.mapper';
import type { GoogleEventService } from '../events/google-event.service';
import { type CoreWithToken, type ReceivedMessage, readInvitation } from './received';
import { type Held, heldOf, type Standing, standingOf, unreadableState } from './state';

export interface InvitationHandlerOptions {
  withToken: CoreWithToken;
  calendars: Pick<GoogleCalendarGateway, 'list'>;
  events: Pick<GoogleEventGateway, 'all'>;
  service: Pick<GoogleEventService, 'respond'>;
  connections: Pick<GoogleConnectionService, 'serviceActive' | 'status'>;
}

/**
 * The actions of `mail.invitation` for invitations Google's calendars hold: shown and answered
 * at Google, which tells the organizer. Nothing is copied or filed.
 */
export function createInvitationHandlers({
  withToken,
  calendars,
  events,
  service,
  connections,
}: InvitationHandlerOptions): Handlers {
  /** The account's own calendars, its primary first: where Google files invitations. */
  async function ownCalendars(ownerId: string): Promise<GoogleCalendarListEntry[]> {
    if (!connections.serviceActive(ownerId, 'calendar')) return [];
    const entries = (await calendars.list(ownerId)) ?? [];
    return entries
      .filter(({ accessRole }) => accessRole === 'owner')
      .toSorted((left, right) => Number(!!right.primary) - Number(!!left.primary));
  }

  async function find(
    ownerId: string,
    entries: readonly GoogleCalendarListEntry[],
    { primary }: ReceivedMessage,
  ): Promise<Held | undefined> {
    for (const entry of entries) {
      const found = await events.all(ownerId, entry.id, {
        iCalUID: primary.uid,
        showDeleted: 'true',
      });
      const held = heldOf(entry, found, primary.recurrenceId);
      if (held) return held;
    }
    return undefined;
  }

  const handle =
    (answer?: Reply): ActionHandler =>
    async (call) => {
      const { entity } = call;
      // A share gives the email to read, never its reader's calendar to the sender.
      if (entity.via) {
        throw new HTTPException(403, { message: 'Only the email’s owner acts on it.' });
      }
      const { ownerId } = entity;
      const entries = await ownCalendars(ownerId);
      const account = connections.status(ownerId)?.googleEmail?.toLowerCase();
      const received =
        account && entries.length > 0
          ? await readInvitation(withToken, call, entries[0]?.timeZone ?? 'UTC')
          : undefined;
      const message = received?.message;
      // A file that invites nobody is added by whoever keeps calendars of its own.
      if (!account || !received || !message || message.method === 'PUBLISH') {
        if (answer) throw unanswerable();
        return Response.json(unreadableState());
      }
      const look = async (): Promise<Standing & { held: Held | undefined }> => {
        const held = await find(ownerId, entries, message);
        return {
          ...standingOf(message, { ownerId, mail: received.mail, account, held }),
          held,
        };
      };
      let found = await look();
      if (answer) {
        const { held, answerable } = found;
        if (!answerable) throw unanswerable();
        if (!held) {
          throw new HTTPException(409, {
            message: 'Google Calendar doesn’t have this invitation.',
          });
        }
        const { entry, master, exception } = held;
        const { recurrenceId } = message.primary;
        await service.respond(
          ownerId,
          eventEntityIdOf(entry.id, (exception ?? master).id),
          answer,
          recurrenceId && !exception && master.recurrence ? recurrenceId : undefined,
        );
        found = await look();
      }
      return Response.json(found.state satisfies InvitationState);
    };

  return {
    [MAIL_INVITATION_TYPE_ID]: {
      [MAIL_INVITATION_ACTIONS.look]: handle(),
      [MAIL_INVITATION_ACTIONS.accept]: handle('accepted'),
      [MAIL_INVITATION_ACTIONS.tentative]: handle('tentative'),
      [MAIL_INVITATION_ACTIONS.decline]: handle('declined'),
    },
  };
}

const unanswerable = () =>
  new HTTPException(409, { message: 'This invitation can’t be answered.' });
