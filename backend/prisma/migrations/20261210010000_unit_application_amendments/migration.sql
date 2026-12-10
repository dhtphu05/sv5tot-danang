-- Expand the revision history without rewriting existing dossiers or history rows.
ALTER TABLE application_revision_history
  ADD COLUMN previous_application JSONB,
  ADD COLUMN unit_amendment JSONB;
