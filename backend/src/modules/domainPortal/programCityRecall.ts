import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import { findSchoolCityTarget } from '../schoolCityExplanations/targets';
import { isNeonDbSyncEnabled } from './domainPortal.dbSync';
import {
  cachePortalProgramApplication, collectionFor, isProgramCityEligible, portalProgramHandler, requireProgramActor,
  type PortalProgramApplication, type PortalProgramTrack,
} from './programSchoolReview.store';

const recallSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
  expectedUpdatedAt: z.string().min(1).max(128),
  expectedSubmittedRevision: z.number().int().positive(),
}).strict();

function pending(status: string) {
  return ['city_review_completed', 'committee_pending', 'awaiting_committee'].includes(status);
}

const terminal = new Set(['finalized', 'published', 'recognized', 'not_recognized']);

function decided(app: PortalProgramApplication) {
  return terminal.has(app.status) ||
    Boolean(app.finalResult || app.committeeDecision?.outcome || app.decisionDate || app.decisionNumber ||
      app.decidedByName || app.publishedAt || (app.committeeOutcome && app.committeeOutcome !== 'needs_consideration'));
}

function conflict() {
  return ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi tiếp tục.', 'APPLICATION_VERSION_CONFLICT');
}

// A submitted revision does not change during grading. A recall changes this token
// so even a tab left open across a second handoff cannot overwrite the new review.
export function assertProgramCityWrite(
  app: PortalProgramApplication, recallId: unknown, mode: 'grade' | 'decision' | 'publish' | 'reopenDecision',
) {
  if (app.cityRecallId !== recallId || app.status === 'published' || app.finalResult?.publishedAt) throw conflict();
  const atCommittee = pending(app.status) || decided(app);
  if (mode === 'grade' ? atCommittee : !atCommittee) throw conflict();
  if ((mode === 'publish' || mode === 'reopenDecision') && app.status !== 'finalized') throw conflict();
}

export function assertProgramCityUpdate(app: PortalProgramApplication, incoming: PortalProgramApplication, role: string) {
  const council = role === 'CITY_COMMITTEE';
  assertProgramCityWrite(app, incoming.cityRecallId, !council ? 'grade' : incoming.status === 'published' ? 'publish' : 'decision');
  if (!council && decided(incoming)) throw ApiError.forbidden();
  if (council && !pending(incoming.status) && !terminal.has(incoming.status)) throw conflict();
}

export function programRecall(track: PortalProgramTrack) {
  return portalProgramHandler(async (req, res) => {
    const actor = requireProgramActor(req);
    if (actor.role !== 'CITY_OFFICER') throw ApiError.forbidden();
    const input = recallSchema.parse(req.body);
    if (!isNeonDbSyncEnabled()) throw conflict();
    const id = req.params.id;
    const program = track === 'collective' ? 'COLLECTIVE' : 'WHITE_BIRD';
    const db = await dbManager.getClient();
    const next = await db.$transaction(async tx => {
      const officer = await tx.userRoleAssignment.findFirst({
        where: { userId: actor.id, roleCode: 'CITY_OFFICER', isActive: true, revokedAt: null, user: { status: 'ACTIVE' } },
        select: { userId: true },
      });
      if (!officer) throw ApiError.forbidden();
      const target = await findSchoolCityTarget(tx, program, id, true);
      const app = target?.source.portal;
      if (!target?.season.isActive || target.source.kind !== 'portal' || !app ||
          app.updatedAt !== input.expectedUpdatedAt || target.submittedRevision !== input.expectedSubmittedRevision) throw conflict();
      if (!isProgramCityEligible(track, app) || !pending(String(app.status)) || decided(app)) {
        throw ApiError.conflict('Chỉ được thu hồi hồ sơ đang chờ Hội đồng và chưa có kết luận.', 'CITY_RECALL_CLOSED');
      }
      const { cityReviewCompletedAt, committeeSubmittedAt, reviewedAt, ...current } = app;
      const updated = {
        ...current, status: track === 'collective' ? 'city_in_review' : 'under_review',
        cityRecallId: randomUUID(), updatedAt: new Date().toISOString(),
      };
      const written = await tx.$executeRaw`UPDATE portal_persistent_records
        SET payload = ${JSON.stringify(updated)}::jsonb, updated_at = NOW()
        WHERE collection = ${collectionFor(track)} AND record_key = ${id}`;
      if (written !== 1) throw conflict();
      await tx.auditLogEvent.create({ data: {
        requestId: randomUUID(), actorUserId: actor.id, actorRole: actor.role, track: program === 'WHITE_BIRD' ? null : program,
        applicationId: id, entityId: id, entityType: collectionFor(track), actionCode: 'RECALL_PROGRAM_CITY_REVIEW',
        previousState: { status: String(app.status) }, nextState: { status: updated.status, cityRecallId: updated.cityRecallId },
        metadata: { reason: input.reason, track: program },
      } });
      return updated;
    });
    cachePortalProgramApplication(track, next);
    res.json({ success: true, data: next });
  });
}
