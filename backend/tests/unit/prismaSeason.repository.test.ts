import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaAwardSeasonRepository } from '../../src/modules/seasons/prismaSeason.repository';
import type { AwardSeasonDto } from '../../src/modules/seasons/season.types';

it('retrieves persisted T02 dates after constructing a fresh Prisma season repository', async (t) => {
  const createdAt = new Date('2026-09-01T00:00:00Z');
  let persisted: AwardSeasonDto = {
    id: 'season-2025-2026',
    code: '2025-2026',
    name: 'Mùa xét chọn',
    isActive: true,
    individualSubmissionStart: createdAt,
    individualSubmissionEnd: new Date('2026-09-15T00:00:00Z'),
    collectiveSubmissionStart: createdAt,
    collectiveSubmissionEnd: new Date('2026-10-01T00:00:00Z'),
    schoolForwardingDeadline: new Date('2026-11-01T00:00:00Z'),
    schoolReviewStartAt: null,
    schoolReviewEndAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  const sharedClient = {
    awardSeason: {
      findUnique: async () => persisted,
      update: async ({ data }: { data: Partial<AwardSeasonDto> }) => {
        persisted = { ...persisted, ...data };
        return persisted;
      },
    },
  };
  function makeRepository() {
    const repository = new PrismaAwardSeasonRepository();
    t.mock.method(repository as unknown as { getPrisma: () => Promise<typeof sharedClient> }, 'getPrisma', async () => sharedClient);
    return repository;
  }

  const repository = makeRepository();
  const original = await repository.findById(persisted.id);
  assert.equal(original?.schoolReviewStartAt, original?.individualSubmissionStart);
  assert.equal(original?.schoolReviewEndAt, original?.schoolForwardingDeadline);

  const schoolReviewStartAt = new Date('2026-09-10T00:00:00Z');
  const schoolReviewEndAt = new Date('2026-10-15T00:00:00Z');
  await repository.update(persisted.id, { schoolReviewStartAt, schoolReviewEndAt });

  const restarted = makeRepository();
  const readAfterRestart = await restarted.findById(persisted.id);
  assert.deepEqual(readAfterRestart?.schoolReviewStartAt, schoolReviewStartAt);
  assert.deepEqual(readAfterRestart?.schoolReviewEndAt, schoolReviewEndAt);
});
