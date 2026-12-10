import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { logger } from '../../shared/logging/logger';
import { canUseApplicationRevision, getRevisionWindowReason } from './revisionPolicy';
import { individualRevisionAdapter } from './individualRevisionAdapter';
import { programRevisionAdapter } from './programRevisionAdapter';
import { normalizeRevisionEvidence, publishRevisionEvidence } from './revisionEvidence';
import {
  appendRevisionHistory, deleteRevisionDraft, findRevisionByRequest, readRevisionDraft, saveRevisionDraft,
} from './revisionRepository';
import {
  submittedRevisionOf, type RevisionActor, type RevisionApplication, type RevisionDraft,
  type RevisionTarget, type RevisionTrack, type RevisionTx,
} from './revisionTypes';

const messages = {
  INACTIVE_SEASON: 'Mùa xét của hồ sơ hiện không mở cập nhật.',
  INDIVIDUAL_SUBMISSION_WINDOW_CLOSED: 'Hồ sơ đã ngoài thời gian cập nhật T01.',
  COLLECTIVE_SUBMISSION_WINDOW_CLOSED: 'Hồ sơ đã ngoài thời gian cập nhật T04.',
  REVIEW_ALREADY_STARTED: 'Hồ sơ đang ở giai đoạn không cho phép cập nhật. Bạn vẫn có thể xem phần chỉnh sửa đã lưu.',
} as const;

type RevisionLockReason = keyof typeof messages;
type DraftInput = { expectedDraftVersion: number; expectedSubmittedRevision: number };
const disabled = { enabled: false, eligible: false, reason: null, draft: null, submittedRevision: null, application: null };

const allowlist = () => process.env.APPLICATION_REVISIONS_ALLOWLIST;
const adapterFor = (track: RevisionTrack) => track === 'individual' ? individualRevisionAdapter : programRevisionAdapter;

function assertActor(track: RevisionTrack, actor: RevisionActor) {
  if (!actor.authenticated || !actor.id) throw ApiError.unauthorized();
  if (actor.role !== 'STUDENT' && !(track === 'collective' && actor.role === 'COLLECTIVE_PREPARER')) {
    throw ApiError.forbidden();
  }
}

function rolloutConfigured(): boolean {
  return Boolean(allowlist()?.trim()) && getEnvironment().BACKEND_DATABASE_MODE !== 'offline';
}

async function readTarget(tx: RevisionTx, track: RevisionTrack, id: string, actor: RevisionActor) {
  const target = await adapterFor(track).load(tx, track, id, actor);
  if (!target) throw ApiError.notFound('hồ sơ');
  return target;
}

async function lockReason(tx: RevisionTx, track: RevisionTrack, target: RevisionTarget): Promise<RevisionLockReason | null> {
  if (!target.eligible) return 'REVIEW_ALREADY_STARTED';
  const seasons = await tx.$queryRawUnsafe(
    `SELECT "isActive", "individualSubmissionStart", "individualSubmissionEnd",
            "collectiveSubmissionStart", "collectiveSubmissionEnd"
     FROM "AwardSeason" WHERE id = $1 FOR SHARE`, target.seasonId
  );
  return getRevisionWindowReason(track, seasons[0] ?? null, new Date());
}

function assertRollout(track: RevisionTrack, target: RevisionTarget): void {
  if (!canUseApplicationRevision(allowlist(), { track, seasonId: target.seasonId, unitId: target.unitId })) {
    throw ApiError.forbidden('Chức năng cập nhật chưa được mở cho hồ sơ này.', 'APPLICATION_REVISION_DISABLED');
  }
}

async function assertEligible(tx: RevisionTx, track: RevisionTrack, target: RevisionTarget): Promise<void> {
  const reason = await lockReason(tx, track, target);
  if (reason) throw ApiError.conflict(messages[reason], reason);
}

function assertExpectedVersion(current: number, draft: number, input: DraftInput): void {
  if (current !== input.expectedSubmittedRevision || draft !== input.expectedDraftVersion) {
    throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi tiếp tục.', 'APPLICATION_REVISION_CONFLICT');
  }
}

export async function getApplicationRevision(track: RevisionTrack, id: string, actor: RevisionActor) {
  assertActor(track, actor);
  if (!rolloutConfigured()) return disabled;
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const target = await readTarget(tx, track, id, actor);
    if (!canUseApplicationRevision(allowlist(), { track, seasonId: target.seasonId, unitId: target.unitId })) return disabled;
    const reason = await lockReason(tx, track, target);
    const saved = await readRevisionDraft(tx, { track, id: target.id });
    const draft: RevisionDraft | null = saved?.actor_user_id === actor.id
      ? { version: saved.version, application: saved.application } : null;
    return {
      enabled: true, eligible: !reason, reason: reason ? messages[reason] : null, draft,
      submittedRevision: submittedRevisionOf(target.application), application: target.application,
    };
  });
}

export async function requireRevisionUpload(track: RevisionTrack, id: string, actor: RevisionActor): Promise<void> {
  assertActor(track, actor);
  if (!rolloutConfigured()) throw ApiError.forbidden('Chức năng cập nhật hiện chưa mở.', 'APPLICATION_REVISION_DISABLED');
  const prisma = await dbManager.getClient();
  await prisma.$transaction(async (tx) => {
    const target = await readTarget(tx, track, id, actor);
    assertRollout(track, target);
    await assertEligible(tx, track, target);
  });
}

