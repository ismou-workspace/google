import { fillPath } from '@ismou-workspace/contracts';
import {
  GOOGLE_API_PATHS,
  GoogleConnectionSchema,
  type GoogleService,
} from '@ismou-workspace/google-contracts';
import { fetchJson, fetchNoContent } from '@ismou-workspace/web-kit';

export function fetchConnection(signal?: AbortSignal) {
  return fetchJson(GOOGLE_API_PATHS.connection, GoogleConnectionSchema, { signal });
}

export function disconnect() {
  return fetchNoContent(GOOGLE_API_PATHS.connection, { method: 'DELETE' });
}

export function setServiceEnabled({
  service,
  enabled,
}: {
  service: GoogleService;
  enabled: boolean;
}) {
  return fetchJson(
    fillPath(GOOGLE_API_PATHS.connectionService, { service }),
    GoogleConnectionSchema,
    {
      method: 'PUT',
      body: { enabled },
    },
  );
}
