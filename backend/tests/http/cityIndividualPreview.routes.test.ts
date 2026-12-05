import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app/createApp';
import { getEnvironment } from '../../src/config/environment';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';

describe('City Officer individual dossier preview', () => {
  const draftId = 'preview-individual-draft';
  const submittedId = 'preview-individual-submitted';
  const forwardedId = 'preview-individual-forwarded';
  const ids = new Set([draftId, submittedId, forwardedId]);
  const officer = { sub: 'preview-city-officer', activeRole: 'CITY_OFFICER' };
  const submittedAt = '2026-12-05T04:45:00.000Z';
  let baseUrl: string;
  let server: Server;

  before(async () => {
    for (const applicationId of ids) {
      portalState.studentApplications[applicationId] = {
        applicationId,
        student: { email: `${applicationId}@example.test`, fullName: 'Tên lúc nộp' },
        status: applicationId === draftId ? 'draft' : 'under_review',
        schoolPreliminaryStatus: applicationId === draftId ? 'school_not_submitted' :
          applicationId === forwardedId ? 'forwarded_to_city' : 'pending_intake',
        ...(applicationId === draftId ? {} : { submittedAt }),
      };
      portalState.individualStaffRecords.push({
        applicationId,
        submittedAt, // Staff synchronization writes a display date even for drafts.
        schoolReviewUnitId: 'unit-udn',
        currentReviewStage: applicationId === forwardedId ? 'CITY' : 'SCHOOL',
        schoolPreliminaryStatus: applicationId === forwardedId ? 'forwarded_to_city' : 'pending_intake',
        ...(applicationId === forwardedId ? {
          schoolReviewSummary: { isForwardedToCity: true, forwardedAt: submittedAt },
        } : {}),
      });
    }
    portalState.studentProfiles.set(`email:${submittedId}@example.test`, { fullName: 'Tên đã cập nhật' });
    await new Promise<void>((resolve) => {
      server = createApp().listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v2/portal`;
        resolve();
      });
    });
  });

  after(async () => {
    for (const id of ids) delete portalState.studentApplications[id];
    portalState.studentProfiles.delete(`email:${submittedId}@example.test`);
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => !ids.has(record.applicationId));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function call(
    path: string,
    method = 'GET',
    body?: object,
    actor: typeof officer & { schoolReviewUnitId?: string } = officer
  ) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}`,
        'Content-Type': 'application/json',
        'x-enforce-production-auth': '1',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  const base = '/individual/applications';

  it('lists a submitted dossier as read-only and omits drafts even if staff metadata has a date', async () => {
    const response = await call(base);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { data } = await response.json() as { data: { applicationId: string; cityReviewReadOnly?: boolean }[] };
    assert.equal(data.find((record) => record.applicationId === submittedId)?.cityReviewReadOnly, true);
    assert.equal(data.some((record) => record.applicationId === draftId), false);
    assert.equal(data.find((record) => record.applicationId === forwardedId)?.cityReviewReadOnly, undefined);
  });

  it('opens submitted records and prevents direct draft lookup through every individual read route', async () => {
    const detail = await call(`${base}/${submittedId}`);
    assert.equal(detail.status, 200);
    const { data: record } = await detail.json() as { data: { cityReviewReadOnly?: boolean } };
    assert.equal(record.cityReviewReadOnly, true);
    const workspace = await call(`${base}/${submittedId}/review-workspace`);
    assert.equal(workspace.status, 200);
    const { data } = await workspace.json() as { data: { record: { cityReviewReadOnly?: boolean } } };
    assert.equal(data.record.cityReviewReadOnly, true);
    const savedStudentApplication = structuredClone(portalState.studentApplications[submittedId]);
    const studentView = await call(`${base}/${submittedId}/student-view`);
    assert.equal(studentView.status, 200);
    assert.equal(studentView.headers.get('cache-control'), 'private, no-store');
    const { data: studentApplication } = await studentView.json() as { data: { student: { fullName: string } } };
    assert.equal(studentApplication.student.fullName, 'Tên đã cập nhật');
    assert.deepEqual(portalState.studentApplications[submittedId], savedStudentApplication);
    for (const suffix of ['', '/review-workspace', '/student-view']) {
      assert.equal((await call(`${base}/${draftId}${suffix}`)).status, 404);
    }
    assert.equal((await call('/school-review/applications')).status, 200);
    const schoolList = await call('/school-review/applications');
    const { data: schoolItems } = await schoolList.json() as { data: { applicationId: string }[] };
    assert.equal(schoolItems.some((item) => item.applicationId === draftId), false);
  });

  it('rejects premature workspace changes and student mutations, preserving the forwarded workspace', async () => {
    const payload = {
      workspaceState: { reviewStage: 'CITY' },
      schoolPreliminaryStatus: 'forwarded_to_city',
      workflowStatus: 'review_completed',
      studentSupplementCreated: { id: 'invalid-supplement' },
    };
    assert.equal((await call(`${base}/${submittedId}/review-workspace`, 'PUT', payload)).status, 403);
    assert.equal(portalState.studentApplications[submittedId].schoolPreliminaryStatus, 'pending_intake');
    assert.equal((await call(`${base}/${submittedId}/student-view`, 'PUT', payload)).status, 403);
    assert.equal((await call(`${base}/${submittedId}/supplement`, 'POST', payload)).status, 403);
    assert.equal((await call(`${base}/${forwardedId}/review-workspace`, 'PUT', {
      workspaceState: { reviewStage: 'CITY', criterionCompletedMap: {} },
    })).status, 200);
  });

  it('keeps the server workflow when students save details from stale application views', async () => {
    const save = async (id: string, application: object) => call(`${base}/${id}/student-view`, 'PUT', { application }, {
      sub: id,
      activeRole: 'STUDENT',
    });
    const draft = await save(draftId, {
      ...portalState.studentApplications[forwardedId],
      criteria: [],
      otherAchievements: [{ id: 'draft-declaration' }],
    });
    assert.equal(draft.status, 200);
    assert.equal(portalState.studentApplications[draftId].status, 'draft');
    assert.equal(portalState.studentApplications[draftId].submittedAt, undefined);
    assert.equal(portalState.studentApplications[draftId].schoolPreliminaryStatus, 'school_not_submitted');
    assert.equal(portalState.studentApplications[draftId].otherAchievements.length, 1);
    assert.equal((await call(`${base}/${draftId}`)).status, 404);

    const forwarded = await save(forwardedId, { status: 'draft', reviewStage: 'SCHOOL', schoolPreliminaryStatus: 'school_not_submitted' });
    assert.equal(forwarded.status, 200);
    assert.equal(portalState.studentApplications[forwardedId].schoolPreliminaryStatus, 'forwarded_to_city');
    assert.equal(portalState.studentApplications[forwardedId].submittedAt, submittedAt);
  });

  it('preserves official transfer fields when a school workspace saves a stale applicant snapshot', async () => {
    const schoolOfficer = {
      sub: 'preview-school-officer',
      activeRole: 'SCHOOL_OFFICER',
      schoolReviewUnitId: 'unit-udn',
    };
    const save = await call(`${base}/${submittedId}/review-workspace`, 'PUT', {
      workspaceState: { reviewStage: 'CITY', criterionCompletedMap: { ethics: true } },
      workflowStatus: 'waiting_decision',
      schoolPreliminaryStatus: 'school_forwarded',
      studentApplication: {
        ...portalState.studentApplications[submittedId],
        reviewStage: 'COMMITTEE',
        status: 'recognized',
        submittedAt: '2026-12-06T00:00:00.000Z',
        forwardedToCityAt: '2026-12-06T00:00:00.000Z',
        schoolPreliminaryStatus: 'forwarded_to_city',
      },
    }, schoolOfficer);
    assert.equal(save.status, 200);
    const record = portalState.individualStaffRecords.find((item) => item.applicationId === submittedId);
    assert.equal(record?.workspaceState.reviewStage, 'SCHOOL');
    assert.equal(record?.schoolPreliminaryStatus, 'pending_intake');
    assert.notEqual(record?.workflowStatus, 'waiting_decision');
    const stored = portalState.studentApplications[submittedId];
    assert.equal(stored.status, 'under_review');
    assert.notEqual(stored.reviewStage, 'COMMITTEE');
    assert.equal(stored.submittedAt, submittedAt);
    assert.equal(stored.forwardedToCityAt, undefined);

    const stillWaiting = await call(`${base}/${submittedId}`);
    const { data } = await stillWaiting.json() as { data: { cityReviewReadOnly?: boolean } };
    assert.equal(data.cityReviewReadOnly, true);
  });

  it('removes the preview restriction when the school actually forwards the dossier', async () => {
    const forward = await call(`/school-review/applications/${submittedId}/forward`, 'POST', undefined, {
      sub: 'preview-school-officer',
      activeRole: 'SCHOOL_OFFICER',
      schoolReviewUnitId: 'unit-udn',
    });
    assert.equal(forward.status, 200);
    const detail = await call(`${base}/${submittedId}`);
    const { data } = await detail.json() as { data: { currentReviewStage: string; cityReviewReadOnly?: boolean } };
    assert.equal(data.currentReviewStage, 'CITY');
    assert.equal(data.cityReviewReadOnly, undefined);
    assert.equal((await call(`${base}/${submittedId}/review-workspace`, 'PUT', {
      workspaceState: { reviewStage: 'CITY', criterionCompletedMap: {} },
    })).status, 200);
  });
});
