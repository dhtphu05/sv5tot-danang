import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UDN_MEMBER_INSTITUTIONS as serverMembers } from '../../backend/src/modules/institutions/udnMemberInstitutions';
import { FACULTIES_SEED_2026 } from '../../backend/src/scripts/seedFaculties2026';
import { UDN_MEMBER_INSTITUTIONS as studentMembers } from '../demo/fixtures/institutionRegistry';
import { getFacultiesByInstitution } from '../demo/fixtures/facultyRegistry';

test('the API and student catalog agree on UDN institution IDs, codes, names, and order', () => {
  const catalogRows = (rows: readonly { id: string; code: string; officialName: string }[]) =>
    rows.map(({ id, code, officialName }) => [id, code, officialName]);
  assert.deepEqual(catalogRows(studentMembers), catalogRows(serverMembers));
});

test('student faculty selectors and the database seed agree for Y Dược and Kon Tum', () => {
  for (const institutionId of ['inst-smp', 'inst-udck']) {
    const facultyRows = (rows: readonly { id: string; code: string; name: string; schoolReviewUnitId: string }[]) =>
      rows.map(({ id, code, name, schoolReviewUnitId }) => [id, code, name, schoolReviewUnitId]);
    assert.deepEqual(
      facultyRows(getFacultiesByInstitution(institutionId)),
      facultyRows(FACULTIES_SEED_2026.filter((faculty) => faculty.institutionId === institutionId)),
    );
  }
});
