-- Additive only. Existing dossiers are snapshotted lazily as revisions are opened.
CREATE TABLE application_revision_drafts (
  track TEXT NOT NULL CHECK (track IN ('individual', 'collective', 'white-bird')),
  application_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  base_version INTEGER NOT NULL CHECK (base_version > 0),
  application JSONB NOT NULL CHECK (jsonb_typeof(application) = 'object'),
  actor_user_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (track, application_id)
);

CREATE TABLE application_revision_history (
  track TEXT NOT NULL CHECK (track IN ('individual', 'collective', 'white-bird')),
  application_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  application JSONB NOT NULL CHECK (jsonb_typeof(application) = 'object'),
  evidence_ids TEXT[] NOT NULL,
  actor_user_id TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL,
  request_id UUID,
  source_draft_version INTEGER,
  PRIMARY KEY (track, application_id, version),
  UNIQUE (track, application_id, request_id)
);

CREATE INDEX application_revision_history_evidence_ids_idx
  ON application_revision_history USING GIN (evidence_ids);
