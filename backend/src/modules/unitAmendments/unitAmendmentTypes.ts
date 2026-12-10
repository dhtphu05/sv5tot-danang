import type {
  RevisionActor, RevisionApplication, RevisionTrack, RevisionTx,
} from '../applicationRevisions/revisionTypes';

export interface UnitAmendmentRequest {
  id: string;
  criteria: string[];
  note?: string;
}

export interface UnitAmendmentTarget {
  id: string;
  seasonId: string;
  unitId: string;
  unitName: string;
  eligible: boolean;
  reviewVersion: string;
  application: RevisionApplication;
  openRequests: UnitAmendmentRequest[];
  reviewSnapshot?: unknown;
  submittedAt?: Date | string;
  ownerUserId?: string;
  relationalApplicationId?: string;
  source?: unknown;
}

export interface UnitAmendmentPublication {
  version: number;
  updatedAt: string;
  actor: RevisionActor;
  affectedCriteria: string[];
  closedRequestIds: string[];
  reason: string;
}

export interface UnitAmendmentAdapter {
  load(tx: RevisionTx, track: RevisionTrack, id: string, actor: RevisionActor): Promise<UnitAmendmentTarget | null>;
  prepare(target: UnitAmendmentTarget, incoming: RevisionApplication): {
    application: RevisionApplication;
    changedCriteria: string[];
  };
  publish(
    tx: RevisionTx,
    target: UnitAmendmentTarget,
    application: RevisionApplication,
    info: UnitAmendmentPublication
  ): Promise<RevisionApplication>;
  afterPublish?(target: UnitAmendmentTarget, application: RevisionApplication): void;
  evidenceIds(application: RevisionApplication): string[];
}
