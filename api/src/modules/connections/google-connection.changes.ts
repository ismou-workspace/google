import type { CoreChangesClient } from '@ismou-workspace/app-server';
import { CALENDAR_TYPE_ID, EVENT_TYPE_ID } from '@ismou-workspace/calendar-contracts';
import { CONTACT_TYPE_ID } from '@ismou-workspace/contacts-contracts';
import { DRIVE_ITEM_TYPE_ID } from '@ismou-workspace/drive-contracts';
import {
  GOOGLE_SERVICES,
  GOOGLE_TOPICS,
  type GoogleService,
} from '@ismou-workspace/google-contracts';

/** The entity types each service provides. */
export const GOOGLE_SERVICE_TYPES: Readonly<Record<GoogleService, readonly string[]>> = {
  contacts: [CONTACT_TYPE_ID],
  calendar: [CALENDAR_TYPE_ID, EVENT_TYPE_ID],
  drive: [DRIVE_ITEM_TYPE_ID],
};

export interface GoogleConnectionChangesOptions {
  /** The platform's reports of changes (`platform.changes`). */
  changes: Pick<CoreChangesClient, 'entity' | 'topic'>;
}

/**
 * Reports what a link to Google changing changes (live updates): the account's link itself
 * (topic `connection`), and its lists of the services concerned, which fill or empty at once.
 */
export function createGoogleConnectionChanges({ changes }: GoogleConnectionChangesOptions) {
  /** The account's lists of `services` fill or empty at once. */
  function listsChanged(accountId: string, services: readonly GoogleService[]) {
    for (const service of services) {
      for (const type of GOOGLE_SERVICE_TYPES[service]) {
        void changes.entity({
          type,
          ownerId: accountId,
          id: null,
          change: 'updated',
          parentId: null,
        });
      }
    }
  }

  return {
    /** The account's link changed, and with it what it brings of `services` (all by default). */
    linkChanged(accountId: string, services: readonly GoogleService[] = GOOGLE_SERVICES) {
      void changes.topic(accountId, GOOGLE_TOPICS.connection);
      listsChanged(accountId, services);
    },

    /**
     * The client at Google changed: whether anyone can link changes for every account using the
     * bridge, and the accounts in `dropped` lost their link with it.
     */
    clientChanged(dropped: readonly string[] = []) {
      void changes.topic(null, GOOGLE_TOPICS.connection);
      for (const accountId of dropped) listsChanged(accountId, GOOGLE_SERVICES);
    },
  };
}

export type GoogleConnectionChanges = ReturnType<typeof createGoogleConnectionChanges>;
