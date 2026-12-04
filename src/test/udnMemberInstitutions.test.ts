import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWhiteBirdApplication } from '../components/white-bird/whiteBirdStore';
import { getFacultiesByInstitution } from '../demo/fixtures/facultyRegistry';
import {
  DANANG_INSTITUTION_REGISTRY,
  filterInstitutionsByQuery,
  UDN_MEMBER_INSTITUTIONS,
} from '../demo/fixtures/institutionRegistry';
import { resolveInstitutionFromUniversity } from '../demo/fixtures/studentApplication';
import { resolveProgramSchoolUnit } from '../entities/application/programSchoolReview';
import { validateSchoolReviewUnitMapping } from '../staff/adminSelectors';
import { INITIAL_INSTITUTIONS, INITIAL_SCHOOL_REVIEW_UNITS } from '../staff/fixtures/admin/institutions';
import { AUTHORITATIVE_SCHOOL_REVIEW_UNITS, resolveSchoolReviewUnit } from '../staff/schoolReviewTypes';

const expectedMembers = [
  ['inst-due', 'Trường Đại học Kinh tế - Đại học Đà Nẵng'],
  ['inst-dut', 'Trường Đại học Bách khoa - Đại học Đà Nẵng'],
  ['inst-ued', 'Trường Đại học Sư phạm - Đại học Đà Nẵng'],
  ['inst-ufl', 'Trường Đại học Ngoại ngữ - Đại học Đà Nẵng'],
  ['inst-ute', 'Trường Đại học Sư phạm Kỹ thuật - Đại học Đà Nẵng'],
  ['inst-vku', 'Trường Đại học CNTT & TT Việt - Hàn, Đại học Đà Nẵng'],
  ['inst-smp', 'Trường Y Dược, Đại học Đà Nẵng'],
  ['inst-vnuk', 'Viện Nghiên cứu và Đào tạo Việt - Anh, Đại học Đà Nẵng'],
  ['inst-udck', 'Phân hiệu Đại học Đà Nẵng tại Kon Tum'],
];

test('UDN presents the same nine institutions in the requested order in student and staff catalogs', () => {
  const entries = (institutions: { id: string; officialName: string }[]) =>
    institutions.map(({ id, officialName }) => [id, officialName]);
  assert.deepEqual(entries(UDN_MEMBER_INSTITUTIONS), expectedMembers);
  assert.deepEqual(entries(DANANG_INSTITUTION_REGISTRY.slice(0, 9)), expectedMembers);
  assert.deepEqual(entries(INITIAL_INSTITUTIONS.filter((entry) => entry.isUnderUdn)), expectedMembers);

  const expectedIds = expectedMembers.map(([id]) => id);
  assert.deepEqual(AUTHORITATIVE_SCHOOL_REVIEW_UNITS.find((unit) => unit.id === 'unit-udn')?.memberInstitutionIds, expectedIds);
  assert.deepEqual(INITIAL_SCHOOL_REVIEW_UNITS.find((unit) => unit.id === 'unit-udn')?.memberInstitutionIds, expectedIds);
  for (const institutionId of expectedIds) {
    assert.equal(resolveSchoolReviewUnit(institutionId).unit?.id, 'unit-udn');
    assert.equal(resolveProgramSchoolUnit(institutionId).unit?.id, 'unit-udn');
  }
  assert.equal(resolveSchoolReviewUnit('inst-tyd').unit?.id, 'unit-tyd');

  assert.equal(validateSchoolReviewUnitMapping(INITIAL_INSTITUTIONS).udnMemberCount, 9);
  const missingCampus = validateSchoolReviewUnitMapping(
    INITIAL_INSTITUTIONS.filter(({ id }) => id !== 'inst-udck'),
  );
  assert.equal(missingCampus.isValid, false);
  assert.equal(missingCampus.udnMemberCount, 8);
  assert.match(missingCampus.errors.join(' '), /inst-udck/);
});

test('Legacy names stay searchable and resolve to the original school without changing a name snapshot', () => {
  const longVku = 'Trường Đại học Công nghệ Thông tin và Truyền thông Việt - Hàn, Đại học Đà Nẵng';
  assert.equal(filterInstitutionsByQuery(DANANG_INSTITUTION_REGISTRY, longVku)[0]?.id, 'inst-vku');
  const legacySnapshot = 'Trường Đại học Công nghệ Thông tin và Truyền thông Việt – Hàn – ĐHĐN';
  assert.equal(resolveInstitutionFromUniversity(legacySnapshot).institutionId, 'inst-vku');
  assert.equal(resolveInstitutionFromUniversity(legacySnapshot).institutionName, legacySnapshot);
  assert.equal(resolveInstitutionFromUniversity('Khoa Y Dược – ĐHĐN').institutionId, 'inst-smp');
  assert.equal(resolveInstitutionFromUniversity('Trường Đại học Kỹ thuật Y Dược Đà Nẵng').institutionId, 'inst-tyd');
  assert.equal(resolveInstitutionFromUniversity(undefined, 'inst-ufls').institutionId, 'inst-ufl');
  assert.deepEqual(getFacultiesByInstitution('inst-ufls'), getFacultiesByInstitution('inst-ufl'));
  assert.equal(resolveInstitutionFromUniversity().institutionId, 'inst-dut');
});

test('Y Dược and Kon Tum expose their faculties and a Kon Tum 9/1 draft uses the UDN hub', () => {
  assert.deepEqual(getFacultiesByInstitution('inst-smp').map(({ code }) => code), ['SMP_Y', 'SMP_RHM', 'SMP_DUOC', 'SMP_DD_KTYH']);
  assert.deepEqual(getFacultiesByInstitution('inst-udck').map(({ code }) => code), ['UDCK_KT', 'UDCK_SP_KHXH', 'UDCK_KT_NN', 'UDCK_CNTT']);
  const draft = createWhiteBirdApplication({
    category: 'TRUYEN_LUA',
    nomineeType: 'INDIVIDUAL',
    nomineeName: 'Sinh viên kiểm thử',
    institutionId: 'inst-udck',
  });
  assert.equal(draft.institutionId, 'inst-udck');
  assert.equal(draft.institutionName, expectedMembers.at(-1)?.[1]);
  assert.equal(draft.schoolReviewUnitId, 'unit-udn');
});
