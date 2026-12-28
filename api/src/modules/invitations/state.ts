import type { InvitationState, MailInvitation } from '@ismou-workspace/mail-contracts';
import type { GoogleCalendarListEntry } from '../calendars/google-calendar.mapper';
import { eventOf, type GoogleEvent, instantOf, zoneOf } from '../events/google-event.mapper';
import { addressOf, answerOf } from '../events/google-guests';
import type { ReceivedMessage } from './received';

/* How a received message stands against the event Google holds of its `UID`: pure. */

export interface Held {
  entry: GoogleCalendarListEntry;
  /** The series or the single event; an occurrence, when the account was invited to it only. */
  master: GoogleEvent;
  /** The occurrence the message is about, when Google changed or removed it alone. */
  exception: GoogleEvent | undefined;
}

/** Of the events Google holds under one `UID`, those a message is about. */
export function heldOf(
  entry: GoogleCalendarListEntry,
  found: readonly GoogleEvent[],
  recurrenceId: string | null,
): Held | undefined {
  const master = found.find((event) => !event.recurringEventId) ?? found[0];
  if (!master) return undefined;
  const exception = recurrenceId
    ? found.find(
        ({ originalStartTime }) =>
          originalStartTime &&
          Date.parse(instantOf(originalStartTime, zoneOf(master, entry))) ===
            Date.parse(recurrenceId),
      )
    : undefined;
  return { entry, master, exception };
}

export interface Standing {
  state: InvitationState;
  /** Whether the account may answer it. */
  answerable: boolean;
}

export interface StandingContext {
  ownerId: string;
  mail: MailInvitation;
  /** The Google account's address. */
  account: string;
  held: Held | undefined;
}

export function standingOf(
  { method, primary, count }: ReceivedMessage,
  { ownerId, mail, account, held }: StandingContext,
): Standing {
  const current = held && (held.exception ?? held.master);
  const self = current?.attendees?.find((attendee) => attendee.self);
  const own = current?.organizer?.self === true;
  const invited = !!self || primary.event.guests.some(({ address }) => address === account);

  const statusOf = (): InvitationState['status'] => {
    const later = current ? primary.sequence - (current.sequence ?? 0) : 0;
    if (method === 'REPLY') return current ? 'applied' : 'outdated';
    if (method === 'CANCEL') return later < 0 ? 'outdated' : 'cancelled';
    if (!current) return 'new';
    if (own) return 'current';
    if (current.status === 'cancelled') return 'cancelled';
    if (later !== 0) return later < 0 ? 'outdated' : 'changed';
    if (answerOf(self?.responseStatus) !== 'needs-action') return 'current';
    return primary.sequence > 0 ? 'changed' : 'new';
  };
  const status = statusOf();

  // Google's own event is what an answer goes to: it is what the card shows, unless the message
  // is ahead of it or about an occurrence Google holds no event of.
  const ahead = !!current && primary.sequence > (current.sequence ?? 0);
  const lone = !!primary.recurrenceId && !held?.exception;
  const kept = held && current ? eventOf(current, { ownerId, entry: held.entry }) : undefined;
  const said = kept && !ahead && !lone ? kept : primary.event;

  const organizer = addressOf(current?.organizer?.email) ?? primary.organizer?.address ?? null;
  const from = mail.from?.toLowerCase() ?? null;
  const replier = method === 'REPLY' ? primary.event.guests[0] : undefined;
  let senderOk: boolean;
  if (from === null) senderOk = false;
  else if (method === 'REPLY') {
    senderOk = primary.event.guests.length === 1 && replier?.address === from;
  } else if (own) senderOk = mail.addresses.some((address) => address.toLowerCase() === from);
  else {
    senderOk =
      from === organizer ||
      (primary.organizer?.address === organizer && from === primary.organizer?.sentBy);
  }

  const by = said === kept ? (kept.organizer ?? null) : primary.organizer;
  const state: InvitationState = {
    // Only what Google holds can be answered: otherwise whoever else keeps calendars comes first.
    known: !!current && (method === 'REPLY' ? own : invited),
    method,
    status,
    title: said.title || kept?.title || '',
    start: said.start,
    end: said.end,
    allDay: said.allDay,
    timeZone: said.timeZone,
    location: said.location,
    repeats: !!held?.master.recurrence || primary.event.recurrence !== null,
    count,
    organizer: by ? (by.name ?? by.address) : organizer,
    guests: said.guests.map(({ name, address }) => name ?? address ?? ''),
    answer: replier
      ? replier.answer
      : current
        ? answerOf(self?.responseStatus)
        : invited
          ? 'needs-action'
          : null,
    replier: replier ? (replier.name ?? replier.address) : null,
    warning: !senderOk ? 'sender' : mail.authenticated ? null : 'unverified',
    url: current && current.status !== 'cancelled' ? (current.htmlLink ?? null) : null,
  };
  return {
    state,
    answerable:
      method === 'REQUEST' && senderOk && !own && status !== 'outdated' && status !== 'cancelled',
  };
}

/** Nothing to show: no calendar could be read, or none of Google's to show it against. */
export const unreadableState = (): InvitationState => ({
  known: false,
  method: 'REQUEST',
  status: 'unreadable',
  title: '',
  start: null,
  end: null,
  allDay: false,
  timeZone: null,
  location: null,
  repeats: false,
  count: 1,
  organizer: null,
  guests: [],
  answer: null,
  replier: null,
  warning: null,
  url: null,
});
