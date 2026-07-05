# Design Decisions

## 1. Database: PostgreSQL over alternatives

**Options considered:** PostgreSQL, MySQL, MongoDB, Redis-only.

**Chosen: PostgreSQL.** The core problem is transactional: workers must atomically claim jobs, queue operations must respect concurrency limits, and retries/dead-letter transitions need to be auditable. MongoDB-style documents would make payload storage easy, but the relationships among organizations, projects, queues, jobs, executions, workers, batches, and dead letters are important enough to keep normalized and enforced by FK constraints. MySQL lacks `SKIP LOCKED` before 8.0 and has weaker advisory lock semantics. Redis cannot be the primary store because job state must survive broker restarts — Redis is used only for pub/sub fanout and rate limiting where its ephemeral semantics are acceptable.

**Tradeoff accepted:** PostgreSQL as a single write primary is a potential SPOF at very high scale, but horizontal sharding was explicitly out of scope for this assignment. The schema is designed so sharding by `queue_id` or `project_id` could be added later without fundamental restructuring.

## 2. Atomic Job Claiming: FOR UPDATE SKIP LOCKED vs application-level locking

**Options considered:** Application-level mutex (Redis SETNX), optimistic concurrency (CAS on `version` column), `SELECT FOR UPDATE`, `SELECT FOR UPDATE SKIP LOCKED`.

**Chosen: `SELECT FOR UPDATE SKIP LOCKED`.** Application-level locks fail silently on process crash — if a worker holds a Redis lock and dies, the lock orphans until TTL expiry, and during that window no worker can claim the job. PostgreSQL row-level locks are held inside a transaction: when the connection dies, the transaction rolls back and the lock is instantly released. `SKIP LOCKED` lets multiple worker processes poll the same queue simultaneously — each worker skips rows already locked by another worker rather than queueing behind them, giving true parallel throughput at the database level without any coordination overhead.

**Tradeoff accepted:** `SKIP LOCKED` requires all workers to connect to the same Postgres primary (not a replica). This is correct for a write-primary architecture and acceptable for this assignment's scale.

## 3. Queue-Level Concurrency: Advisory Locks + Row Lock

**Options considered:** Application-level distributed lock (Redis), separate lock table, advisory transaction locks, no lock (accept races).

**Chosen: `SELECT 1 FROM queues FOR UPDATE` (row lock) for the max_concurrency check.** This serializes all claim attempts against the same queue through the database, ensuring the `SELECT COUNT(*) WHERE status IN ('claimed','running')` check and the subsequent job update happen atomically. Without this, two workers racing to check max_concurrency could both see "0 active" and both claim, violating the limit.

**Advisory lock also present:** `pg_advisory_xact_lock(hashtextextended('queue:id', 0))` was added earlier as a secondary guard. In the current code it is redundant with the row lock — both are held in the same transaction and the row lock already provides full serialization. The advisory lock adds overhead but no safety benefit here. It remains because removing it is a no-op for correctness and the risk of removing it is zero, not worth the churn.

**Tradeoff accepted:** Serializing claims through a single queue row means claim throughput for one queue is bounded by Postgres lock latency (~1-2ms). For high-throughput queues, partitioning by sub-queue or using `FOR UPDATE SKIP LOCKED` on the aggregate count would be the next step.

## 4. Retry Backoff Strategy

**Options considered:** Exponential with jitter, exponential without jitter, linear, fixed, configurable.

**Chosen: configurable strategy (fixed / linear / exponential) with a per-policy cap, no jitter.** Deterministic delays make tests reproducible and operator expectations predictable. Jitter would be beneficial at very large scale to prevent thundering-herd retry storms, but at this assignment's scale deterministic delays are strictly easier to reason about. The strategy is stored per `retry_policy` so operators can choose: `fixed` for strict timing requirements, `linear` for gradual backoff, `exponential` for aggressive backoff on flaky downstream services.

**Formula:** `fixed = base_delay_seconds`, `linear = base * attempt`, `exponential = base * 2^(attempt-1)`, all capped by `max_delay_seconds`.

## 5. Webhook Execution Model

**Options considered:** Execute arbitrary user code (Lambda-style), call user-registered HTTP webhooks, message queue delivery (SQS/Kafka).

**Chosen: HTTP webhooks to user-registered URLs.** This keeps the scheduler responsible for orchestration, retries, and observability while leaving sandboxing, runtime isolation, and business logic entirely with the user. The scheduler cannot execute arbitrary code safely without full container isolation — that is a separate product. Webhooks are the natural boundary: the scheduler is the caller, the user service is the callee. Message queues (SQS-style) would require users to poll, which inverts the push model and adds infrastructure complexity.

**Tradeoff accepted:** If the user's webhook endpoint is down or slow, the job ties up a worker slot for the duration of the webhook timeout. The timeout is configurable (`WEBHOOK_TIMEOUT_MS`, default 30s) and workers use `AbortController` to enforce it.

## 6. Worker Recovery and Heartbeat Model

**Chosen:** Each worker writes a `worker_heartbeats` row with `last_seen_at` and `in_flight` count. A reaper service (runs in each worker process, once per `pollIntervalMs`) queries for workers whose `last_seen_at` is older than `HEARTBEAT_STALE_MS` (default 30s), marks those workers `stale`, fails their open executions, and requeues orphaned jobs.

**Idempotency of reaper:** The reaper filters `WHERE claimed_by = $worker_id AND status IN ('claimed', 'running')`. On second invocation for the same stale worker, no jobs match (they were already requeued), so the update is a no-op. This makes the reaper safe to call repeatedly.

**On SIGTERM:** Workers mark themselves `draining`, stop polling, wait up to `SHUTDOWN_GRACE_MS` (default 20s) for in-flight webhooks to complete naturally, then abort any remaining in-flight requests, fail those executions, and deregister. `deregisterWorker` requeues any jobs still `claimed`/`running` by this worker — but aborted jobs are already failed by the time `deregisterWorker` runs, so `WHERE status IN ('claimed', 'running')` is the correct guard against double-transition.

## 7. Cron/Recurring Jobs

The `scheduled_jobs` table stores a `cron_expression`, `webhook_url`, `payload`, and `next_run_at`. The scheduler tick service runs every `pollIntervalMs` and uses `SELECT ... FOR UPDATE SKIP LOCKED` to safely handle multiple scheduler instances without double-firing. After inserting a new job row, it advances `next_run_at` by parsing the cron expression with `cron-parser`. Idempotency keys are scoped to the minute (`key:2026-07-04T15:00`) so scheduler restarts within the same minute cannot duplicate jobs.

## 8. Idempotency

**Chosen:** Workers check `job_executions` for a completed row with the same `idempotency_key` before calling the webhook. If found, the worker records a `skipped_idempotent` execution and marks the job completed without running the webhook. A unique partial index on `job_executions(idempotency_key) WHERE status = 'completed'` enforces uniqueness at the database level.

**Edge case:** The API''s `POST /jobs` idempotency check uses `ON CONFLICT (project_id, idempotency_key)`. The response code is `200` for duplicates vs `201` for new jobs. An `xmax` check to distinguish true inserts from no-op updates is a known limitation documented in the codebase.
