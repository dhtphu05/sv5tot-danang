import 'dotenv/config';
import { getEnvironment, normalizeOpenAiKey } from '../config/environment';
import { isCityAiEnabled } from '../modules/cityAi/config';
import { runCityAiWorker } from '../modules/cityAi/worker';
import { dbManager } from '../shared/database/prismaClient';
import { logger } from '../shared/logging/logger';

async function main() {
  if (!isCityAiEnabled()) {
    logger.info('City AI is disabled. Set CITY_AI_ENABLED and CITY_AI_SEASON_ID to start.');
    return;
  }
  const env = getEnvironment();
  if (env.BACKEND_DATABASE_MODE !== 'online' || !normalizeOpenAiKey(env.OPENAI_API_KEY)) {
    throw new Error('Missing city AI configuration');
  }
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  try {
    await runCityAiWorker(await dbManager.getClient(), stop.signal);
  } finally {
    await dbManager.disconnect();
  }
}

void main().catch(() => {
  logger.error('City AI worker could not start. Check database, migration and OCR configuration.');
  process.exitCode = 1;
});
