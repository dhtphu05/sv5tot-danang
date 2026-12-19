import { Router } from 'express';
import { z } from 'zod';
import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { asyncHandler } from '../../shared/http/asyncHandler';
import { createAuthMiddleware } from '../../shared/middleware/authMiddleware';
import { requireExplanationActor } from '../schoolCityExplanations/authorization';
import { SCHOOL_FORWARDING_TRACKS } from '../schoolReviews/schoolForwardingBatch.types';
import type { SessionService } from '../sessions/session.service';
import { isCityAiEnabled } from './config';
import { readJobs } from './jobs';
import { loadCityAiDossier } from './sources';

const params = z.object({
  track: z.enum(SCHOOL_FORWARDING_TRACKS),
  applicationId: z.string().trim().min(1).max(200),
});

export function createCityAiRouter(sessionService: SessionService) {
  const router = Router();
  router.use(createAuthMiddleware(sessionService));
  const handle = (retry: boolean) => asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const actor = req.actor;
    if (!actor) throw ApiError.unauthorized();
    if (actor.activeRole !== 'CITY_OFFICER') throw ApiError.forbidden();
    const { track, applicationId } = params.parse(req.params);
    if (retry) z.object({}).strict().optional().parse(req.body);
    if (!isCityAiEnabled() || getEnvironment().BACKEND_DATABASE_MODE === 'offline') {
      res.json({ success: true, data: { enabled: false } });
      return;
    }
    const db = await dbManager.getClient();
    const read = () => db.$transaction(async tx => {
      await requireExplanationActor(tx, actor);
      const dossier = await loadCityAiDossier(tx, track, applicationId);
      if (!dossier || !isCityAiEnabled(dossier.seasonId, dossier.unitId, dossier.applicationId)) return { enabled: false };
      return readJobs(tx, dossier, retry);
    }, { isolationLevel: 'RepeatableRead' });
    const data = await read().catch((error: unknown) => {
      // Two officers may retry the same failed file from different tabs.
      if (retry && error && typeof error === 'object' && 'code' in error && error.code === 'P2034') return read();
      throw error;
    });
    res.json({ success: true, data });
  });
  router.get('/:track/:applicationId', handle(false));
  router.post('/:track/:applicationId/retry', handle(true));
  return router;
}
