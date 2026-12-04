/**
 * 5TOT Đà Nẵng — School Review Unit Domain Service (Backend V2)
 * Implements authoritative routing, resolution, and authorization boundaries.
 */

import type { ISchoolReviewUnitRepository } from './schoolReviewUnit.repository';
import type { IInstitutionRepository } from '../institutions/institution.repository';
import type {
  SchoolReviewUnitDto,
  SchoolReviewUnitResolutionResult,
  SchoolReviewUnitListFilter,
  CreateSchoolReviewUnitInput,
  UpdateSchoolReviewUnitInput,
  ReviewApplicationScopeContext,
  SchoolReviewTrack,
  SharedUdnReviewerAuditContext,
} from './schoolReviewUnit.types';
import { ApiError } from '../../shared/errors/apiError';
import { normalizeInstitutionId, UDN_MEMBER_INSTITUTION_IDS, UDN_MEMBER_INSTITUTIONS } from '../institutions/udnMemberInstitutions';

/**
 * Authoritative Canonical Routing Mapping:
 * Maps training institution ID -> authoritative School Review Unit ID
 * - UDN member institutions -> shared unit-udn
 * - Standalone institutions -> respective review units
 */
export const AUTHORITATIVE_UDN_MEMBER_INSTITUTION_IDS = UDN_MEMBER_INSTITUTION_IDS;

export const CANONICAL_INSTITUTION_TO_REVIEW_UNIT: Record<string, string> = {
  ...Object.fromEntries(AUTHORITATIVE_UDN_MEMBER_INSTITUTION_IDS.map((id) => [id, 'unit-udn'])),
  'inst-ufls': 'unit-udn',

  // 17 Active Standalone Universities / Colleges / Campuses
  'inst-dtu': 'unit-dtu',
  'inst-dqu': 'unit-dqu',
  'inst-tyd': 'unit-tyd',
  'inst-upes3': 'unit-upes3',
  'inst-dau': 'unit-dau',
  'inst-donga': 'unit-donga',
  'inst-cddn': 'unit-cddn',
  'inst-cd-nghe-dn': 'unit-cddn', // legacy alias for Trường Cao đẳng Đà Nẵng
  'inst-cd-thuongmai': 'unit-cd-thuongmai',
  'inst-cd-dulich': 'unit-cd-dulich',
  'inst-cd-gtvt-tw5': 'unit-cd-gtvt-tw5',
  'inst-cd-phuongdong-dn': 'unit-cd-phuongdong-dn',
  'inst-cd-luongthuc': 'unit-cd-luongthuc',
  'inst-cd-congnghe': 'unit-cd-congnghe',
  'inst-cd-daiviet-dn': 'unit-cd-daiviet-dn',
  'inst-cd-kinhte-thuyloi-mt': 'unit-cd-kinhte-thuyloi-mt',
  'inst-muce-dn': 'unit-muce-dn',
  'inst-apd-dn': 'unit-apd-dn',
};

export class SchoolReviewUnitService {
  constructor(
    private readonly unitRepo: ISchoolReviewUnitRepository,
    private readonly institutionRepo?: IInstitutionRepository
  ) {}

  public async getUnits(filter?: SchoolReviewUnitListFilter): Promise<SchoolReviewUnitDto[]> {
    return this.unitRepo.list(filter);
  }

  public async getUnitById(id: string): Promise<SchoolReviewUnitDto> {
    const unit = await this.unitRepo.findById(id);
    if (!unit) {
      throw ApiError.notFound('Đơn vị xét sơ tuyển');
    }
    return unit;
  }

  public async getUnitByCode(code: string): Promise<SchoolReviewUnitDto> {
    const unit = await this.unitRepo.findByCode(code.toUpperCase());
    if (!unit) {
      throw ApiError.notFound(`Đơn vị xét sơ tuyển với mã ${code}`);
    }
    return unit;
  }

