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
  const documentUrl = `data:application/pdf;base64,${'A'.repeat(250_000)}`;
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
        ...(applicationId === forwardedId ? {
          criteria: [{
            id: 'academic',
            requirements: [{ id: 'shadowed', declarations: [{ id: 'not-listed' }] }],
            groups: [{
              requirements: [{
                id: 'academic-gpa',
                code: 'TC2.1',
                declarations: [{
                  id: 'gpa-declaration',
                  value: '3,80',
                  detail: 'Kết quả cả năm',
                  metadata: { gpaScale: '4' },
                  evidenceFiles: [{
                    id: 'gpa-file',
                    name: 'Bảng điểm.pdf',
                    status: 'needs_verification',
                    url: documentUrl,
                    base64Content: 'raw-evidence-bytes',
                  }],
                  evidence: [{ id: 'ignored-file' }],
                }],
              }],
            }],
          }, {
            id: 'volunteer',
            groups: [{ requirements: [] }],
            requirements: [{
              id: 'volunteer-activities',
              declarations: [{
                id: 'old-declaration',
                evidence: [{ id: 'legacy-file', fileName: 'Giấy xác nhận.pdf', url: documentUrl }],
              }, {
                id: 'removed-file-declaration',
                evidenceFiles: [],
                evidence: [{ id: 'removed-file' }],
              }],
            }],
          }],
        } : {}),
      };
      portalState.individualStaffRecords.push({
        applicationId,
        submittedAt, // Staff synchronization writes a display date even for drafts.
        schoolReviewUnitId: 'unit-udn',
        currentReviewStage: applicationId === forwardedId ? 'CITY' : 'SCHOOL',
        schoolPreliminaryStatus: applicationId === forwardedId ? 'forwarded_to_city' : 'pending_intake',
        ...(applicationId === submittedId ? {
          criteria: [{ id: 'legacy-staff-criterion', requirements: [] }],
          studentApplication: { applicationId, otherAchievements: [{ id: 'legacy-achievement' }] },
        } : {}),
        ...(applicationId === forwardedId ? {
          workspaceState: { reviewStage: 'CITY', applicationId },
          studentApplication: structuredClone(portalState.studentApplications[applicationId]),
          schoolReviewSummary: {
            isForwardedToCity: true,
            forwardedAt: submittedAt,
            decisionDocumentMetadata: {
              fileId: 'school-decision-pdf',
              fileName: 'Quyết định.pdf',
              fileSize: 250_000,
              fileUrl: documentUrl,
              decisionNumber: '12/QĐ',
            },
          },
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

  it('returns the compact city queue with eligibility flags, criterion metadata and no document contents', async () => {
    const response = await call(`${base}?view=city-queue`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.text();
    assert.equal(/data:application\/pdf;base64|raw-evidence-bytes/.test(body), false, 'Queue includes PDF contents');
    const { data, count } = JSON.parse(body);
    assert.equal(count, data.length);
    assert.equal(data.some((record: { applicationId: string }) => record.applicationId === draftId), false);
    const submitted = data.find((record: { applicationId: string }) => record.applicationId === submittedId);
    assert.equal(submitted.cityReviewReadOnly, true);
    assert.equal(submitted.criteria, undefined);
    assert.deepEqual(submitted.cityQueueCriteria, [{ id: 'legacy-staff-criterion', requirements: [] }]);
    const forwarded = data.find((record: { applicationId: string }) => record.applicationId === forwardedId);
    assert.equal(forwarded.currentReviewStage, 'CITY');
    assert.equal(forwarded.cityReviewReadOnly, undefined);
    assert.equal(forwarded.studentApplication, undefined);
    assert.equal(forwarded.workspaceState, undefined);
    assert.deepEqual(forwarded.schoolReviewSummary.decisionDocumentMetadata, {
      fileId: 'school-decision-pdf',
      fileName: 'Quyết định.pdf',
      fileSize: 250_000,
      decisionNumber: '12/QĐ',
    });
    assert.deepEqual(forwarded.cityQueueCriteria, [{
      id: 'academic',
      requirements: [{
        id: 'academic-gpa',
        code: 'TC2.1',
        declarations: [{
          id: 'gpa-declaration',
          value: '3,80',
          detail: 'Kết quả cả năm',
          metadata: { gpaScale: '4' },
          evidenceFiles: [{ id: 'gpa-file', name: 'Bảng điểm.pdf', status: 'needs_verification' }],
        }],
      }],
    }, {
      id: 'volunteer',
      requirements: [{
        id: 'volunteer-activities',
        declarations: [{
          id: 'old-declaration',
          evidenceFiles: [{ id: 'legacy-file', fileName: 'Giấy xác nhận.pdf' }],
        }, {
          id: 'removed-file-declaration',
          evidenceFiles: [],
        }],
      }],
    }]);
  });

  it('keeps full individual data on other views and requires authentication for the compact queue', async () => {
    const anonymous = await fetch(`${baseUrl}${base}?view=city-queue`, {
      headers: { 'x-enforce-production-auth': '1' },
    });
    assert.equal(anonymous.status, 401);

    for (const response of [
      await call(base),
      await call(`${base}?view=city-queue`, 'GET', undefined, {
        sub: 'preview-city-manager',
        activeRole: 'CITY_MANAGER',
      }),
    ]) {
      assert.equal(response.status, 200);
      const { data } = await response.json();
      const forwarded = data.find((record: { applicationId: string }) => record.applicationId === forwardedId);
      assert.equal(forwarded.cityQueueCriteria, undefined);
      assert.equal(forwarded.workspaceState.applicationId, forwardedId);
      assert.equal(forwarded.schoolReviewSummary.decisionDocumentMetadata.fileUrl, documentUrl);
      assert.equal(forwarded.studentApplication.criteria[0].id, 'academic');
    }

    const detail = await call(`${base}/${forwardedId}`);
    assert.equal(detail.status, 200);
    const { data: record } = await detail.json();
    assert.equal(record.schoolReviewSummary.decisionDocumentMetadata.fileUrl, documentUrl);
    assert.equal(record.studentApplication.criteria[0].groups[0].requirements[0].declarations[0].evidenceFiles[0].url, documentUrl);
    const workspace = await call(`${base}/${forwardedId}/review-workspace`);
    assert.equal(workspace.status, 200);
    const { data } = await workspace.json();
    assert.equal(data.workspaceState.applicationId, forwardedId);
    assert.equal(data.record.schoolReviewSummary.decisionDocumentMetadata.fileUrl, documentUrl);
    assert.equal(data.studentApplication.criteria[0].id, 'academic');
  });

  it('returns each review payload only once to city officers and still refreshes profile data separately', async () => {
    const endpoint = `${base}/${forwardedId}/review-workspace`;
    const original = await (await call(endpoint)).json();
    const response = await call(`${endpoint}?view=compact`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { data } = await response.json();
    assert.equal(data.workspaceState, undefined);
    assert.equal(data.record.workspaceState, undefined);
    assert.equal(data.record.studentApplication, undefined);
    assert.ok(JSON.stringify(data).length < 0.7 * JSON.stringify(original.data).length);
    assert.deepEqual(data.workspace, original.data.workspace);
    assert.deepEqual(data.studentApplication, original.data.studentApplication);
    assert.deepEqual(data.record.schoolReviewSummary, original.data.record.schoolReviewSummary);
    const manager = await call(`${endpoint}?view=compact`, 'GET', undefined, {
      sub: 'preview-city-manager', activeRole: 'CITY_MANAGER',
    });
    assert.deepEqual((await manager.json()).data.workspaceState, original.data.workspaceState);

    const legacy = await (await call(`${base}/${submittedId}/review-workspace?view=compact`)).json();
    assert.equal(legacy.data.record.cityReviewReadOnly, true);
    assert.deepEqual(legacy.data.studentApplication.otherAchievements, [{ id: 'legacy-achievement' }]);
    const profile = await call(`${base}/${submittedId}/student-view?view=review-profile`);
    assert.equal((await profile.json()).data.student.fullName, 'Tên đã cập nhật');
    const { data: current } = await (await call(`${base}/${forwardedId}/student-view?view=review-profile`)).json();
    assert.equal(current.applicationId, forwardedId);
    assert.equal(current.criteria, undefined);
    assert.equal((await call(`${base}/${draftId}/review-workspace?view=compact`)).status, 404);
    assert.equal((await call(`${base}/${draftId}/student-view?view=review-profile`)).status, 404);
  });

  it('does not bring back removed achievements from an older embedded snapshot', async (t) => {
    const saved = portalState.studentApplications[submittedId];
    t.after(() => { portalState.studentApplications[submittedId] = saved; });
    portalState.studentApplications[submittedId] = { ...saved, submittedRevision: 3, otherAchievements: [] };
    const result = await call(`${base}/${submittedId}/review-workspace?view=compact`);
    assert.deepEqual((await result.json()).data.studentApplication.otherAchievements, []);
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
