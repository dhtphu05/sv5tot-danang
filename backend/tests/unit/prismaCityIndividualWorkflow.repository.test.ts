import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import type { IndividualReviewStage, SchoolPreliminaryStatus } from '../../src/modules/individualApplications/individualApplication.types';

const judgment = {
  applicationId: 'individual',
  criterionCode: 'ETHICS' as const,
  judgmentStatus: 'SUITABLE' as const,
  reviewerUserId: 'officer',
  reviewerNameSnapshot: 'Cán bộ Thành phố',
};

function fixture(t: TestContext, currentReviewStage: IndividualReviewStage, schoolPreliminaryStatus: SchoolPreliminaryStatus) {
  const application = {
    currentReviewStage,
    schoolPreliminaryStatus,
    cityWorkflowStatus: 'CITY_IN_REVIEW', // An earlier write is not a school transfer.
    openSupplementCount: 0,
    version: 1,
  };
  const mutations: string[] = [];
  const client = {
    individualApplication: {
      findUnique: async () => application,
      update: async () => { mutations.push('update'); },
    },
    cityCriterionReviewJudgment: {
      upsert: async () => {
        mutations.push('judgment');
        return { ...judgment, id: 'judgment', individualApplicationId: judgment.applicationId, revisionNumber: 1, reviewedAt: new Date() };
      },
    },
  };
  const repository = new PrismaCityWorkflowRepository();
  t.mock.method(repository as unknown as { getPrisma(): Promise<typeof client> }, 'getPrisma', async () => client);
  return { mutations, repository };
}

test('individual city review mutations reject eligible school dossiers until official transfer', async (t) => {
  const { repository, mutations } = fixture(t, 'SCHOOL_PRELIMINARY', 'ELIGIBLE_FOR_CITY');
  await assert.rejects(() => repository.saveCityIndividualJudgment(judgment), { code: 'INDIVIDUAL_NOT_FORWARDED_TO_CITY' });
  await assert.rejects(() => repository.getIndividualJudgments(judgment.applicationId), { code: 'INDIVIDUAL_NOT_FORWARDED_TO_CITY' });
  await assert.rejects(() => repository.reopenIndividualReview(judgment.applicationId, 'officer'), { code: 'INDIVIDUAL_NOT_FORWARDED_TO_CITY' });
  await assert.rejects(() => repository.completeIndividualReview(judgment.applicationId, 'officer'), { code: 'INDIVIDUAL_NOT_FORWARDED_TO_CITY' });
  assert.deepEqual(mutations, []);
});

test('a transferred individual dossier still accepts city review judgments', async (t) => {
  const { repository, mutations } = fixture(t, 'CITY_REVIEW', 'FORWARDED_TO_CITY');
  await repository.saveCityIndividualJudgment(judgment);
  assert.deepEqual(mutations, ['judgment', 'update']);
});
