import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setExecutionMode, resetExecutionModeOverride } from '../shared/config/executionMode';
import {
  cacheWhiteBirdApplication, confirmWhiteBirdRequirementReview, createWhiteBirdApplication,
  getAllWhiteBirdApplications, persistWhiteBirdApplication,
} from '../components/white-bird/whiteBirdStore';
import { confirmCityEvidenceJudgment, confirmCityRequirementJudgment } from '../staff/collective/collectiveReviewOperations';
import { cacheCollectiveApplication, getAllCollectiveApplications, persistCollectiveApplication } from '../staff/collective/collectiveStoreCore';

test('live program criterion judgments appear only after the server confirms', async () => {
  const originalFetch = globalThis.fetch;
  setExecutionMode('DEMO');
  const whiteBird = createWhiteBirdApplication({ category: 'UOM_MAM', nomineeType: 'INDIVIDUAL', nomineeName: 'Ứng viên thử giải trình' });
  const collective = getAllCollectiveApplications()[0];
  const wb = { ...whiteBird, status: 'under_review' as const, schoolReview: undefined };
  const col = {
    ...collective,
    id: 'COL-EXPLANATION-CHECK',
    status: 'city_in_review' as const,
    schoolReview: undefined,
    cityRequirementReviews: {
      ...collective.cityRequirementReviews,
      TT01: { requirementId: 'TT01' as const, judgment: 'not_reviewed' as const },
    },
  };
  cacheWhiteBirdApplication(wb);
  cacheCollectiveApplication(col);

  let finishWrite!: () => void;
  const hold = new Promise<void>((resolve) => { finishWrite = resolve; });
  let rejectWrite = true;
  globalThis.fetch = async (_input, init) => {
    await hold;
    if (rejectWrite) return Response.json({ success: false, error: 'Máy chủ yêu cầu tải lại' }, { status: 409 });
    const { application } = JSON.parse(String(init?.body));
    return Response.json({ success: true, data: application });
  };
  try {
    setExecutionMode('BACKEND');
    const saveWb = () => confirmWhiteBirdRequirementReview(wb.id, 'WB02', 'rejected', 'Căn cứ quy chế', 'Cán bộ thử');
    const saveCol = () => confirmCityRequirementJudgment(col.id, 'TT01', 'unsuitable', 'Căn cứ quy chế', { name: 'Cán bộ thử' });
    const saveFile = () => confirmCityEvidenceJudgment(col.id, 'TT01', 'file-a', 'suitable', 'Đã kiểm tra', { name: 'Cán bộ thử' });
    const fileVerdict = () => getAllCollectiveApplications().find((item) => item.id === col.id)?.cityEvidenceReviews?.['file-a']?.status;
    const wbVerdict = () => getAllWhiteBirdApplications().find((item) => item.id === wb.id)?.wb02Judgment;
    const colVerdict = () => getAllCollectiveApplications().find((item) => item.id === col.id)?.cityRequirementReviews?.TT01?.judgment;

    const inflight = Promise.allSettled([saveWb(), saveCol()]);
    assert.notEqual(wbVerdict(), 'rejected');
    assert.equal(colVerdict(), 'not_reviewed');
    finishWrite();
    assert.deepEqual((await inflight).map(({ status }) => status), ['rejected', 'rejected']);
    assert.notEqual(wbVerdict(), 'rejected');
    assert.equal(colVerdict(), 'not_reviewed');
    assert.equal(persistWhiteBirdApplication.mergeLocalDrafts([wb], [wb])[0].wb02Judgment, wb.wb02Judgment);
    assert.equal(persistCollectiveApplication.mergeLocalDrafts([col], [col])[0].cityRequirementReviews.TT01.judgment, 'not_reviewed');

    await assert.rejects(saveFile());
    assert.equal(fileVerdict(), undefined);
    rejectWrite = false;
    await Promise.all([saveWb(), saveCol()]);
    assert.equal(wbVerdict(), 'rejected');
    await saveFile();
    assert.equal(fileVerdict(), 'suitable');
    assert.equal(colVerdict(), 'unsuitable');
  } finally {
    globalThis.fetch = originalFetch;
    resetExecutionModeOverride();
  }
});
