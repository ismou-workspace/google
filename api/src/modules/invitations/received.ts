import { type IcsRead, readIcs } from '@ismou-workspace/calendar-contracts/ics';
import { CORE_API_PATHS, fillPath, type HandledActionCall } from '@ismou-workspace/contracts';
import {
  MAIL_INVITATION_OPERATIONS,
  type MailInvitation,
  MailInvitationSchema,
} from '@ismou-workspace/mail-contracts';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

/* The invitation an email carries, read from whoever provides it: all of it hostile. */

/** The largest `.ics` read from an email. */
const MAX_ICS_BYTES = 256 * 1024;

type ReadFile = Extract<IcsRead, { readable: true }>;

export interface ReceivedMessage {
  method: NonNullable<ReadFile['method']>;
  /** The event, the series, or the one occurrence the message is about. */
  primary: ReadFile['events'][number];
  count: number;
}

export interface Received {
  mail: MailInvitation;
  /** `null`: no calendar could be read. */
  message: ReceivedMessage | null;
}

export type CoreWithToken = (accessToken: string, path: string) => Promise<Response>;

const EntityDataSchema = z.object({ entity: z.object({ data: MailInvitationSchema }) });

const refused = () => new HTTPException(502, { message: 'The invitation could not be read.' });

/** A body of at most `limit` bytes; `null` for a larger one, read no further. */
async function boundedText(response: Response, limit: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function messageFrom(text: string, timeZone: string): ReceivedMessage | null {
  const read = readIcs(text, { timeZone, as: 'invitation' });
  if (!read.readable) return null;
  const primary = read.events.find(({ recurrenceId }) => !recurrenceId) ?? read.events[0];
  if (!primary) return null;
  const count = new Set(read.events.map(({ uid }) => uid)).size;
  return { method: read.method ?? 'PUBLISH', primary, count };
}

/** Reads the call's `mail.invitation` and its `.ics`, with the call's grant. */
export async function readInvitation(
  withToken: CoreWithToken,
  { entity, grant }: HandledActionCall,
  timeZone: string,
): Promise<Received> {
  const params = {
    type: entity.type,
    providerId: entity.providerId,
    ownerId: entity.ownerId,
    entityId: entity.id,
  };
  const found = await withToken(grant.accessToken, fillPath(CORE_API_PATHS.entity, params));
  if (!found.ok) throw refused();
  const { data } = EntityDataSchema.parse(await found.json()).entity;
  const file = await withToken(
    grant.accessToken,
    fillPath(CORE_API_PATHS.entityOperation, {
      ...params,
      operation: MAIL_INVITATION_OPERATIONS.ics,
    }),
  );
  if (!file.ok) throw refused();
  const text = await boundedText(file, MAX_ICS_BYTES);
  return { mail: data, message: text === null ? null : messageFrom(text, timeZone) };
}
