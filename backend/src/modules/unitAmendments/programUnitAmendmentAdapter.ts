import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import {
  cachePortalProgramApplication, collectionFor,
  type PortalProgramApplication, type PortalProgramTrack,
} from '../domainPortal/programSchoolReview.store';
import { applyPortalDraft, portalEvidenceIds } from '../applicationRevisions/programRevisionAdapter';
import {
  isRelationalCollectiveSource, loadRelationalCollectiveForUnit, publishRelationalCollective,
} from '../applicationRevisions/relationalCollectiveRevision';
import type { RevisionApplication } from '../applicationRevisions/revisionTypes';
import type { UnitAmendmentAdapter } from './unitAmendmentTypes';
import { applyProgramUnitAmendment, isOpenProgramUnitReview, openProgramUnitRequests } from './programUnitAmendmentPolicy';

const requirementKeys = {
  'white-bird': ['wb01', 'wb02', 'wb03'],
  collective: ['tt01', 'tt02', 'tt03', 'tt04'],
} as const;

export function portalProgramAmendmentVersion(application: PortalProgramApplication): string {
  // Legacy supplemental writes can change dossier content without advancing the review version.
  return createHash('sha256').update(JSON.stringify(application)).digest('base64url');
}

function requirementAt(track: PortalProgramTrack, application: RevisionApplication, key: string) {
  return (track === 'collective' ? application[key] ?? application.requirements?.[key] : application.requirements?.[key]) ?? {};
}

function rosterByStudentCode(roster: RevisionApplication[]) {
  const students = new Map<string, RevisionApplication>(roster.map((member) => [member.studentCode, member]));
  if (students.size !== roster.length) {
    throw ApiError.badRequest('Danh sách thành viên chứa mã sinh viên bị trùng.', 'INVALID_MEMBER_ROSTER');
  }
  return students;
}

function synchronizeCollectiveRoster(official: RevisionApplication, application: RevisionApplication): RevisionApplication {
  const tt02 = application.tt02;
  const tt03 = application.tt03;
  const before02 = official.tt02.structuredMembers ?? [];
  const before03 = official.tt03.structuredRecognizedMembers ?? [];
  const after02 = tt02.structuredMembers ?? [];
  const after03 = tt03.structuredRecognizedMembers ?? [];
  if (isDeepStrictEqual(before02, after02) && isDeepStrictEqual(before03, after03)) return application;

  const roster = rosterByStudentCode(after02);
  const previousRecognition = rosterByStudentCode(before03);
  const nextRecognition = rosterByStudentCode(after03);
  for (const [studentCode, member] of roster) {
    if (previousRecognition.has(studentCode) && !nextRecognition.has(studentCode)) {
      roster.set(studentCode, { ...member, isSchoolSv5tRecognized: false });
    }
  }
  for (const [studentCode, member] of nextRecognition) {
    const previous = previousRecognition.get(studentCode);
    if (isDeepStrictEqual(previous, member)) continue;
    const current = roster.get(studentCode);
    if (previous && !current) {
      throw ApiError.badRequest('Một thành viên vừa bị gỡ vừa được sửa ở hai tiêu chuẩn.', 'INVALID_MEMBER_ROSTER');
    }
    const changes = Object.fromEntries(Object.entries(member).filter(([key, value]) => !isDeepStrictEqual(value, previous?.[key])));
    roster.set(studentCode, { ...current, ...changes });
  }
  const members = [...roster.values()];
  const recognized = members.filter((member) => member.isSchoolSv5tRecognized);
  const next02 = { ...tt02, structuredMembers: members, participatingCount: members.filter((member) => member.isParticipatingMovement).length };
  const next03 = { ...tt03, structuredRecognizedMembers: recognized, recognizedCount: recognized.length };
  return { ...application, tt02: next02, tt03: next03, requirements: { ...application.requirements, tt02: next02, tt03: next03 } };
}

