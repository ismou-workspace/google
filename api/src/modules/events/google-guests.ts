import type { Answer, EventGuest } from '@ismou-workspace/calendar-contracts';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

/* The attendees of a Google event, as the platform's guests and back. */

export interface GoogleAttendee {
  email?: string;
  displayName?: string;
  /** The account the calendar is of. */
  self?: boolean;
  /** A room or a thing. */
  resource?: boolean;
  organizer?: boolean;
  responseStatus?: string;
}

const MAX_GUESTS = 50;

const ANSWERS: Readonly<Record<string, Answer>> = {
  needsAction: 'needs-action',
  accepted: 'accepted',
  tentative: 'tentative',
  declined: 'declined',
};

const GOOGLE_ANSWERS: Readonly<Record<Answer, string>> = {
  'needs-action': 'needsAction',
  accepted: 'accepted',
  tentative: 'tentative',
  declined: 'declined',
};

export const answerOf = (status: string | undefined): Answer | null =>
  (status && ANSWERS[status]) || null;

export const addressOf = (email: string | undefined): string | null => {
  const lower = email?.toLowerCase();
  return lower && z.email().safeParse(lower).success ? lower : null;
};

/** The guests: everyone invited but the account itself and the rooms. */
export function guestsOf(attendees: readonly GoogleAttendee[] = []): EventGuest[] {
  return attendees
    .filter(({ self, resource }) => !self && !resource)
    .flatMap(({ email, displayName, responseStatus }) => {
      const address = addressOf(email);
      const name = displayName?.trim().slice(0, 200) || (address ? null : email?.slice(0, 200));
      return address || name
        ? [{ name: name ?? null, address, answer: answerOf(responseStatus) }]
        : [];
    })
    .slice(0, MAX_GUESTS);
}

/**
 * The attendees to write for `guests`: a guest kept stays as Google has them (their answer
 * too), and so do the account itself and the rooms.
 */
export function attendeesOf(
  guests: readonly { name: string | null; address: string | null }[],
  current: readonly GoogleAttendee[] = [],
): GoogleAttendee[] {
  const known = new Map(current.map((attendee) => [addressOf(attendee.email), attendee]));
  return [
    ...current.filter(({ self, resource }) => self || resource),
    ...guests.map(({ name, address }) => {
      if (!address) {
        throw new HTTPException(400, { message: 'Google needs an email address for each guest.' });
      }
      const kept = known.get(address);
      if (kept && (kept.self || kept.resource)) return undefined;
      return { ...(kept ?? { email: address }), ...(name && { displayName: name }) };
    }),
  ].filter((attendee): attendee is GoogleAttendee => attendee !== undefined);
}

/** The attendees with the account's own answer changed. */
export const answering = (attendees: readonly GoogleAttendee[], answer: Answer) =>
  attendees.map((attendee) =>
    attendee.self ? { ...attendee, responseStatus: GOOGLE_ANSWERS[answer] } : attendee,
  );
