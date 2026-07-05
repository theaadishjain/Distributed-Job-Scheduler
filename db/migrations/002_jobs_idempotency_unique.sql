BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_project_idempotency
  ON jobs(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
