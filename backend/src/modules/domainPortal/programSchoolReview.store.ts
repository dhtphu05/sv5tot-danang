import type { Request, RequestHandler, Response } from 'express';
import { ApiError } from '../../shared/errors/apiError';
import { isProgramSchoolReviewAwaitingTransfer, type ProgramSchoolReview } from '../schoolReviews/programSchoolReview.policy';
import {
  compareAndSetPortalProgramRecord,
  isNeonDbSyncEnabled,
  loadPortalProgramRecords,
  type PortalProgramCollection,
} from './domainPortal.dbSync';
import { isLegacyMockOrTestAppId, isTestRuntime, portalState, resolveSessionActor, savePortalStateToDisk } from './domainPortal.state';

export type PortalProgramTrack = 'collective' | 'white-bird';
export type PortalProgramApplication = Record<string, any> & { schoolReview?: ProgramSchoolReview };
export type PortalActor = ReturnType<typeof resolveSessionActor>;

const cityRoles = new Set(['ADMIN', 'CITY_MANAGER', 'CITY_OFFICER', 'CITY_COMMITTEE']);
const preparerRoles = new Set(['STUDENT', 'COLLECTIVE_PREPARER']);
const legacySchoolStatuses = new Set(['returned_for_correction', 'submitted_for_unit_confirmation']);
export const cityStatuses: Record<PortalProgramTrack, Set<string>> = {
  collective: new Set([
    'unit_confirmed_and_forwarded', 'city_unassigned', 'city_assigned', 'city_in_review',
    'city_under_review', 'city_supplement_pending', 'city_supplement_requested', 'city_supplement_returned', 'city_review_completed',
    'committee_pending', 'finalized', 'published',
  ]),
  'white-bird': new Set([
    'submitted', 'under_review', 'supplement_requested', 'supplement_returned',
    'awaiting_committee', 'recognized', 'not_recognized',
  ]),
};

export function collectionFor(track: PortalProgramTrack): PortalProgramCollection {
  return track === 'collective' ? 'collective_application' : 'white_bird_application';
}

function cacheFor(track: PortalProgramTrack): PortalProgramApplication[] {
  return track === 'collective' ? portalState.collectiveApplications : portalState.whiteBirdApplications;
}

export function requireProgramActor(req: Request): PortalActor {
  const actor = resolveSessionActor(req);
  if (!actor.authenticated) throw ApiError.unauthorized();
  return actor;
}

export function isProgramOwner(actor: PortalActor, app: PortalProgramApplication): boolean {
  if (!preparerRoles.has(actor.role)) return false;
  const existingOwner = String(app.preparedByUserId || '');
  return existingOwner === actor.id ||
    (Boolean(actor.email) && String(app.preparedByUserEmail || '').trim().toLowerCase() === actor.email.trim().toLowerCase());
}

export function assertProgramOwner(actor: PortalActor, app: PortalProgramApplication): void {
  if (!isProgramOwner(actor, app)) throw ApiError.forbidden('Bạn không có quyền cập nhật hồ sơ này.');
}

export function isProgramCityEligible(track: PortalProgramTrack, app: PortalProgramApplication): boolean {
  return cityStatuses[track].has(app.status) &&
    (!app.schoolReview || (app.schoolReview.status === 'forwarded' && Boolean(app.schoolReview.forwardingBatchId)));
}

export function isLegacySchoolApplication(app: PortalProgramApplication): boolean {
  return !app.schoolReview && legacySchoolStatuses.has(app.status);
}

export function isProgramAwaitingCityTransfer(track: PortalProgramTrack, app: PortalProgramApplication): boolean {
  return (app.status === 'school_review' && isProgramSchoolReviewAwaitingTransfer(app.schoolReview)) ||
    (track === 'collective' && isLegacySchoolApplication(app));
}

