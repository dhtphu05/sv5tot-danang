import { Prisma } from '@prisma/client';
import { dbManager } from '../../shared/database/prismaClient';
import { portalState } from '../domainPortal/domainPortal.state';
import { isNeonDbSyncEnabled } from '../domainPortal/domainPortal.dbSync';
import { isIndividualPortalDossierAtCity } from '../domainPortal/domainPortal.individual.sync';
import { findPortalProgramApplication, isProgramCityEligible } from '../domainPortal/programSchoolReview.store';
import { isIndividualDossierAtCity } from '../individualApplications/individualApplication.policy';
import { isCollectiveAtCity } from '../schoolReviews/programSchoolReview.policy';

type JsonRecord = Record<string, unknown>;
type DossierAccess = { id: string; atCity: boolean };
type EvidenceOwner = { id: string; applicationId?: string | null };

function record(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function addId(set: Set<string>, id: unknown): void {
  if (typeof id === 'string' && id) set.add(id);
}

export function getCopilotDossierReferences(path: string, body: unknown) {
  const payload = record(body);
  const applicationIds = new Set<string>();
  const evidenceIds = new Set<string>();
  addId(applicationIds, payload.applicationId);
  if (path === '/dossier-summary') addId(applicationIds, record(payload.applicationData).applicationId);
  if (path === '/ask') addId(applicationIds, record(payload.context).applicationId);

  const files = path === '/ocr-evidence'
    ? [{ id: payload.evidenceId, url: payload.fileUrl }]
    : path === '/evaluate-application'
    ? list(payload.criteria).flatMap((criterion) =>
        list(record(criterion).declarations).flatMap((declaration) => list(record(declaration).evidenceList)))
    : list(payload.evidenceList);

  for (const file of files) {
    const { id, url } = record(file);
    addId(evidenceIds, id);
    if (typeof url !== 'string' || url.startsWith('data:')) continue;
    try {
      const pathname = new URL(url, 'https://copilot.invalid').pathname;
      const localEvidence = pathname.match(/^\/api\/v2\/(?:portal\/)?evidence\/([^/]+)(?:\/view-url)?$/);
      const storedFile = pathname.match(/\/evidence\/(?:individual|collective|white_bird)\/([^/]+)\//);
      if (localEvidence) addId(evidenceIds, decodeURIComponent(localEvidence[1]));
      if (storedFile) addId(applicationIds, decodeURIComponent(storedFile[1]));
    } catch {
      // The OCR route retains its existing handling for unrecognised URLs.
    }
  }
  return { applicationIds: [...applicationIds], evidenceIds: [...evidenceIds] };
}

async function resolveEvidenceOwners(ids: string[]): Promise<Map<string, EvidenceOwner>> {
  const owners = new Map<string, EvidenceOwner>();
  if (!ids.length) return owners;
  const requested = new Set(ids);
  for (const evidence of portalState.evidenceIndex.values()) {
    if (requested.has(evidence.id)) owners.set(evidence.id, evidence);
    if (evidence.remoteEvidenceId && requested.has(evidence.remoteEvidenceId)) {
      owners.set(evidence.remoteEvidenceId, evidence);
    }
  }
  if (isNeonDbSyncEnabled()) {
    const db = await dbManager.getClient();
    const relational = await db.evidenceObject.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, individualAppId: true, collectiveAppId: true },
    }) as Array<{ id: string; individualAppId: string | null; collectiveAppId: string | null }>;
    for (const evidence of relational) {
      owners.set(evidence.id, { id: evidence.id, applicationId: evidence.individualAppId || evidence.collectiveAppId || owners.get(evidence.id)?.applicationId });
    }
    const unresolved = ids.filter((id) => !owners.has(id));
    if (unresolved.length > 0) {
      const stored = await db.$queryRaw(Prisma.sql`
        SELECT record_key AS id, payload->>'applicationId' AS "applicationId"
        FROM portal_persistent_records
        WHERE collection = 'evidence_record' AND record_key IN (${Prisma.join(unresolved)})
      `) as EvidenceOwner[];
      for (const evidence of stored) owners.set(evidence.id, evidence);
    }
  }
  return owners;
}

export async function resolveCopilotDossierAccess(applicationIds: string[], evidenceIds: string[]) {
  const owners = await resolveEvidenceOwners(evidenceIds);
  const ids = [...new Set([...applicationIds, ...[...owners.values()].flatMap(({ applicationId }) => applicationId ? [applicationId] : [])])];
  const applications = new Map<string, DossierAccess>();
  for (const id of ids) {
    const staffRecord = portalState.individualStaffRecords.find((item) => item.applicationId === id);
    if (staffRecord || Object.hasOwn(portalState.studentApplications, id)) {
      applications.set(id, { id, atCity: isIndividualPortalDossierAtCity(staffRecord) });
    }
  }
  if (ids.length && isNeonDbSyncEnabled()) {
    const db = await dbManager.getClient();
    const where = { OR: [{ id: { in: ids } }, { applicationCode: { in: ids } }] };
    const [individuals, collectives] = await Promise.all([
      db.individualApplication.findMany({
        where, select: {
          id: true, applicationCode: true, currentReviewStage: true,
          schoolPreliminaryStatus: true, schoolForwardedAt: true, submittedToSchoolAt: true,
        },
      }),
      db.collectiveApplication.findMany({ where, select: { id: true, applicationCode: true, workflowStatus: true, schoolReview: true } }),
    ]);
    for (const app of individuals) {
      const access = { id: app.id, atCity: isIndividualDossierAtCity(app) };
      applications.set(app.id, access);
      applications.set(app.applicationCode, access);
    }
    for (const app of collectives) {
      const access = { id: app.id, atCity: isCollectiveAtCity(app) };
      applications.set(app.id, access);
      applications.set(app.applicationCode, access);
    }
  }
  await Promise.all(ids.filter((id) => !applications.has(id)).map(async (id) => {
    for (const track of ['collective', 'white-bird'] as const) {
      const app = await findPortalProgramApplication(track, id);
      if (app) {
        applications.set(id, { id, atCity: isProgramCityEligible(track, app) });
        return;
      }
    }
  }));
  const evidence = new Map([...owners].map(([id, owner]) => [
    id, applications.get(owner.applicationId ?? '') ?? { id: '', atCity: false },
  ]));
  return { applications, evidence };
}
