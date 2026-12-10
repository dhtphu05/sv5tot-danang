import type { PrismaTransactionScope } from '@prisma/client';
import type { resolveSessionActor } from '../domainPortal/domainPortal.state';

export const revisionTracks = ['individual', 'collective', 'white-bird'] as const;
export type RevisionTrack = typeof revisionTracks[number];
export type RevisionActor = ReturnType<typeof resolveSessionActor>;
export type RevisionTx = PrismaTransactionScope;
export type RevisionApplication = Record<string, any>;

export interface RevisionTarget {
  id: string;
  seasonId: string;
  unitId: string;
  submittedAt?: Date | string;
  eligible: boolean;
  application: RevisionApplication;
  source?: unknown;
}

export interface RevisionAdapter {
  load(tx: RevisionTx, track: RevisionTrack, id: string, actor: RevisionActor): Promise<RevisionTarget | null>;
  build(target: RevisionTarget, incoming: RevisionApplication, final: boolean): RevisionApplication;
  publish(
    tx: RevisionTx, target: RevisionTarget, application: RevisionApplication, info: { version: number; updatedAt: string }
  ): Promise<RevisionApplication>;
  afterPublish?(target: RevisionTarget, application: RevisionApplication): void;
  evidenceIds(application: RevisionApplication): string[];
}

export interface RevisionDraft {
  application: RevisionApplication;
  version: number;
}

export function submittedRevisionOf(application: RevisionApplication): number {
  return Number.isSafeInteger(application.submittedRevision) && application.submittedRevision > 0
    ? application.submittedRevision
    : 1;
}
