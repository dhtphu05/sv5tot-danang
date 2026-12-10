import type { Router } from 'express';
import { z } from 'zod';
import { resolveSessionActor } from '../domainPortal/domainPortal.state';
import { portalProgramHandler } from '../domainPortal/programSchoolReview.store';
import { revisionTracks } from '../applicationRevisions/revisionTypes';
import { getUnitAmendment, listUnitAmendmentHistory, saveUnitAmendment } from './unitAmendmentService';

const params = z.object({ track: z.enum(revisionTracks), id: z.string().trim().min(1).max(200) });
const input = z.object({
  application: z.record(z.string(), z.unknown()),
  expectedSubmittedRevision: z.number().int().min(1).max(2_147_483_646),
  expectedReviewVersion: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(1500),
  closeRequestIds: z.array(z.string().trim().min(1).max(200)).max(20),
  requestId: z.string().uuid(),
}).strict();

export function registerUnitAmendmentRoutes(router: Router): void {
  const path = '/unit-amendments/:track/:id';
  router.get(path, portalProgramHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { track, id } = params.parse(req.params);
    res.json({ success: true, data: await getUnitAmendment(track, id, resolveSessionActor(req)) });
  }));
  router.get(`${path}/history`, portalProgramHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { track, id } = params.parse(req.params);
    const before = z.coerce.number().int().min(1).max(2_147_483_647).default(2_147_483_647).parse(req.query.before);
    res.json({ success: true, data: await listUnitAmendmentHistory(track, id, resolveSessionActor(req), before) });
  }));
  router.post(path, portalProgramHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { track, id } = params.parse(req.params);
    res.json({ success: true, data: await saveUnitAmendment(track, id, resolveSessionActor(req), input.parse(req.body)) });
  }));
}
