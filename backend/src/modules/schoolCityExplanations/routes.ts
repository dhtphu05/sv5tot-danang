import { Router, type Request } from 'express';
import { z } from 'zod';
import { ApiError } from '../../shared/errors/apiError';
import { asyncHandler } from '../../shared/http/asyncHandler';
import { createAuthMiddleware } from '../../shared/middleware/authMiddleware';
import type { SessionService } from '../sessions/session.service';
import { explanationTracks } from './policy';
import {
  createSchoolCityExplanation, getSchoolCityExplanationEvidence, listSchoolCityExplanations, updateSchoolCityExplanation,
} from './service';

const identifier = z.string().trim().min(1).max(200);
const requestKey = z.uuid().transform((value) => value.toLowerCase());
const requiredText = (max: number) => z.string().trim().min(1).max(max);
const scope = z.object({
  track: z.enum(explanationTracks),
  applicationId: identifier.optional(),
  seasonId: identifier.optional(),
}).strict();
const createInput = z.object({
  track: z.enum(explanationTracks),
  applicationId: identifier,
  criterionCode: z.string().trim().min(1).max(24).transform((value) => value.toUpperCase()),
  evidenceId: identifier,
  submittedRevision: z.number().int().positive(),
  forwardingBatchId: identifier,
  declarationId: identifier.nullish(),
  requirementId: identifier.nullish(),
  question: requiredText(2000),
  requestId: requestKey,
}).strict();
const responseInput = z.object({ text: requiredText(5000), requestId: requestKey }).strict();
const resolutionInput = z.object({ note: requiredText(2000), requestId: requestKey }).strict();

function requireActor(req: Pick<Request, 'actor'>) {
  if (!req.actor) throw ApiError.unauthorized();
  return req.actor;
}

export function createSchoolCityExplanationRouter(sessionService: SessionService) {
  const router = Router();
  router.use(createAuthMiddleware(sessionService));
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/', asyncHandler(async (req, res) => {
    const data = await listSchoolCityExplanations(requireActor(req), scope.parse(req.query));
    res.json({ success: true, data });
  }));
  router.get('/:id/evidence', asyncHandler(async (req, res) => {
    const data = await getSchoolCityExplanationEvidence(requireActor(req), identifier.parse(req.params.id));
    res.json({ success: true, data });
  }));
  router.post('/', asyncHandler(async (req, res) => {
    const data = await createSchoolCityExplanation(requireActor(req), createInput.parse(req.body));
    res.json({ success: true, data });
  }));
  router.post('/:id/response', asyncHandler(async (req, res) => {
    const id = identifier.parse(req.params.id);
    const input = responseInput.parse(req.body);
    const data = await updateSchoolCityExplanation(requireActor(req), id, { ...input, action: 'RESPONDED' });
    res.json({ success: true, data });
  }));
  router.post('/:id/resolve', asyncHandler(async (req, res) => {
    const id = identifier.parse(req.params.id);
    const { note, requestId } = resolutionInput.parse(req.body);
    const data = await updateSchoolCityExplanation(requireActor(req), id, { text: note, requestId, action: 'RESOLVED' });
    res.json({ success: true, data });
  }));
  return router;
}
