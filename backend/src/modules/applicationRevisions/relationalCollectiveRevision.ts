import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { PrismaCollectiveApplicationRepository } from '../collectiveApplications/prismaCollectiveApplication.repository';
import {
  addRosterEntrySchema,
  updateTT01Schema,
  updateTT02Schema,
  updateTT03Schema,
  updateTT04Schema,
} from '../collectiveApplications/collectiveApplication.schemas';
import type { ProgramSchoolReview } from '../schoolReviews/programSchoolReview.policy';
import { isOpenProgramUnitReview } from '../unitAmendments/programUnitAmendmentPolicy';
import { changedProgramRevisionCriteria, projectProgramStudentRevision } from './programRevisionReview';
import { mapCollectiveSectionsToRelational, projectRelationalCollective } from './relationalCollectiveProjection';
import { isApplicationRevisionEnabled } from './revisionPolicy';
import type { RevisionActor, RevisionApplication, RevisionTarget, RevisionTx } from './revisionTypes';

const repository = new PrismaCollectiveApplicationRepository();
const nullableDate = z.string().datetime().nullable().optional();
const requirementSchemas = {
  TT01: updateTT01Schema.partial().extend({ tt01DecisionDate: nullableDate }),
  TT02: updateTT02Schema.partial().extend({ tt02CensusDate: nullableDate }),
  TT03: updateTT03Schema.partial(),
  TT04: updateTT04Schema.partial().extend({ tt04ConfirmationDate: nullableDate }),
};
type RequirementCode = keyof typeof requirementSchemas;

type RelationalCollectiveSource = {
  kind: 'relational-collective';
  actor: Pick<RevisionActor, 'email' | 'name'>;
  detail: RevisionApplication;
};

export function isRelationalCollectiveSource(source: unknown): source is RelationalCollectiveSource {
  return Boolean(source && typeof source === 'object' && 'kind' in source && source.kind === 'relational-collective');
}

async function readDetail(tx: RevisionTx, id: string, preparerUserId: string) {
  const detail = await repository.getRevisionApplicationDetail(tx, id, preparerUserId);
  if (!detail) throw ApiError.notFound('hồ sơ tập thể');
  return detail;
}

export async function hasRelationalCollectiveIdentifier(id: string): Promise<boolean> {
  const environment = getEnvironment();
  if (environment.BACKEND_DATABASE_MODE === 'offline' || !environment.DATABASE_URL) return false;
  const db = await dbManager.getClient();
  return Boolean(await db.collectiveApplication.findFirst({
    where: { OR: [{ id }, { applicationCode: id }] },
    select: { id: true },
  }));
}

export async function listRelationalCollectivesForOwner(actor: RevisionActor, id?: string) {
  const environment = getEnvironment();
  if (actor.role !== 'COLLECTIVE_PREPARER' || !actor.authenticated ||
      environment.BACKEND_DATABASE_MODE === 'offline' || !environment.DATABASE_URL) return [];
  const allowlist = (process.env.APPLICATION_REVISIONS_ALLOWLIST ?? '').split(';').flatMap((entry) => {
    const [track, seasonId, schoolReviewUnitId, ...rest] = entry.trim().split(':');
    return track === 'collective' && seasonId && schoolReviewUnitId && !rest.length
      ? [{ seasonId, schoolReviewUnitId }] : [];
  });
  const db = await dbManager.getClient();
  const grants = await db.collectivePreparerAuthorization.findMany({
    where: { userId: actor.id, isActive: true, revokedAt: null },
    select: { collectiveUnitId: true, seasonId: true },
  }) as Array<{ collectiveUnitId: string; seasonId: string }>;
  if (!grants.length) return [];
  const validGrants = new Set(grants.map((grant) => JSON.stringify([grant.collectiveUnitId, grant.seasonId])));
  const details = await repository.listRevisionApplicationDetails(db, actor.id, allowlist, id);
  return details.filter(({ application }) =>
    Boolean(application.schoolReview?.submittedAt) &&
    validGrants.has(JSON.stringify([application.collectiveUnitId, application.seasonId])) &&
    ((application.schoolReview?.submittedRevision ?? 0) > 1 ||
      isApplicationRevisionEnabled('collective', application.seasonId, application.schoolReviewUnitId))
  ).map((detail) => projectRelationalCollective(detail, actor));
}