export function prepareProgramUnitAmendment(
  track: PortalProgramTrack,
  official: PortalProgramApplication,
  incoming: RevisionApplication,
) {
  const fields = track === 'collective'
    ? Object.fromEntries(requirementKeys.collective.map((code) => [code, incoming[code]]))
    : {};
  const declared = applyPortalDraft(track, official, { ...fields, requirements: incoming.requirements });
  const application = track === 'collective' && official.relationalProjection
    ? synchronizeCollectiveRoster(official, declared)
    : declared;
  const affected = new Set<string>();
  for (const key of requirementKeys[track]) {
    if (!isDeepStrictEqual(requirementAt(track, application, key), requirementAt(track, official, key))) {
      affected.add(key.toUpperCase());
    }
  }
  if (track === 'collective') {
    const before02 = requirementAt(track, official, 'tt02');
    const before03 = requirementAt(track, official, 'tt03');
    const next02 = requirementAt(track, application, 'tt02');
    const next03 = requirementAt(track, application, 'tt03');
    const rosterChanged = !isDeepStrictEqual(before02.structuredMembers, next02.structuredMembers) ||
      !isDeepStrictEqual(before03.structuredRecognizedMembers, next03.structuredRecognizedMembers);
    if (rosterChanged || before02.totalMembers !== next02.totalMembers) {
      affected.add('TT02');
      affected.add('TT03');
    }
    if ((rosterChanged || before02.totalMembers !== next02.totalMembers ||
        before02.participatingCount !== next02.participatingCount || before03.recognizedCount !== next03.recognizedCount) &&
        (!Number.isSafeInteger(next02.totalMembers) || next02.totalMembers <= 0 ||
          [next02.participatingCount, next03.recognizedCount].some((count) => count != null && count > next02.totalMembers))) {
      throw ApiError.badRequest('Số thành viên tham gia hoặc được công nhận không thể vượt quá tổng số thành viên.', 'INVALID_MEMBER_COUNT');
    }
  }
  return { application, changedCriteria: requirementKeys[track].map((code) => code.toUpperCase()).filter((code) => affected.has(code)) };
}

export const programUnitAmendmentAdapter: UnitAmendmentAdapter = {
  async load(tx, track, id, actor) {
    if (track === 'individual') return null;
    if (!actor.authenticated || actor.role !== 'SCHOOL_OFFICER' || !actor.unitId) throw ApiError.forbidden();
    const rows = await tx.$queryRawUnsafe(
      'SELECT payload FROM portal_persistent_records WHERE collection = $1 AND record_key = $2 FOR UPDATE',
      collectionFor(track), id,
    ) as Array<{ payload: PortalProgramApplication }>;
    const application = rows[0]?.payload;
    if (!application) {
      if (track !== 'collective') return null;
      const collective = await loadRelationalCollectiveForUnit(tx, id, actor);
      if (!collective) return null;
      const review = collective.application.schoolReview;
      return {
        ...collective, eligible: collective.eligible && isOpenProgramUnitReview(review),
        openRequests: openProgramUnitRequests(review), reviewSnapshot: review,
        relationalApplicationId: collective.id,
      };
    }
    const review = application.schoolReview;
    if (actor.unitId !== review?.unitId || application.schoolReviewUnitId !== review.unitId) {
      throw ApiError.forbidden('Hồ sơ thuộc đơn vị xét sơ tuyển khác.');
    }
    return {
      id, seasonId: review.seasonId, unitId: review.unitId, unitName: application.schoolReviewUnitName ?? '',
      eligible: application.status === 'school_review' && isOpenProgramUnitReview(review) &&
        !application.finalResult && !application.submittedDirectlyToCityAt && !application.committeeSubmittedAt,
      reviewVersion: portalProgramAmendmentVersion(application), application, submittedAt: review.submittedAt,
      ownerUserId: application.preparedByUserId, openRequests: openProgramUnitRequests(review),
      reviewSnapshot: review, source: track,
    };
  },
  prepare(target, incoming) {
    const track = isRelationalCollectiveSource(target.source) ? 'collective' : target.source as PortalProgramTrack;
    return prepareProgramUnitAmendment(track, target.application, incoming);
  },
  async publish(tx, target, application, info) {
    const review = applyProgramUnitAmendment(
      target.application.schoolReview, info.affectedCriteria, info.closedRequestIds, info.version, info.updatedAt,
      info.actor, target.unitName,
    );
    review.lastUnitAmendment = application.lastUnitAmendment;
    if (isRelationalCollectiveSource(target.source)) {
      return publishRelationalCollective(tx, target, application, info, { review, uploaderId: info.actor.id });
    }
    const track = target.source as PortalProgramTrack;
    const next = { ...application, schoolReview: review, submittedRevision: info.version, updatedAt: info.updatedAt };
    const written = await tx.$executeRawUnsafe(
      'UPDATE portal_persistent_records SET payload = $3::jsonb, updated_at = NOW() WHERE collection = $1 AND record_key = $2',
      collectionFor(track), target.id, JSON.stringify(next),
    );
    if (written !== 1) throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại.', 'APPLICATION_VERSION_CONFLICT');
    return next;
  },
  afterPublish(target, application) {
    if (!isRelationalCollectiveSource(target.source)) {
      cachePortalProgramApplication(target.source as PortalProgramTrack, application);
    }
  },
  evidenceIds: portalEvidenceIds,
};