export function canReadProgram(
  track: PortalProgramTrack,
  actor: PortalActor,
  app: PortalProgramApplication,
  includeWaiting = false
): boolean {
  if (actor.role === 'SCHOOL_OFFICER') {
    return Boolean(actor.unitId && app.schoolReview?.unitId === actor.unitId);
  }
  return isProgramOwner(actor, app) ||
    (cityRoles.has(actor.role) && isProgramCityEligible(track, app)) ||
    (includeWaiting && actor.role === 'CITY_OFFICER' && isProgramAwaitingCityTransfer(track, app));
}

export function isProgramCityActor(actor: PortalActor): boolean {
  return cityRoles.has(actor.role);
}

export function canEditProgramDeclarations(
  app: PortalProgramApplication,
  criterion?: string
): boolean {
  if (app.status === 'draft' || app.status === 'returned_for_correction') return true;
  if (app.status === 'school_review' && app.schoolReview?.status === 'supplement_requested') {
    return !criterion || Boolean(app.schoolReview.supplement?.criteria.includes(criterion.toUpperCase()));
  }
  if (app.status === 'city_supplement_pending' || app.status === 'city_supplement_requested' || app.status === 'supplement_requested') return true;
  return false;
}

export function assertProgramSupplementWriteVersion(app: PortalProgramApplication, expected: unknown): void {
  const review = app.schoolReview;
  if (app.status !== 'school_review' || review?.status !== 'supplement_requested' ||
      !(app.lastUnitAmendment || review.lastUnitAmendment)) return;
  const supplied = typeof expected === 'string' && /^[1-9]\d*$/.test(expected) ? Number(expected) : expected;
  if (supplied !== (app.submittedRevision ?? review.submittedRevision ?? 1)) {
    throw ApiError.conflict('Hồ sơ vừa được đơn vị bổ sung. Vui lòng tải lại trước khi tiếp tục.', 'APPLICATION_REVISION_CONFLICT');
  }
}

export async function listPortalProgramApplications(track: PortalProgramTrack): Promise<PortalProgramApplication[]> {
  if (!isNeonDbSyncEnabled()) return cacheFor(track);
  const rows = await loadPortalProgramRecords(collectionFor(track));
  return rows.filter((app) => !isLegacyMockOrTestAppId(app.id));
}

export async function findPortalProgramApplication(
  track: PortalProgramTrack,
  id: string
): Promise<PortalProgramApplication | undefined> {
  if (!isTestRuntime() && isLegacyMockOrTestAppId(id)) return undefined;
  if (!isNeonDbSyncEnabled()) return cacheFor(track).find((app) => app.id === id);
  return (await loadPortalProgramRecords(collectionFor(track), id))[0];
}

export async function requirePortalProgramApplication(
  track: PortalProgramTrack,
  id: string
): Promise<PortalProgramApplication> {
  const app = await findPortalProgramApplication(track, id);
  if (!app) throw ApiError.notFound('hồ sơ');
  return app;
}

export async function persistPortalProgramApplication(
  track: PortalProgramTrack,
  previous: PortalProgramApplication | undefined,
  next: PortalProgramApplication
): Promise<void> {
  const records = cacheFor(track);
  const idx = records.findIndex((record) => record.id === next.id);
  const saved = isNeonDbSyncEnabled()
    ? await compareAndSetPortalProgramRecord(collectionFor(track), next.id, previous, next)
    : (idx < 0 ? !previous : records[idx] === previous);
  if (!saved) throw ApiError.conflict('Hồ sơ đã được cập nhật. Vui lòng tải lại trước khi tiếp tục.', 'APPLICATION_VERSION_CONFLICT');
  cachePortalProgramApplication(track, next);
  savePortalStateToDisk();
}

export function cachePortalProgramApplication(track: PortalProgramTrack, next: PortalProgramApplication): void {
  const records = cacheFor(track);
  const currentIdx = records.findIndex((record) => record.id === next.id);
  if (currentIdx < 0) records.unshift(next);
  else records[currentIdx] = next;
}

export function portalProgramHandler(
  handler: (req: Request, res: Response) => Promise<void>
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}