export async function requireRevisionOwnership(track: RevisionTrack, id: string, actor: RevisionActor): Promise<void> {
  assertActor(track, actor);
  const prisma = await dbManager.getClient();
  await prisma.$transaction(async (tx) => { await readTarget(tx, track, id, actor); });
}

export async function saveApplicationRevision(
  track: RevisionTrack, id: string, actor: RevisionActor, input: DraftInput & { application: RevisionApplication }
): Promise<RevisionDraft> {
  assertActor(track, actor);
  if (!rolloutConfigured()) throw ApiError.forbidden('Chức năng cập nhật hiện chưa mở.', 'APPLICATION_REVISION_DISABLED');
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const adapter = adapterFor(track);
    const target = await readTarget(tx, track, id, actor);
    assertRollout(track, target);
    await assertEligible(tx, track, target);
    const key = { track, id: target.id };
    const previous = await readRevisionDraft(tx, key);
    if (previous && previous.actor_user_id !== actor.id) throw ApiError.forbidden();
    const version = submittedRevisionOf(target.application);
    assertExpectedVersion(version, previous?.version ?? 0, input);
    if (previous && previous.base_version !== version) {
      throw ApiError.conflict('Bản đang sửa thuộc phiên bản hồ sơ cũ.', 'APPLICATION_REVISION_CONFLICT');
    }
    const candidate = adapter.build(target, input.application, false);
    const evidenceIds = adapter.evidenceIds(target.application);
    const application = await normalizeRevisionEvidence(
      tx, track, target.id, actor.id, candidate, target.application, adapter.evidenceIds(candidate), evidenceIds
    );
    if (!previous) {
      const submittedAt = new Date(target.submittedAt ?? target.application.schoolReview?.submittedAt ??
        target.application.submittedToSchoolAt ?? target.application.submittedAt ?? Number.NaN);
      if (!Number.isFinite(submittedAt.getTime())) {
        throw ApiError.conflict('Không xác định được thời điểm nộp hồ sơ.', 'APPLICATION_SUBMISSION_UNVERIFIED');
      }
      await appendRevisionHistory(tx, key, {
        version, application: target.application, evidenceIds,
        actorId: actor.id, publishedAt: submittedAt,
      });
    }
    const draft = { application, version: (previous?.version ?? 0) + 1 };
    await saveRevisionDraft(tx, key, { ...draft, base_version: version, actor_user_id: actor.id });
    return draft;
  });
}

export async function submitApplicationRevision(
  track: RevisionTrack, id: string, actor: RevisionActor, input: DraftInput & { requestId: string }
) {
  assertActor(track, actor);
  if (!rolloutConfigured()) throw ApiError.forbidden('Chức năng cập nhật hiện chưa mở.', 'APPLICATION_REVISION_DISABLED');
  const prisma = await dbManager.getClient();
  const adapter = adapterFor(track);
  const result = await prisma.$transaction(async (tx) => {
    const target = await readTarget(tx, track, id, actor);
    assertRollout(track, target);
    const key = { track, id: target.id };
    const receipt = await findRevisionByRequest(tx, key, input.requestId);
    if (receipt) {
      if (receipt.version !== input.expectedSubmittedRevision + 1 || receipt.source_draft_version !== input.expectedDraftVersion) {
        throw ApiError.conflict('Yêu cầu cập nhật này đã được dùng cho phiên bản khác.', 'APPLICATION_REVISION_CONFLICT');
      }
      return { application: receipt.application, submittedRevision: receipt.version };
    }
    await assertEligible(tx, track, target);
    const draft = await readRevisionDraft(tx, key);
    if (!draft) throw ApiError.conflict('Hồ sơ chưa có nội dung cập nhật.', 'APPLICATION_REVISION_EMPTY');
    if (draft.actor_user_id !== actor.id) throw ApiError.forbidden();
    const version = submittedRevisionOf(target.application);
    assertExpectedVersion(version, draft.version, input);
    if (draft.base_version !== version) {
      throw ApiError.conflict('Bản đang sửa thuộc phiên bản hồ sơ cũ.', 'APPLICATION_REVISION_CONFLICT');
    }
    const candidate = adapter.build(target, draft.application, true);
    const evidenceIds = adapter.evidenceIds(candidate);
    const previousEvidenceIds = adapter.evidenceIds(target.application);
    const application = await normalizeRevisionEvidence(
      tx, track, target.id, actor.id, candidate, target.application, evidenceIds, previousEvidenceIds
    );
    await publishRevisionEvidence(tx, track, target.id, actor.id, evidenceIds, previousEvidenceIds);
    await assertEligible(tx, track, target);
    const publishedAt = new Date();
    const published = await adapter.publish(tx, target, application, { version: version + 1, updatedAt: publishedAt.toISOString() });
    await appendRevisionHistory(tx, key, {
      version: version + 1, application: published, evidenceIds, actorId: actor.id, publishedAt,
      requestId: input.requestId, sourceDraftVersion: draft.version,
    });
    await deleteRevisionDraft(tx, key);
    return { application: published, submittedRevision: version + 1, target };
  });
  if (result.target) {
    try {
      adapter.afterPublish?.(result.target, result.application);
    } catch {
      logger.warn('Could not refresh cached portal state after application revision publication');
    }
  }
  return { application: result.application, submittedRevision: result.submittedRevision };
}