  /**
   * Authoritative scope and unit resolution for an application.
   * Resolves the unique authorized SchoolReviewUnit based on trainingInstitutionId.
   */
  public async resolveUnitForInstitution(
    trainingInstitutionId: string,
    _track: SchoolReviewTrack = 'INDIVIDUAL'
  ): Promise<SchoolReviewUnitResolutionResult> {
    const canonicalId = normalizeInstitutionId(trainingInstitutionId);
    // Validate Institution exists if institutionRepo is available.
    if (this.institutionRepo) {
      const inst = await this.institutionRepo.findById(canonicalId);
      if (!inst) {
        return {
          resolved: false,
          unit: null,
          trainingInstitutionId,
          errorCode: 'INVALID_INSTITUTION',
          errorMessage: `Không tìm thấy cơ sở đào tạo với ID: ${trainingInstitutionId}.`,
        };
      }
    }

    // 3. Resolve via authoritative mapping, falling back to memberInstitutionId lookup
    const mappedUnitId = CANONICAL_INSTITUTION_TO_REVIEW_UNIT[canonicalId];
    let unit: SchoolReviewUnitDto | null = null;

    if (mappedUnitId) {
      unit = await this.unitRepo.findById(mappedUnitId);
    }
    if (!unit && mappedUnitId !== 'unit-udn') {
      unit = await this.unitRepo.findByMemberInstitutionId(canonicalId);
    }

    if (!unit) {
      return {
        resolved: false,
        unit: null,
        trainingInstitutionId,
        errorCode: 'NOT_CONFIGURED',
        errorMessage: `Chưa cấu hình đơn vị xét sơ tuyển cho cơ sở đào tạo ${trainingInstitutionId}.`,
      };
    }

    // 4. Check active status
    if (!unit.isActive) {
      return {
        resolved: false,
        unit,
        trainingInstitutionId,
        errorCode: 'UNIT_SUSPENDED',
        errorMessage: `Đơn vị xét sơ tuyển ${unit.officialName} đang tạm dừng tiếp nhận hồ sơ.`,
      };
    }

    return {
      resolved: true,
      unit,
      trainingInstitutionId,
    };
  }

  /**
   * Enforces School Review Officer authorization boundary:
   * Officer from unit A cannot access or review applications assigned to unit B.
   */
  public enforceSchoolOfficerScope(
    officerSchoolReviewUnitId: string | null | undefined,
    targetSchoolReviewUnitId: string
  ): void {
    if (!officerSchoolReviewUnitId) {
      throw ApiError.forbidden('Tài khoản Cán bộ Trường chưa được phân quyền Đơn vị xét sơ tuyển.');
    }
    if (officerSchoolReviewUnitId !== targetSchoolReviewUnitId) {
      throw ApiError.forbidden(
        'Bạn không có thẩm quyền truy cập hoặc đánh giá hồ sơ thuộc Đơn vị xét sơ tuyển khác.'
      );
    }
  }

  /**
   * Authoritative Check: Can this School Officer review this specific application?
   * - UDN shared reviewer (officerSchoolReviewUnitId = 'unit-udn') CAN review applications
   *   from any configured member institution (DUT, DUE, UED, UFL, etc.) because all
   *   resolve to schoolReviewUnitId = 'unit-udn'.
   * - UDN shared reviewer CANNOT review applications from non-UDN institutions (e.g. DTU, DAUT).
   * - Independent institution reviewer CANNOT review UDN applications.
   */
  public canReviewApplication(
    officerSchoolReviewUnitId: string,
    application: ReviewApplicationScopeContext
  ): boolean {
    return officerSchoolReviewUnitId === application.schoolReviewUnitId;
  }

  /**
   * Strict authorization guard: throws 403 ApiError if officer is not permitted to review application.
   */
  public enforceApplicationReviewAccess(
    officerSchoolReviewUnitId: string | null | undefined,
    application: ReviewApplicationScopeContext
  ): void {
    if (!officerSchoolReviewUnitId) {
      throw ApiError.forbidden('Tài khoản Cán bộ Trường chưa được phân quyền Đơn vị xét sơ tuyển.');
    }
    if (officerSchoolReviewUnitId !== application.schoolReviewUnitId) {
      throw ApiError.forbidden(
        'Bạn không có thẩm quyền truy cập hoặc đánh giá hồ sơ thuộc Đơn vị xét sơ tuyển khác.'
      );
    }
  }

