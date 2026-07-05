# Database Design

## Primary Keys

Every table uses `uuid PRIMARY KEY DEFAULT gen_random_uuid()` except:
- `workers`: `text PRIMARY KEY` (worker ID is already a stable string like `worker-<hostname>-<pid>`, forcing UUID here would add no value and break the existing heartbeat protocol)
- `worker_heartbeats`: `text PRIMARY KEY REFERENCES workers(id)` (1:1 with workers)
- `job_logs`: `bigserial PRIMARY KEY` (append-only audit log; auto-increment is sufficient and avoids UUID overhead for high-volume inserts)
- `job_dependencies`: composite PK `(job_id, depends_on_job_id)` — the relationship itself is the unique fact

**Why UUID for most tables:** UUIDs allow distributed ID generation (no auto-increment sequence coordination across replicas) and prevent enumeration attacks on job/queue/project IDs.

## Foreign Keys and Cascade Behavior

| Table | FK Column | References | ON DELETE |
|---|---|---|---|
| users | organization_id | organizations | CASCADE — users belong to one org; org deletion removes all users |
| projects | organization_id | organizations | CASCADE |
| retry_policies | project_id | projects | CASCADE |
| queues | project_id | projects | CASCADE — queue list is meaningless without its project |
| queues | retry_policy_id | retry_policies | SET NULL — jobs keep their retry config reference even after policy deletion |
| batches | project_id | projects | CASCADE |
| scheduled_jobs | queue_id | queues | CASCADE — scheduled jobs cannot fire without their queue |
| jobs | project_id | projects | CASCADE |
| jobs | queue_id | queues | CASCADE — a job without a queue cannot be claimed |
| jobs | batch_id | batches | SET NULL — jobs stay visible even if batch record is deleted |
| jobs | scheduled_job_id | scheduled_jobs | SET NULL — job history is retained even if the schedule is removed |
| jobs | retry_policy_id | retry_policies | SET NULL — jobs stay inspectable after policy removal |
| job_dependencies | job_id | jobs | CASCADE — if a job is deleted, its dependency edges go too |
| job_dependencies | depends_on_job_id | jobs | CASCADE — if a parent job is deleted, children no longer depend on it |
| job_executions | job_id | jobs | CASCADE — execution log goes with the job |
| job_executions | queue_id | queues | CASCADE |
| job_logs | job_id | jobs | CASCADE |
| job_logs | execution_id | job_executions | SET NULL — log lines stay even if the execution record is deleted |
| dead_letter_queue | job_id | jobs | CASCADE |
| dead_letter_queue | queue_id | queues | CASCADE |
| worker_heartbeats | worker_id | workers | CASCADE |

## Indexes and Rationale

| Index | Purpose |
|---|---|
| `idx_jobs_queue_status_run_at (queue_id, status, run_at)` | The primary claim-path filter. Worker query: `WHERE queue_id=$1 AND status IN ('queued','scheduled') AND run_at <= now()`. All three columns are needed for selectivity. |
| `idx_jobs_claimable (queue_id, priority DESC, run_at, created_at) WHERE status IN ('queued','scheduled')` | Partial index — only indexes claimable rows, dramatically reducing index size at scale. Priority desc + run_at gives correct ordering for the claim sort. |
| `idx_jobs_running_worker (claimed_by, status) WHERE status IN ('claimed','running')` | Reaper query: `WHERE claimed_by=$worker_id AND status IN ('claimed','running')`. Partial on active rows only. |
| `idx_jobs_status (status)` | Global status-count aggregate queries (`GET /metrics`). |
| `idx_jobs_run_at (run_at)` | Scheduler tick: `WHERE next_run_at <= now()`. |
| `idx_scheduled_jobs_due (enabled, next_run_at)` | Scheduler tick index. Both columns needed: `WHERE enabled=true AND next_run_at <= now()`. |
| `idx_jobs_depends_on USING gin(depends_on)` | `depends_on` is a `uuid[]` column. GIN index enables fast `@>` / `&&` queries for dependency resolution. |
| `idx_job_dependencies_parent (depends_on_job_id)` | Look up all children of a parent job — used to check if a job''s dependencies are satisfied. |
| `idx_job_executions_job (job_id, attempt)` | Fetch execution history for a job, ordered by attempt. |
| `idx_job_executions_completed_idempotency (idempotency_key) WHERE status=''completed''` | Unique partial index. Enforces at DB level that no two completed executions share an idempotency key. Used by the idempotency check query. |
| `idx_dlq_queue_failed (queue_id, failed_at DESC)` | Paginating dead-letter entries per queue by recency. |

## Normalization

The schema is in **3NF**. `retry_policy` columns are not denormalized into `jobs` — instead `retry_policy_id` is a FK. This allows policy changes to affect all future claims without a bulk update, while historical execution records remain unaffected. `payload` is stored as `jsonb` (not normalized) because it is user-defined, schema-less data — normalization would require an EAV design with all its query complexity.

## Constraints

- `jobs.status CHECK`: enumerates all valid statuses at the database level; invalid transitions at application layer cannot persist.
- `jobs.CONSTRAINT job_claim_consistency`: enforces that `claimed_by IS NULL` iff `status NOT IN ('claimed','running')`. Prevents orphaned claim references.
- `job_dependencies CHECK (job_id <> depends_on_job_id)`: prevents self-dependency cycles at the one-edge level. Full cycle detection would require a graph traversal trigger and was considered out of scope.
- `dead_letter_queue UNIQUE (job_id)`: one DLQ entry per job; retry removes it and re-queues.

## Performance Considerations

- **Polling under load:** `SKIP LOCKED` means workers never contend with each other on the same row. Under high concurrency, claim latency is bounded by `idx_jobs_claimable` index scan time, not by lock wait time.
- **Max concurrency check:** The `SELECT COUNT(*) ... FOR UPDATE` on the queue row serializes claims per queue. For queues with very high claim rates, this is a bottleneck. Mitigation: shard the queue into sub-queues.
- **`job_logs` bigserial:** High-volume job logs avoid UUID generation overhead. `bigserial` will not overflow for billions of log entries.
- **`jsonb` for payload and metadata:** Postgres `jsonb` is stored in a decomposed binary format — faster reads and supports GIN indexing on nested keys if needed.
