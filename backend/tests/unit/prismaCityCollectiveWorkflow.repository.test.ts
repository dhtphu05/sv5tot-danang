import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import type { CollectiveWorkflowStatus } from '../../src/modules/collectiveApplications/collectiveApplication.types';

const judgment = {
  applicationId: 'collective',
  requirementCode: 'TT01' as const,
  judgmentStatus: 'SUITABLE' as const,
  reviewerUserId: 'officer',
  reviewerNameSnapshot: 'Cán bộ Thành phố',
};

interface ConditionalStageUpdate {
  where: { workflowStatus: CollectiveWorkflowStatus; version: number };
  data: {
    workflowStatus: CollectiveWorkflowStatus;
    cityReviewStartedAt?: Date;
    version: { increment: number };
  };
}

function fixture(t: TestContext, status: CollectiveWorkflowStatus) {
  let app = {
    id: judgment.applicationId,
    workflowStatus: status,
    version: 2,
    schoolReview: null,
    openSupplementCount: 0,
    cityReviewStartedAt: new Date('2026-11-01T00:00:00Z'),
  };
  const state = { events: [] as string[], concurrentStage: undefined as CollectiveWorkflowStatus | undefined, complete: true };
  const transactions = {
    collectiveApplication: {
      findUnique: async () => ({ ...app }),
      updateMany: async ({ where, data }: ConditionalStageUpdate) => {
        state.events.push('compare-and-set');
        if (state.concurrentStage) {
          app = { ...app, workflowStatus: state.concurrentStage, version: app.version + 1 };
          return { count: 0 };
        }
        assert.equal(where.workflowStatus, app.workflowStatus);
        assert.equal(where.version, app.version);
        app = { ...app, ...data, version: app.version + data.version.increment };
        return { count: 1 };
      },
    },
    collectiveCityRequirementJudgment: {
      upsert: async () => {
        state.events.push('write judgment');
        return { ...judgment, id: 'judgment', collectiveApplicationId: app.id, revisionNumber: 1, reviewedAt: new Date() };
      },
      findMany: async () => (state.complete ? ['TT01', 'TT02', 'TT03', 'TT04'] : ['TT01'])
        .map((requirementCode) => ({ requirementCode, judgmentStatus: 'SUITABLE' })),
    },
  };
  const repository = new PrismaCityWorkflowRepository();
  const client = {
    ...transactions,
    $transaction: async <T>(callback: (db: typeof transactions) => Promise<T>) => {
      const before = app;
      state.events.push('begin');
      try {
        const result = await callback(transactions);
        state.events.push('commit');
        return result;
      } catch (error) {
        if (!state.concurrentStage) app = before;
        state.events.push('rollback');
        throw error;
      }
    },
  };
  const repositoryWithMockableConnection = repository as unknown as { getPrisma(): Promise<typeof client> };
  t.mock.method(repositoryWithMockableConnection, 'getPrisma', async () => client);
  return { repository, state, getApplication: () => app };
}

test('City collective judgments cannot reopen dossiers sent to Committee or finalized', async (t) => {
  for (const status of ['COMMITTEE_PENDING', 'FINALIZED_RECOGNIZED', 'FINALIZED_NOT_RECOGNIZED', 'PUBLISHED'] as const) {
    const { repository, state, getApplication } = fixture(t, status);
    await assert.rejects(() => repository.saveCityCollectiveJudgment(judgment), { code: 'APPLICATION_ALREADY_COMPLETED' });
    assert.equal(getApplication().workflowStatus, status);
    assert.ok(!state.events.includes('write judgment'));
  }
});

test('City collective judgment writes a versioned stage in the same transaction before writing the judgment', async (t) => {
  for (const status of ['CITY_UNASSIGNED', 'CITY_SUPPLEMENT_RETURNED'] as const) {
    const { repository, state, getApplication } = fixture(t, status);
    await repository.saveCityCollectiveJudgment(judgment);
    assert.deepEqual(state.events, ['begin', 'compare-and-set', 'write judgment', 'commit']);
    assert.equal(getApplication().workflowStatus, 'CITY_IN_REVIEW');
    assert.equal(getApplication().version, 3);
  }
});

test('City collective judgment aborts before writing a criterion when completion won the race', async (t) => {
  const { repository, state, getApplication } = fixture(t, 'CITY_IN_REVIEW');
  state.concurrentStage = 'COMMITTEE_PENDING';
  await assert.rejects(() => repository.saveCityCollectiveJudgment(judgment), { code: 'VERSION_CONFLICT' });
  assert.equal(getApplication().workflowStatus, 'COMMITTEE_PENDING');
  assert.deepEqual(state.events, ['begin', 'compare-and-set', 'rollback']);
});

test('City collective completion checks current criteria and rolls back its stage when evaluation is incomplete', async (t) => {
  const { repository, state, getApplication } = fixture(t, 'CITY_IN_REVIEW');
  state.complete = false;
  await assert.rejects(() => repository.completeCollectiveReview(judgment.applicationId, 'officer'), { code: 'INCOMPLETE_EVALUATION' });
  assert.equal(getApplication().workflowStatus, 'CITY_IN_REVIEW');
  assert.deepEqual(state.events, ['begin', 'compare-and-set', 'rollback']);
});

test('City staff can submit a previously completed collective review to Committee', async (t) => {
  const { repository, getApplication } = fixture(t, 'CITY_REVIEW_COMPLETED');
  await repository.completeCollectiveReview(judgment.applicationId, 'officer');
  assert.equal(getApplication().workflowStatus, 'COMMITTEE_PENDING');
});

test('City collective reopen declines a finalized dossier', async (t) => {
  const { repository, getApplication } = fixture(t, 'FINALIZED_RECOGNIZED');
  await assert.rejects(() => repository.reopenCollectiveReview(judgment.applicationId, 'officer'), { code: 'APPLICATION_ALREADY_COMPLETED' });
  assert.equal(getApplication().workflowStatus, 'FINALIZED_RECOGNIZED');
});