  /**
   * Authoritative School Review Queue Filtering:
   * 1. Server strictly filters applications by officer's authorized unit (`schoolReviewUnitId === officerSchoolReviewUnitId`).
   *    Client-provided parameters CANNOT enlarge permissions.
   * 2. The UDN shared reviewer can optionally filter by original institution (`institutionId === optionalInstitutionFilter`)
   *    within their authorized unit scope (e.g., viewing only DUT or DUE applications).
   * 3. Applications outside the officer's unit are never leaked even if requested by client filter.
   */
  public filterApplicationsForOfficer<T extends ReviewApplicationScopeContext>(
    officerSchoolReviewUnitId: string,
    applications: T[],
    optionalInstitutionFilter?: string
  ): T[] {
    return applications.filter((app) => {
      // Must match officer's authorized school review unit
      if (app.schoolReviewUnitId !== officerSchoolReviewUnitId) {
        return false;
      }
      // Optional member institution sub-filter (e.g. filter by DUT within UDN unit)
      if (optionalInstitutionFilter && app.institutionId !== optionalInstitutionFilter) {
        return false;
      }
      return true;
    });
  }

  /**
   * Guard: verifies active reviewer authority assignment.
   * Revoked reviewer authority denies future review operations.
   */
  public enforceReviewerActiveStatus(roleAssignment: {
    isActive: boolean;
    schoolReviewUnitId?: string | null;
    revokedAt?: Date | null;
  }): void {
    if (!roleAssignment.isActive || roleAssignment.revokedAt) {
      throw ApiError.forbidden('Quyền Cán bộ xét sơ tuyển của tài khoản đã bị thu hồi.');
    }
    if (!roleAssignment.schoolReviewUnitId) {
      throw ApiError.forbidden('Tài khoản chưa được gán Đơn vị xét sơ tuyển hợp lệ.');
    }
  }

  /**
   * Builds structured audit context for School review operations.
   * Documents student's original institution, review unit, and shared account attribution notice.
   */
  public buildAuditReviewContext(
    officer: { userId: string; roleCode: string; schoolReviewUnitId: string },
    application: { id: string; institutionId: string; schoolReviewUnitId: string }
  ): SharedUdnReviewerAuditContext {
    const isUdnShared = officer.schoolReviewUnitId === 'unit-udn';
    return {
      reviewerUserId: officer.userId,
      reviewerRoleCode: officer.roleCode,
      schoolReviewUnitId: officer.schoolReviewUnitId,
      applicationId: application.id,
      studentInstitutionId: application.institutionId,
      sharedAccountAttributionNotice: isUdnShared
        ? 'Tài khoản Cán bộ sơ tuyển dùng chung ĐH Đà Nẵng — Dấu vết kiểm toán quy về tài khoản dùng chung đại diện Ban Thư ký / HSV ĐHĐN.'
        : 'Tài khoản Cán bộ sơ tuyển trường độc lập — Dấu vết kiểm toán quy về đơn vị nhà trường.',
    };
  }

  public async createUnit(data: CreateSchoolReviewUnitInput): Promise<SchoolReviewUnitDto> {
    const existing = await this.unitRepo.findByCode(data.code);
    if (existing) {
      throw ApiError.conflict(
        `Mã đơn vị xét sơ tuyển "${data.code}" đã tồn tại.`,
        'REVIEW_UNIT_CODE_CONFLICT'
      );
    }
    if (data.memberInstitutionIds) {
      for (const instId of data.memberInstitutionIds) {
        if (CANONICAL_INSTITUTION_TO_REVIEW_UNIT[instId] === 'unit-udn') {
          throw ApiError.badRequest(
            `Trường thành viên Đại học Đà Nẵng (${instId}) bắt buộc phải thuộc đơn vị xét sơ tuyển dùng chung "unit-udn" (1 đợt đề xuất chung mỗi mùa xét), không được tách thành đơn vị riêng.`,
            'UDN_SHARED_UNIT_INVARIANT_VIOLATION'
          );
        }
      }
    }
    return this.unitRepo.create(data);
  }