async function lockRelationalCollective(tx: RevisionTx, id: string) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT id, "applicationCode", "seasonId", "collectiveUnitId", "preparerUserId",
       "schoolReviewUnitId", "forwardingBatchId"
     FROM "CollectiveApplication" WHERE id = $1 FOR UPDATE`,
    id,
  ) as Array<{
    id: string; applicationCode: string; seasonId: string; collectiveUnitId: string;
    preparerUserId: string; schoolReviewUnitId: string; forwardingBatchId: string | null;
  }>;
  return rows[0] ?? null;
}

async function assertUnambiguousCollective(tx: RevisionTx, row: { id: string; applicationCode: string }) {
  if (row.applicationCode !== row.id) {
    const portalAlias = await tx.$queryRawUnsafe(
      "SELECT 1 FROM portal_persistent_records WHERE collection = 'collective_application' AND record_key = $1",
      row.applicationCode,
    ) as unknown[];
    if (portalAlias.length) throw ApiError.conflict('Hồ sơ có dữ liệu từ nhiều nguồn. Vui lòng tải lại danh sách.', 'APPLICATION_VERSION_CONFLICT');
  }
}

export async function loadRelationalCollective(
  tx: RevisionTx,
  id: string,
  actor: RevisionActor
): Promise<RevisionTarget | null> {
  const row = await lockRelationalCollective(tx, id);
  if (!row) return null;
  if (actor.role !== 'COLLECTIVE_PREPARER' || row.preparerUserId !== actor.id) {
    throw ApiError.forbidden('Chỉ người đại diện lập hồ sơ mới có quyền chỉnh sửa hồ sơ này.');
  }
  await assertUnambiguousCollective(tx, row);
  const activeGrants = await tx.$queryRawUnsafe(
    `SELECT id FROM "CollectivePreparerAuthorization"
     WHERE "collectiveUnitId"=$1 AND "userId"=$2 AND "seasonId"=$3 AND "isActive"=TRUE AND "revokedAt" IS NULL
     FOR SHARE`,
    row.collectiveUnitId, actor.id, row.seasonId,
  ) as unknown[];
  if (!activeGrants.length) throw ApiError.forbidden('Quyền đại diện kê khai hồ sơ tập thể đã hết hiệu lực.');
  const detail = await readDetail(tx, id, actor.id);
  const app = detail.application;
  const review = app.schoolReview;
  return {
    id, application: projectRelationalCollective(detail, actor), seasonId: app.seasonId, unitId: app.schoolReviewUnitId,
    eligible: app.workflowStatus === 'SCHOOL_REVIEW' && !row.forwardingBatchId &&
      !app.submittedToCityAt && !app.assignedCityOfficerId &&
      app.officerOverallJudgment === 'NOT_REVIEWED' && isOpenProgramUnitReview(review) &&
      review?.seasonId === app.seasonId && review?.unitId === app.schoolReviewUnitId &&
      Object.keys(requirementSchemas).every((code) =>
        detail.requirements.some((requirement) => requirement.requirementCode === code)),
    source: { kind: 'relational-collective', actor, detail: JSON.parse(JSON.stringify(detail)) } satisfies RelationalCollectiveSource,
  };
}

export async function loadRelationalCollectiveForUnit(tx: RevisionTx, id: string, actor: RevisionActor) {
  const row = await lockRelationalCollective(tx, id);
  if (!row) return null;
  if (actor.role !== 'SCHOOL_OFFICER' || !actor.unitId || actor.unitId !== row.schoolReviewUnitId) {
    throw ApiError.forbidden('Hồ sơ thuộc đơn vị xét sơ tuyển khác.');
  }
  await assertUnambiguousCollective(tx, row);
  const detail = await readDetail(tx, id, row.preparerUserId);
  const app = detail.application;
  const review = app.schoolReview;
  const owner = await tx.user.findUnique({
    where: { id: row.preparerUserId }, select: { email: true, fullName: true },
  });
  const ownerContact = {
    name: owner?.fullName ?? app.preparerName ?? '',
    email: owner?.email ?? '',
  };
  return {
    id, application: projectRelationalCollective(detail, ownerContact), seasonId: app.seasonId, unitId: app.schoolReviewUnitId,
    unitName: app.schoolReviewUnitName ?? '', ownerUserId: app.preparerUserId,
    reviewVersion: `${app.version}:${review?.version ?? 0}`, submittedAt: review?.submittedAt,
    eligible: app.workflowStatus === 'SCHOOL_REVIEW' && !row.forwardingBatchId &&
      !app.submittedToCityAt && !app.assignedCityOfficerId &&
      review?.seasonId === app.seasonId && review?.unitId === app.schoolReviewUnitId &&
      Object.keys(requirementSchemas).every((code) =>
        detail.requirements.some((requirement) => requirement.requirementCode === code)),
    source: { kind: 'relational-collective', actor: ownerContact, detail: JSON.parse(JSON.stringify(detail)) } satisfies RelationalCollectiveSource,
  };
}

function readEvidenceLinks(value: unknown): Array<{ evidenceObjectId: string }> {
  if (!Array.isArray(value)) throw ApiError.badRequest('Danh sách minh chứng không hợp lệ.', 'REVISION_INVALID_EVIDENCE');
  const links = new Map<string, { evidenceObjectId: string }>();
  for (const link of value) {
    if (typeof link?.evidenceObjectId !== 'string' || !link.evidenceObjectId.trim()) {
      throw ApiError.badRequest('Danh sách minh chứng không hợp lệ.', 'REVISION_INVALID_EVIDENCE');
    }
    links.set(link.evidenceObjectId, { evidenceObjectId: link.evidenceObjectId });
  }
  return [...links.values()];
}

function reviseRequirement(official: RevisionApplication, incoming?: RevisionApplication): RevisionApplication {
  if (!incoming) return official;
  const schema = requirementSchemas[official.requirementCode as RequirementCode];
  if (!schema) throw ApiError.badRequest('Tiêu chuẩn tập thể không hợp lệ.');
  const changes = Object.fromEntries(Object.entries(incoming).filter(([key, value]) => value !== official[key]));
  const parsed = schema.safeParse(changes);
  if (!parsed.success) throw ApiError.badRequest('Nội dung tiêu chuẩn tập thể không hợp lệ.');
  const links = incoming.evidenceLinks === undefined
    ? official.evidenceLinks
    : readEvidenceLinks(incoming.evidenceLinks).map((link) =>
      official.evidenceLinks?.find((existing: RevisionApplication) => existing.evidenceObjectId === link.evidenceObjectId) ?? link);
  return { ...official, ...parsed.data, evidenceLinks: links };
}

function reviseRoster(original: RevisionApplication[], incoming: unknown): RevisionApplication[] {
  if (incoming === undefined) return original;
  if (!Array.isArray(incoming)) throw ApiError.badRequest('Danh sách thành viên không hợp lệ.');
  const oldMembers = new Map(original.map((member) => [member.studentCode, member]));
  const members = new Map<string, RevisionApplication>();
  for (const member of incoming) {
    const old = oldMembers.get(member?.studentCode);
    if (old && isDeepStrictEqual(old, member)) {
      if (members.has(old.studentCode)) throw ApiError.badRequest('Danh sách thành viên chứa mã sinh viên bị trùng.');
      members.set(old.studentCode, old);
      continue;
    }
    const normalized = Object.fromEntries(
      Object.entries(member ?? {}).filter(([, value]) => value !== null),
    );
    const parsed = addRosterEntrySchema.safeParse(normalized);
    if (!parsed.success || members.has(parsed.data.studentCode)) {
      throw ApiError.badRequest('Danh sách thành viên không hợp lệ hoặc chứa mã sinh viên bị trùng.');
    }
    members.set(parsed.data.studentCode, {
      ...old, ...parsed.data, dataOrigin: old?.dataOrigin ?? 'MANUAL',
    });
  }
  return [...members.values()];
}

function buildRelationalCollectiveDraft(
  official: RevisionApplication,
  incoming: RevisionApplication
): RevisionApplication {
  const totalMembers = incoming.application?.totalMembers ?? official.application.totalMembers;
  if (!Number.isSafeInteger(totalMembers) || totalMembers <= 0 || totalMembers > 2_147_483_647) {
    throw ApiError.badRequest('Tổng số thành viên tập thể phải lớn hơn 0.', 'TOTAL_MEMBERS_REQUIRED');
  }
  if (incoming.requirements !== undefined && !Array.isArray(incoming.requirements)) {
    throw ApiError.badRequest('Danh sách tiêu chuẩn tập thể không hợp lệ.');
  }
  const requirements = official.requirements.map((requirement: RevisionApplication) =>
    reviseRequirement(requirement, incoming.requirements?.find(
      (entry: RevisionApplication) => entry?.requirementCode === requirement.requirementCode,
    )));
  const roster = reviseRoster(official.memberRosterPreview.data, incoming.memberRosterPreview?.data);
  return {
    ...official,
    application: { ...official.application, ...incoming.application, totalMembers },
    requirements,
    memberRosterPreview: { data: roster, pagination: { limit: roster.length, totalCount: roster.length, hasMore: false } },
  };
}

async function publishRoster(
  tx: RevisionTx,
  id: string,
  original: RevisionApplication[],
  next: RevisionApplication[]
): Promise<void> {
  const byCode = new Map(original.map((member) => [member.studentCode, member]));
  const removed = new Set(byCode.keys());
  for (const member of next) {
    removed.delete(member.studentCode);
    const old = byCode.get(member.studentCode);
    if (old && isDeepStrictEqual(old, member)) continue;
    const data = addRosterEntrySchema.parse(Object.fromEntries(
      Object.entries(member).filter(([, value]) => value !== null),
    ));
    await tx.collectiveMemberRosterEntry.upsert({
      where: { collectiveApplicationId_studentCode: { collectiveApplicationId: id, studentCode: data.studentCode } },
      create: { ...data, collectiveApplicationId: id },
      update: data,
    });
  }
  if (removed.size) await tx.collectiveMemberRosterEntry.deleteMany({
    where: { collectiveApplicationId: id, studentCode: { in: [...removed] } },
  });
}

async function publishRequirement(
  tx: RevisionTx,
  official: RevisionApplication,
  submitted: RevisionApplication,
  actorId: string,
  now: Date
): Promise<number> {
  const links = readEvidenceLinks(submitted.evidenceLinks ?? []);
  const oldLinks = readEvidenceLinks(official.evidenceLinks ?? []);
  const nextIds = new Set(links.map(({ evidenceObjectId }) => evidenceObjectId));
  const oldIds = new Set(oldLinks.map(({ evidenceObjectId }) => evidenceObjectId));
  const removed = oldLinks.filter(({ evidenceObjectId }) => !nextIds.has(evidenceObjectId));
  const added = links.filter(({ evidenceObjectId }) => !oldIds.has(evidenceObjectId));
  if (removed.length) await tx.applicationEvidenceLink.updateMany({
    where: {
      collectiveRequirementId: official.id,
      evidenceObjectId: { in: removed.map(({ evidenceObjectId }) => evidenceObjectId) },
      unlinkedAt: null,
    },
    data: { unlinkedAt: now },
  });
  if (added.length) await tx.applicationEvidenceLink.createMany({
    data: added.map((link) => ({ ...link, collectiveRequirementId: official.id, linkedByUserId: actorId, linkedAt: now })),
  });

  const schema = requirementSchemas[official.requirementCode as RequirementCode];
  const patch = schema.parse(Object.fromEntries(Object.entries(submitted).filter(([key, value]) => value !== official[key])));
  if (Object.keys(patch).length || added.length || removed.length) {
    const data = Object.fromEntries(Object.entries(patch).map(([key, value]) =>
      [key, key.endsWith('Date') && typeof value === 'string' ? new Date(value) : value]));
    await tx.collectiveRequirementRecord.update({
      where: { id: official.id },
      data: { ...data, evidenceCount: nextIds.size },
    });
  }
  return nextIds.size;
}

export async function publishRelationalCollective(
  tx: RevisionTx,
  target: RevisionTarget,
  next: RevisionApplication,
  info: { version: number; updatedAt: string },
  amendment?: { review: ProgramSchoolReview; uploaderId: string },
): Promise<RevisionApplication> {
  if (!isRelationalCollectiveSource(target.source)) throw ApiError.internal();
  const official = target.source.detail;
  const nextDetail = buildRelationalCollectiveDraft(official, mapCollectiveSectionsToRelational(next, target.application));
  const app = official.application;
  const now = new Date(info.updatedAt);
  const roster = nextDetail.memberRosterPreview.data as RevisionApplication[];
  const oldRoster = official.memberRosterPreview.data as RevisionApplication[];
  const rosterChanged = !isDeepStrictEqual(roster, oldRoster);
  if (rosterChanged) await publishRoster(tx, target.id, oldRoster, roster);
  let totalEvidenceCount = 0;
  for (let index = 0; index < official.requirements.length; index++) {
    totalEvidenceCount += await publishRequirement(tx, official.requirements[index], nextDetail.requirements[index],
      amendment?.uploaderId ?? app.preparerUserId, now);
  }
  const participatingMembers = rosterChanged ? roster.filter((member) => member.isParticipatingMovement).length : nextDetail.application.participatingMembers;
  const recognizedMembers = rosterChanged ? roster.filter((member) => member.isSchoolSv5tRecognized).length : nextDetail.application.recognizedMembers;
  const totalMembers = nextDetail.application.totalMembers;
  if (amendment && (participatingMembers > totalMembers || recognizedMembers > totalMembers)) {
    throw ApiError.badRequest('Số thành viên tham gia hoặc được công nhận không thể vượt quá tổng số thành viên.', 'INVALID_MEMBER_COUNT');
  }
  const tt01 = nextDetail.requirements.find((record: RevisionApplication) => record.requirementCode === 'TT01');
  const tt04 = nextDetail.requirements.find((record: RevisionApplication) => record.requirementCode === 'TT04');
  await tx.collectiveApplication.update({
    where: { id: target.id, version: app.version },
    data: {
      schoolReview: amendment?.review ?? projectProgramStudentRevision(
        app.schoolReview, changedProgramRevisionCriteria('collective', target.application, next), info.version, now,
      ),
      version: { increment: 1 },
      collectiveNameSnapshot: nextDetail.application.collectiveNameSnapshot,
      totalMembers, participatingMembers, recognizedMembers, totalEvidenceCount,
      rosterRowCount: rosterChanged ? roster.length : app.rosterRowCount,
      tt01IsSchoolRecognized: tt01?.tt01RecognitionStatus
        ? tt01.tt01RecognitionStatus === 'RECOGNIZED' : app.tt01IsSchoolRecognized,
      tt02MeetsThreshold: participatingMembers === totalMembers,
      tt03MeetsThreshold: recognizedMembers * 5 >= totalMembers,
      tt04ViolationStatus: tt04?.tt04ViolationStatus ?? app.tt04ViolationStatus,
      updatedAt: now,
    },
  });
  return projectRelationalCollective(await readDetail(tx, target.id, app.preparerUserId), target.source.actor);
}
