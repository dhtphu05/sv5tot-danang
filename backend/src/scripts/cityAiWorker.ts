import 'dotenv/config';
import { getEnvironment, normalizeOpenAiKey } from '../config/environment';
import { isCityAiEnabled } from '../modules/cityAi/config';
import { runCityAiWorker } from '../modules/cityAi/worker';
import { dbManager } from '../shared/database/prismaClient';
import { logger } from '../shared/logging/logger';

async function main() {
  if (!isCityAiEnabled()) {
    logger.info('City AI is disabled. Check season, pilot units and daily limits.');
    return;
  }
  const env = getEnvironment();
  // The reservation and privacy policy apply only to this model and endpoint.
  const localMock = process.env.NODE_ENV === 'test' && /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(env.OPENAI_BASE_URL);
  const workerKey = normalizeOpenAiKey(process.env.CITY_AI_API_KEY);
  if (env.BACKEND_DATABASE_MODE !== 'online' || !workerKey || workerKey === env.OPENAI_API_KEY ||
      env.OPENAI_MODEL !== 'gpt-5' || (!localMock && env.OPENAI_BASE_URL !== 'https://api.openai.com/v1')) {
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
