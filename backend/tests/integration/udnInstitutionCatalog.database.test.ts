import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../../src/app/createApp';
import { dbManager } from '../../src/shared/database/prismaClient';

test('the migrated database exposes all nine UDN members and SMP faculties', {
  skip: process.env.RUN_UDN_CATALOG_DB_TESTS !== '1',
}, async () => {
  const expectedIds = [
    'inst-due', 'inst-dut', 'inst-ued', 'inst-ufl', 'inst-ute',
    'inst-vku', 'inst-smp', 'inst-vnuk', 'inst-udck',
  ];
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  async function readApi<T>(path: string): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${port}/api/v2/${path}`);
    const result = await response.json() as { success: boolean; data: T };
    assert.equal(response.status, 200, path);
    assert.equal(result.success, true, path);
    return result.data;
  }

  try {
    const group = 'institutions?group=UD_MEMBER_UNIVERSITY';
    const members = await readApi<{ data: Array<{ id: string; officialName: string }> }>(group);
    assert.deepEqual(members.data.map(({ id }) => id), expectedIds);
    assert.equal(members.data[6].officialName, 'Trường Y Dược, Đại học Đà Nẵng');

    const firstPage = await readApi<{
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean };
    }>(`${group}&limit=2`);
    assert.deepEqual(firstPage.data.map(({ id }) => id), expectedIds.slice(0, 2));
    assert.equal(firstPage.pagination.hasMore, true);

    const faculties = await readApi<{ faculties: Array<{ code: string; schoolReviewUnitId: string }> }>(
      'institutions/inst-smp/faculties',
    );
    assert.deepEqual(faculties.faculties.map(({ code }) => code).sort(), [
      'SMP_DD_KTYH', 'SMP_DUOC', 'SMP_RHM', 'SMP_Y',
    ]);
    assert.ok(faculties.faculties.every(({ schoolReviewUnitId }) => schoolReviewUnitId === 'unit-udn'));

    const mapping = await readApi<{ valid: boolean; udnMemberInstitutionIds: string[] }>(
      'school-review-units/mapping/validate',
    );
    assert.equal(mapping.valid, true);
    assert.deepEqual(mapping.udnMemberInstitutionIds, expectedIds);
    for (const id of [...expectedIds, 'inst-ufls']) {
      const result = await readApi<{ resolved: boolean; unit: { id: string } }>(
        `school-review-units/resolve/${id}`,
      );
      assert.equal(result.resolved, true, id);
      assert.equal(result.unit.id, 'unit-udn', id);
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await dbManager.disconnect();
  }
});
