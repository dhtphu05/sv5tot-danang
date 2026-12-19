import type { AuthenticatedActor } from '../authorization/authorization.types';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { ApiError } from '../../shared/errors/apiError';
import type { SchoolCityTarget } from './targets';

type ExplanationRole = 'SCHOOL_OFFICER' | 'CITY_OFFICER';
export type ExplanationActor = {
  id: string;
  email: string;
  name: string;
  role: ExplanationRole;
  unitId: string | null;
};

function isExplanationRole(role: string): role is ExplanationRole {
  return role === 'SCHOOL_OFFICER' || role === 'CITY_OFFICER';
}

export async function requireExplanationActor(tx: RevisionTx, actor: AuthenticatedActor): Promise<ExplanationActor> {
  const { userId, activeRole } = actor;
  if (!isExplanationRole(activeRole) || (activeRole === 'SCHOOL_OFFICER' && !actor.schoolReviewUnitId)) throw ApiError.forbidden();
  const [identity] = activeRole === 'SCHOOL_OFFICER' ? await tx.$queryRaw<Array<{ name: string; email: string; unitId: string }>>`
    SELECT u."fullName" AS name, u.email, unit.id AS "unitId"
    FROM "UserRoleAssignment" a
    JOIN "User" u ON u.id = a."userId"
    JOIN "SchoolReviewUnit" unit ON unit.id = a."schoolReviewUnitId"
    WHERE a."userId" = ${userId} AND a."roleCode" = 'SCHOOL_OFFICER'
      AND unit.id = ${actor.schoolReviewUnitId} AND unit."isActive"
      AND a."isActive" AND a."revokedAt" IS NULL AND u.status = 'ACTIVE'
    LIMIT 1 FOR SHARE OF a, u, unit
  ` : await tx.$queryRaw<Array<{ name: string; email: string; unitId: null }>>`
    SELECT u."fullName" AS name, u.email, NULL AS "unitId"
    FROM "UserRoleAssignment" a
    JOIN "User" u ON u.id = a."userId"
    WHERE a."userId" = ${userId} AND a."roleCode"::text = ${activeRole}
      AND a."isActive" AND a."revokedAt" IS NULL AND u.status = 'ACTIVE'
    LIMIT 1 FOR SHARE OF a, u
  `;
  if (!identity) throw ApiError.forbidden('Tài khoản không còn quyền xử lý giải trình.');
  return { ...identity, id: userId, role: activeRole };
}

export function canReviewExplanation(actor: ExplanationActor): boolean {
  // The city review queue is shared across officers, including unassigned applications.
  return actor.role === 'CITY_OFFICER';
}

export function assertExplanationAccess(actor: ExplanationActor, target: Pick<SchoolCityTarget, 'unitId'>) {
  if (canReviewExplanation(actor) || (actor.role === 'SCHOOL_OFFICER' && actor.unitId === target.unitId)) return;
  throw ApiError.forbidden('Hồ sơ không thuộc phạm vi xử lý giải trình của tài khoản.');
}
