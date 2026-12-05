/**
 * 5TOT Đà Nẵng — Collective Application Domain Service Unit Tests (Backend V2)
 *
 * Verifies canonical Collective rules:
 * - Shared Denominator: totalMembers
 * - TT02: 100% participation (participatingMembers === totalMembers)
 * - TT03: >= 20% SV5T integer math (recognizedMembers * 100 >= totalMembers * 20)
 * - Collective A: 42/42/9 (TT02 Met, TT03 Met)
 * - Collective B: 42/41/9 (TT02 Not Met, TT03 Met)
 * - Collective C: 42/42/8 (TT02 Met, TT03 Not Met)
 * - Mandatory school preliminary review before City intake
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeCollectiveApplicationRepository } from '../fakes/fakeCollectiveApplicationRepository';
import { FakeSeasonRepository } from '../fakes/fakeSeasonRepository';
import { FakeSchoolReviewUnitRepository } from '../fakes/fakeSchoolReviewUnitRepository';
import { CollectiveApplicationService } from '../../src/modules/collectiveApplications/collectiveApplication.service';
import { SeasonService } from '../../src/modules/seasons/season.service';
import { SchoolReviewUnitService } from '../../src/modules/schoolReviewUnits/schoolReviewUnit.service';
import type { AuthenticatedActor } from '../../src/modules/authorization/authorization.types';

describe('Backend V2: Collective Application Domain Service Unit Tests', () => {
  let fakeRepo: FakeCollectiveApplicationRepository;
  let seasonRepo: FakeSeasonRepository;
  let seasonService: SeasonService;
  let service: CollectiveApplicationService;

  const preparerActor: AuthenticatedActor = {
    userId: 'user-preparer-1',
    email: 'preparer@dut.udn.vn',
    fullName: 'Lê Văn B',
    activeRole: 'COLLECTIVE_PREPARER',
    roles: ['COLLECTIVE_PREPARER'],
    institutionId: 'inst-dut',
    schoolReviewUnitId: 'unit-udn',
    sessionId: 'sess-preparer-1',
  };

  beforeEach(() => {
    fakeRepo = new FakeCollectiveApplicationRepository();
    seasonRepo = new FakeSeasonRepository();
    seasonService = new SeasonService(seasonRepo);
    service = new CollectiveApplicationService(
      fakeRepo,
      seasonService,
      new SchoolReviewUnitService(new FakeSchoolReviewUnitRepository())
    );
  });

  it('evaluates Collective A boundary (42/42/9) -> TT02 100% Met, TT03 >= 20% Met', () => {
    const { tt02Meets, tt03Meets } = service.calculateThresholds(42, 42, 9);
    assert.equal(tt02Meets, true, 'TT02 should meet 100% threshold');
    assert.equal(tt03Meets, true, 'TT03 should meet >= 20% threshold (9*100 >= 42*20 => 900 >= 840)');
  });

  it('evaluates Collective B boundary (42/41/9) -> TT02 Not Met, TT03 Met', () => {
    const { tt02Meets, tt03Meets } = service.calculateThresholds(42, 41, 9);
    assert.equal(tt02Meets, false, 'TT02 fails because 41 !== 42');
    assert.equal(tt03Meets, true, 'TT03 meets threshold');
  });

  it('evaluates Collective C boundary (42/42/8) -> TT02 Met, TT03 Not Met', () => {
    const { tt02Meets, tt03Meets } = service.calculateThresholds(42, 42, 8);
    assert.equal(tt02Meets, true, 'TT02 meets 100% threshold');
    assert.equal(tt03Meets, false, 'TT03 fails because 8*100 = 800 < 840');
  });

  it('creates draft and updates totalMembers with shared denominator', async () => {
    const draft = await service.startOrResumeDraft(preparerActor, {
      collectiveUnitId: 'col-unit-21tclc-dt1',
    });
    assert.equal(draft.workflowStatus, 'DRAFT');
    assert.equal(draft.preparerUserId, preparerActor.userId);

    const updated = await service.updateTotalMembers(preparerActor, draft.id, 42);
    assert.equal(updated.totalMembers, 42);
  });

  it('synchronizes roster metrics and auto-computes advisory flags', async () => {
    const draft = await service.startOrResumeDraft(preparerActor, {
      collectiveUnitId: 'col-unit-21tclc-dt1',
    });
    await service.updateTotalMembers(preparerActor, draft.id, 2);

    await service.addRosterEntry(preparerActor, draft.id, {
      studentCode: '102210001',
      fullName: 'Trần Văn X',
      isParticipatingMovement: true,
      isSchoolSv5tRecognized: true,
      dataOrigin: 'MANUAL',
    });

    await service.addRosterEntry(preparerActor, draft.id, {
      studentCode: '102210002',
      fullName: 'Lê Thị Y',
      isParticipatingMovement: true,
      isSchoolSv5tRecognized: false,
      dataOrigin: 'MANUAL',
    });

    const detail = await service.getApplicationDetail(preparerActor, draft.id);
    assert.equal(detail.application.totalMembers, 2);
    assert.equal(detail.application.participatingMembers, 2);
    assert.equal(detail.application.recognizedMembers, 1);
    assert.equal(detail.application.tt02MeetsThreshold, true); // 2/2 = 100%
    assert.equal(detail.application.tt03MeetsThreshold, true); // 1/2 = 50% >= 20%
  });

  it('submits to the canonical school review unit within T04 and restricts City intake', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T00:00:00Z') });
    const draft = await service.startOrResumeDraft(preparerActor, {
      collectiveUnitId: 'col-unit-21tclc-dt1',
    });
    await service.updateTotalMembers(preparerActor, draft.id, 42);

    const submitted = await service.submitToSchool(preparerActor, draft.id);
    assert.equal(submitted.workflowStatus, 'SCHOOL_REVIEW');
    assert.equal(submitted.schoolReview?.unitId, 'unit-udn');
    assert.equal(submitted.schoolReview?.status, 'pending');
    assert.equal(submitted.submittedToCityAt == null, true);
    await assert.rejects(
      () => service.getApplicationDetail({ ...preparerActor, userId: 'other', activeRole: 'CITY_MANAGER' }, draft.id),
      { code: 'APPLICATION_NOT_AT_CITY' }
    );
    await assert.rejects(() => service.submitToCity(), { code: 'SCHOOL_REVIEW_REQUIRED' });

    const event = fakeRepo.auditEvents.find((e) => e.action === 'SUBMIT_COLLECTIVE_TO_SCHOOL');
    assert.ok(event);
  });

  it('routes requests and supplementary edits through the same unit and checks review revisions', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T00:00:00Z') });
    const draft = await service.startOrResumeDraft(preparerActor, { collectiveUnitId: 'col-unit-21tclc-dt1' });
    await service.updateTotalMembers(preparerActor, draft.id, 5);
    await service.submitToSchool(preparerActor, draft.id);
    const school: AuthenticatedActor = { ...preparerActor, userId: 'school', activeRole: 'SCHOOL_OFFICER', roles: ['SCHOOL_OFFICER'] };
    const request = { action: 'request_supplement', expectedVersion: 1, criteria: ['TT01'], note: 'Bổ sung quyết định' } as const;
    await assert.rejects(
      () => service.updateSchoolReview({ ...school, schoolReviewUnitId: 'unit-dtu' }, draft.id, { ...request, criteria: ['TT01'] }),
      { status: 403 }
    );
    const requested = await service.updateSchoolReview(school, draft.id, { ...request, criteria: ['TT01'] });
    assert.equal(requested.schoolReview?.status, 'supplement_requested');
    await assert.rejects(
      () => service.updateSchoolReview(preparerActor, draft.id, { action: 'resubmit', expectedVersion: 1 }),
      { code: 'VERSION_CONFLICT' }
    );
    const returned = await service.updateSchoolReview(preparerActor, draft.id, { action: 'resubmit', expectedVersion: 2 });
    assert.equal(returned.schoolReview?.status, 'supplement_returned');
    await assert.rejects(
      () => service.updateSchoolReview(school, draft.id, { action: 'complete', recommendation: 'recommended', expectedVersion: 3 }),
      { code: 'SCHOOL_REVIEW_INCOMPLETE' }
    );
    const version = 3;
    for (const [index, criterion] of ['TT01', 'TT02', 'TT03', 'TT04'].entries()) {
      await service.updateSchoolReview(school, draft.id, {
        action: 'criterion', criterion, judgment: 'met', expectedVersion: version + index,
      });
    }
    const completed = await service.updateSchoolReview(school, draft.id, {
      action: 'complete', recommendation: 'recommended', expectedVersion: 7,
    });
    assert.equal(completed.schoolReview?.status, 'recommended');
    assert.equal(completed.workflowStatus, 'SCHOOL_REVIEW');
    assert.equal(fakeRepo.auditEvents.at(-1)?.actorRole, 'SCHOOL_OFFICER');

    t.mock.timers.setTime(new Date('2026-12-11T00:00:00Z').getTime());
    await assert.rejects(
      () => service.updateSchoolReview(school, draft.id, {
        action: 'criterion', criterion: 'TT01', judgment: 'not_met', expectedVersion: 8,
      }),
      { code: 'SCHOOL_REVIEW_WINDOW_CLOSED' }
    );
  });

  it('lists City-eligible collective dossiers in the requested season only', async () => {
    const draft = await service.startOrResumeDraft(preparerActor, { collectiveUnitId: 'col-unit-21tclc-dt1' });
    const pendingReview = {
      seasonId: draft.seasonId,
      unitId: draft.schoolReviewUnitId,
      status: 'recommended' as const,
      version: 1,
      criteria: {},
      submittedAt: new Date().toISOString(),
    };
    fakeRepo.applications.set('awaiting-batch', {
      ...draft, id: 'awaiting-batch', workflowStatus: 'SCHOOL_REVIEW', schoolReview: pendingReview,
    });
    fakeRepo.applications.set('forwarded', {
      ...draft, id: 'forwarded', workflowStatus: 'CITY_UNASSIGNED',
      schoolReview: { ...pendingReview, status: 'forwarded', forwardingBatchId: 'batch-collective' },
    });
    fakeRepo.applications.set('legacy', {
      ...draft, id: 'legacy', workflowStatus: 'CITY_ASSIGNED',
    });
    fakeRepo.applications.set('previous-season', {
      ...draft, id: 'previous-season', workflowStatus: 'CITY_ASSIGNED', seasonId: 'season-2024-2025',
    });
    fakeRepo.applications.set('invalid-city-stage', {
      ...draft, id: 'invalid-city-stage', workflowStatus: 'CITY_UNASSIGNED', schoolReview: pendingReview,
    });

    const manager: AuthenticatedActor = {
      ...preparerActor, userId: 'city', activeRole: 'CITY_MANAGER', roles: ['CITY_MANAGER'],
    };
    const dossiers = await service.listCityApplications(manager, draft.seasonId);
    assert.deepEqual(dossiers.map(({ application }) => application.id).sort(), ['forwarded', 'legacy']);
    await assert.rejects(() => service.listCityApplications(preparerActor, draft.seasonId), { status: 403 });

    const officer: AuthenticatedActor = { ...manager, activeRole: 'CITY_OFFICER', roles: ['CITY_OFFICER'] };
    assert.deepEqual(
      (await service.listCityApplications(officer, draft.seasonId)).map(({ application }) => application.id).sort(),
      ['forwarded', 'legacy'],
    );
    const withWaiting = await service.listCityApplications(officer, draft.seasonId, true);
    assert.deepEqual(withWaiting.map(({ application }) => application.id).sort(), ['awaiting-batch', 'forwarded', 'legacy']);
    assert.equal((await service.getApplicationDetail(officer, 'awaiting-batch')).application.cityReviewReadOnly, true);
    assert.equal((await service.getApplicationDetail(officer, 'forwarded')).application.cityReviewReadOnly, undefined);
    assert.deepEqual(
      (await service.listCityApplications(manager, draft.seasonId, true)).map(({ application }) => application.id).sort(),
      ['forwarded', 'legacy'],
    );
    await assert.rejects(() => service.getApplicationDetail(officer, draft.id), { code: 'APPLICATION_NOT_AT_CITY' });
    await assert.rejects(() => service.getApplicationDetail(manager, 'awaiting-batch'), { code: 'APPLICATION_NOT_AT_CITY' });
    await service.assertEvidenceAccess(officer, 'awaiting-batch');
    await assert.rejects(() => service.assertEvidenceAccess(officer, 'awaiting-batch', true), { status: 403 });
  });
});
