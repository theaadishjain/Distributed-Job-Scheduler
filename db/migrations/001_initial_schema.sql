BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, email)
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  api_key_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE retry_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  strategy text NOT NULL CHECK (strategy IN ('fixed', 'linear', 'exponential')),
  max_attempts integer NOT NULL CHECK (max_attempts >= 1),
  base_delay_seconds integer NOT NULL CHECK (base_delay_seconds >= 0),
  max_delay_seconds integer NOT NULL CHECK (max_delay_seconds >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE queues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  retry_policy_id uuid REFERENCES retry_policies(id) ON DELETE SET NULL,
  name text NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  max_concurrency integer NOT NULL DEFAULT 5 CHECK (max_concurrency >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  total_jobs integer NOT NULL DEFAULT 0 CHECK (total_jobs >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id uuid NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  name text NOT NULL,
  cron_expression text NOT NULL,
  webhook_url text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  batch_id uuid REFERENCES batches(id) ON DELETE SET NULL,
  scheduled_job_id uuid REFERENCES scheduled_jobs(id) ON DELETE SET NULL,
  retry_policy_id uuid REFERENCES retry_policies(id) ON DELETE SET NULL,
  depends_on uuid[] NOT NULL DEFAULT '{}'::uuid[],
  idempotency_key text,
  name text NOT NULL,
  webhook_url text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'scheduled', 'claimed', 'running', 'completed', 'failed', 'dead_lettered', 'cancelled')),
  priority integer NOT NULL DEFAULT 0,
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  claimed_by text,
  claimed_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  failed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_claim_consistency CHECK (
    (status NOT IN ('claimed', 'running') AND claimed_by IS NULL)
    OR (status IN ('claimed', 'running') AND claimed_by IS NOT NULL)
  )
);

CREATE TABLE job_dependencies (
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  depends_on_job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, depends_on_job_id),
  CHECK (job_id <> depends_on_job_id)
);

CREATE TABLE job_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  worker_id text NOT NULL,
  idempotency_key text,
  attempt integer NOT NULL CHECK (attempt >= 1),
  status text NOT NULL CHECK (status IN ('claimed', 'running', 'completed', 'failed', 'skipped_idempotent')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  response_code integer,
  response_body text,
  error text
);

CREATE TABLE workers (
  id text PRIMARY KEY,
  hostname text NOT NULL,
  status text NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'draining', 'offline', 'stale')),
  concurrency integer NOT NULL CHECK (concurrency >= 1),
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE worker_heartbeats (
  worker_id text PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  in_flight integer NOT NULL DEFAULT 0 CHECK (in_flight >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE job_logs (
  id bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  execution_id uuid REFERENCES job_executions(id) ON DELETE SET NULL,
  level text NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dead_letter_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  queue_id uuid NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  reason text NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id)
);

CREATE INDEX idx_projects_org ON projects(organization_id);
CREATE INDEX idx_retry_policies_project ON retry_policies(project_id);
CREATE INDEX idx_queues_project ON queues(project_id);
CREATE INDEX idx_batches_project ON batches(project_id);
CREATE INDEX idx_scheduled_jobs_due ON scheduled_jobs(enabled, next_run_at);
CREATE INDEX idx_scheduled_jobs_queue ON scheduled_jobs(queue_id);
CREATE INDEX idx_jobs_queue ON jobs(queue_id);
CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_jobs_run_at ON jobs(run_at);
CREATE INDEX idx_jobs_queue_status_run_at ON jobs(queue_id, status, run_at);
CREATE INDEX idx_jobs_claimable ON jobs(queue_id, priority DESC, run_at, created_at) WHERE status IN ('queued', 'scheduled');
CREATE INDEX idx_jobs_running_worker ON jobs(claimed_by, status) WHERE status IN ('claimed', 'running');
CREATE INDEX idx_jobs_batch ON jobs(batch_id);
CREATE INDEX idx_jobs_depends_on ON jobs USING gin(depends_on);
CREATE INDEX idx_job_dependencies_parent ON job_dependencies(depends_on_job_id);
CREATE INDEX idx_job_executions_job ON job_executions(job_id, attempt);
CREATE INDEX idx_job_executions_queue_status ON job_executions(queue_id, status);
CREATE UNIQUE INDEX idx_job_executions_completed_idempotency ON job_executions(idempotency_key) WHERE status = 'completed' AND idempotency_key IS NOT NULL;
CREATE INDEX idx_job_logs_job_created ON job_logs(job_id, created_at DESC);
CREATE INDEX idx_dlq_queue_failed ON dead_letter_queue(queue_id, failed_at DESC);

COMMIT;
