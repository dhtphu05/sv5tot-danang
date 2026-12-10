import type { Router } from 'express';
import { z } from 'zod';
import { portalProgramHandler } from '../domainPortal/programSchoolReview.store';
import { resolveSessionActor } from '../domainPortal/domainPortal.state';
import { getApplicationRevision, saveApplicationRevision, submitApplicationRevision } from './revisionService';
import { revisionTracks } from './revisionTypes';

const params = z.object({ track: z.enum(revisionTracks), id: z.string().trim().min(1).max(200) });
const version = z.number().int().min(0).max(2_147_483_646);
const draftData = z.object({
  expectedSubmittedRevision: version.min(1),
  expectedDraftVersion: version,
  application: z.record(z.string(), z.unknown()),
}).strict();
const submitData = z.object({
  expectedSubmittedRevision: version.min(1),
  expectedDraftVersion: version.min(1),
  requestId: z.string().uuid(),
}).strict();

export function registerApplicationRevisionRoutes(router: Router): void {
  const route = '/application-revisions/:track/:id';
  router.get(route, portalProgramHandler(async (req, res) => {
    const { track, id } = params.parse(req.params);
    res.set('Cache-Control', 'private, no-store');
    const data = await getApplicationRevision(track, id, resolveSessionActor(req));
    res.json({ success: true, data });
  }));
  router.put(route, portalProgramHandler(async (req, res) => {
    const { track, id } = params.parse(req.params);
    res.set('Cache-Control', 'private, no-store');
    const data = await saveApplicationRevision(track, id, resolveSessionActor(req), draftData.parse(req.body));
    res.json({ success: true, data });
  }));
  router.post(`${route}/submit`, portalProgramHandler(async (req, res) => {
    const { track, id } = params.parse(req.params);
    res.set('Cache-Control', 'private, no-store');
    const data = await submitApplicationRevision(track, id, resolveSessionActor(req), submitData.parse(req.body));
    res.json({ success: true, data });
  }));
}
