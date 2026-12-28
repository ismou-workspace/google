import type { CoreChangesClient } from '@ismou-workspace/app-server';
import { CALENDAR_TYPE_ID, EVENT_TYPE_ID } from '@ismou-workspace/calendar-contracts';
import { CONTACT_TYPE_ID } from '@ismou-workspace/contacts-contracts';
import { DRIVE_ITEM_TYPE_ID } from '@ismou-workspace/drive-contracts';
import { GOOGLE_SERVICES, type GoogleService } from './google-services';

/** The entity types each service provides. */
export const GOOGLE_SERVICE_TYPES: Readonly<Record<GoogleService, readonly string[]>> = {
  contacts: [CONTACT_TYPE_ID],
  calendar: [CALENDAR_TYPE_ID, EVENT_TYPE_ID],
  drive: [DRIVE_ITEM_TYPE_ID],
};

export interface GoogleConnectionChangesOptions {
  /** The platform's reports of changes (`platform.changes`). */
  changes: Pick<CoreChangesClient, 'entity'>;
}

/**
 * Reports what a link to Google changing changes (live updates): the account's lists of the
 * services concerned fill or empty at once.
 */
export function createGoogleConnectionChanges({ changes }: GoogleConnectionChangesOptions) {
  return {
    /** The account's link changed, and with it what it brings of `services` (all by default). */
    linkChanged(accountId: string, services: readonly GoogleService[] = GOOGLE_SERVICES) {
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
    },
  };
}

export type GoogleConnectionChanges = ReturnType<typeof createGoogleConnectionChanges>;