  public async updateUnit(id: string, data: UpdateSchoolReviewUnitInput): Promise<SchoolReviewUnitDto> {
    await this.getUnitById(id);
    if (id === 'unit-udn' && data.memberInstitutionIds) {
      const missing = AUTHORITATIVE_UDN_MEMBER_INSTITUTION_IDS.filter(
        (reqId) => !data.memberInstitutionIds!.includes(reqId)
      );
      if (missing.length > 0) {
        throw ApiError.badRequest(
          `Đơn vị xét sơ tuyển Đại học Đà Nẵng (unit-udn) bắt buộc phải bao gồm đầy đủ ${AUTHORITATIVE_UDN_MEMBER_INSTITUTION_IDS.length} cơ sở đào tạo thành viên (${missing.join(', ')}).`,
          'UDN_SHARED_UNIT_INVARIANT_VIOLATION'
        );
      }
    } else if (id !== 'unit-udn' && data.memberInstitutionIds) {
      for (const instId of data.memberInstitutionIds) {
        if (CANONICAL_INSTITUTION_TO_REVIEW_UNIT[instId] === 'unit-udn') {
          throw ApiError.badRequest(
            `Trường thành viên Đại học Đà Nẵng (${instId}) chỉ được phép gán vào đơn vị xét sơ tuyển dùng chung "unit-udn".`,
            'UDN_SHARED_UNIT_INVARIANT_VIOLATION'
          );
        }
      }
    }
    return this.unitRepo.update(id, data);
  }

  /**
   * Validates that all active training institutions are mapped to an active School Review Unit
   * and that the UDN member institutions remain mapped to `unit-udn`.
   */
  public async validateAllMappings(): Promise<{
    valid: boolean;
    udnSharedUnitId: string;
    udnMemberInstitutionIds: string[];
    unmappedInstitutionIds: string[];
    errors: string[];
  }> {
    const units = await this.unitRepo.list();
    const errors: string[] = [];
    const udnMemberIds = [...AUTHORITATIVE_UDN_MEMBER_INSTITUTION_IDS];
    const unmappedInstitutionIds: string[] = [];
    const udnUnit = units.find((u) => u.id === 'unit-udn');
    if (!udnUnit || !udnUnit.isActive) {
      errors.push('Đơn vị xét sơ tuyển dùng chung Đại học Đà Nẵng (unit-udn) chưa tồn tại hoặc đang bị vô hiệu hóa.');
    }

    if (this.institutionRepo) {
      const allInst = await this.institutionRepo.list({ limit: 100 });
      const listedMemberIds = new Set(allInst.data.filter((inst) => inst.group === 'UD_MEMBER_UNIVERSITY').map(({ id }) => id));
      for (const { id, officialName, code } of UDN_MEMBER_INSTITUTIONS) {
        if (!listedMemberIds.has(id) || (udnUnit && !udnUnit.memberInstitutionIds.includes(id))) {
          unmappedInstitutionIds.push(id);
          errors.push(`Trường "${officialName}" (${code}) chưa có trong danh mục phân tuyến Đại học Đà Nẵng.`);
        }
      }
      for (const inst of allInst.data) {
        if (!inst.isActive || inst.group === 'CITY_YOUTH_UNION_UNIT' || unmappedInstitutionIds.includes(inst.id)) continue;
        const resolution = await this.resolveUnitForInstitution(inst.id, 'INDIVIDUAL');
        if (!resolution.resolved) {
          unmappedInstitutionIds.push(inst.id);
          errors.push(`Trường "${inst.officialName}" (${inst.code}) chưa được phân tuyến Đơn vị xét sơ tuyển hợp lệ.`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      udnSharedUnitId: 'unit-udn',
      udnMemberInstitutionIds: udnMemberIds,
      unmappedInstitutionIds,
      errors,
    };
  }
}
