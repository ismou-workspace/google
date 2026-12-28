import { platformTables } from '@ismou-workspace/app-server';

/* Every table of the Google Bridge. Import as a namespace: `import * as schema`. */

export const { appKeys, appSessions, appSignInAttempts } = platformTables;
export { googleClient } from '../modules/client/google-client.entity';
export { googleConnections } from '../modules/connections/google-connection.entity';
export { googleLinkAttempts } from '../modules/connections/google-link-attempt.entity';
