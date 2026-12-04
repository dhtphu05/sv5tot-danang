/**
 * 5TOT Đà Nẵng — Institution Domain Service Unit Tests (Backend V2)
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeInstitutionRepository } from '../fakes/fakeInstitutionRepository';
import { InstitutionService } from '../../src/modules/institutions/institution.service';

describe('Backend V2: Institution Domain Service Unit Tests', () => {
  let fakeRepo: FakeInstitutionRepository;
  let service: InstitutionService;

  beforeEach(() => {
    fakeRepo = new FakeInstitutionRepository();
    service = new InstitutionService(fakeRepo);
  });

  it('lists institutions with default pagination and ordering', async () => {
    const result = await service.getInstitutions({});
    assert.ok(result.data.length >= 10);
    assert.equal(typeof result.pagination.totalCount, 'number');
    assert.ok(result.pagination.totalCount! >= 10);
  });

  it('filters institutions by canonical code and ID', async () => {
    const dut = await service.getInstitutionByCode('DUT');
    assert.equal(dut.id, 'inst-dut');
    assert.equal(dut.code, 'DUT');
    assert.equal(dut.group, 'UD_MEMBER_UNIVERSITY');

    const byId = await service.getInstitutionById('inst-due');
    assert.equal(byId.code, 'DUE');
    assert.equal(byId.officialName, 'Trường Đại học Kinh tế - Đại học Đà Nẵng');
  });

  it('performs accent-insensitive search and keyword matching', async () => {
    // "bach khoa" -> DUT
    const searchBk = await service.getInstitutions({ search: 'bach khoa' });
    assert.ok(searchBk.data.some((i) => i.code === 'DUT'));

    // "duy tan" -> DTU
    const searchDtu = await service.getInstitutions({ search: 'duy tan' });
    assert.ok(searchDtu.data.some((i) => i.code === 'DTU'));

    // "kinh te" -> DUE
    const searchDue = await service.getInstitutions({ search: 'kinh te' });
    assert.ok(searchDue.data.some((i) => i.code === 'DUE'));
  });

  it('returns the canonical institution for the legacy Ngoại ngữ ID', async () => {
    const institution = await service.getInstitutionById('inst-ufls');
    assert.equal(institution.id, 'inst-ufl');
  });

  it('applies administrative writes to the physical Ngoại ngữ ID without redirecting', async () => {
    await assert.rejects(service.setInstitutionStatus('inst-ufls', false), { status: 404 });
    await fakeRepo.create({
      code: 'UFLS',
      shortName: 'UFLS',
      officialName: 'Trường Ngoại ngữ cũ',
      group: 'UD_MEMBER_UNIVERSITY',
    });
    const changed = await service.setInstitutionStatus('inst-ufls', false);
    assert.equal(changed.id, 'inst-ufls');
    assert.equal(changed.isActive, false);
    assert.equal((await fakeRepo.findById('inst-ufl'))?.isActive, true);
  });

  it('filters by institution group (UD_MEMBER_UNIVERSITY vs AFFILIATED_UNIVERSITY)', async () => {
    const udMembers = await service.getInstitutions({ group: 'UD_MEMBER_UNIVERSITY' });
    assert.deepEqual(udMembers.data.map(({ code }) => code), ['DUE', 'DUT', 'UED', 'UFL', 'UTE', 'VKU', 'SMP', 'VNUK', 'UDCK']);
    assert.ok(udMembers.data.every((i) => i.group === 'UD_MEMBER_UNIVERSITY'));

    const affiliated = await service.getInstitutions({ group: 'AFFILIATED_UNIVERSITY' });
    assert.ok(affiliated.data.length >= 4);
    assert.ok(affiliated.data.every((i) => i.group === 'AFFILIATED_UNIVERSITY'));
  });

  it('distinguishes active vs inactive institutions', async () => {
    const activeOnly = await service.getInstitutions({ isActive: true });
    assert.ok(activeOnly.data.every((i) => i.isActive === true));

    const inactive = await service.getInstitutions({ isActive: false });
    assert.ok(inactive.data.some((i) => i.code === 'LACVIET'));
  });

  it('throws 409 Conflict when attempting to create duplicate institution code', async () => {
    await assert.rejects(
      async () => {
        await service.createInstitution({
          code: 'DUT',
          officialName: 'Trường Đại học Bách khoa trùng lặp',
          shortName: 'DUT2',
          group: 'UD_MEMBER_UNIVERSITY',
        });
      },
      (err: any) => {
        assert.equal(err.status, 409);
        assert.equal(err.code, 'INSTITUTION_CODE_CONFLICT');
        return true;
      }
    );
  });

  it('resolves faculties for an institution', async () => {
    const faculties = await service.getFaculties('inst-dut');
    assert.ok(faculties.length >= 2);
    assert.ok(faculties.some((f) => f.code === 'CNTT'));
  });
});
