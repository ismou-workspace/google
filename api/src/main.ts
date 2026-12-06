import {
  createLogger,
  createSecretBox,
  loadSecretKey,
  startHttpServer,
} from '@ismou-workspace/server-kit';
import { openGoogleDatabase } from './database/google-database';
import { createGoogleApp } from './google.app';
import { loadGoogleConfig } from './google.config';

const logger = createLogger({ name: 'google-api' });
const config = loadGoogleConfig();
const { database, close } = openGoogleDatabase(config);
const secrets = createSecretBox(
  loadSecretKey({ databasePath: config.databasePath, key: config.secretKey }),
);
const app = createGoogleApp({ database, config, secrets, logger });
startHttpServer({ app, port: config.port, name: 'google-api', logger, onShutdown: close });
