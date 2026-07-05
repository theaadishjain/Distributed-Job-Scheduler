import type pg from "pg";
import { publishEvent } from "./events.js";
import { query, transaction, withQueueAdvisoryLock } from "./db.js";
import { computeRetryDelaySeconds, type RetryPolicy } from "./retry.js";

export type JobRow = {
  id: string;
  project_id: string;
  queue_id: string;
  batch_id: string | null;
  retry_policy_id: string | null;
  depends_on: string[];
  idempotency_key: string | null;
  name: string;
  webhook_url: string;
  payload: unknown;
  status: string;
  attempts: number;
  max_attempts: number;
  claimed_by: string | null;
  claimed_at: Date | null;
  run_at: Date;
};

export type ClaimedJob = JobRow & { execution_id: string };

export async function claimNextJob(queueId: string, workerId: string): Promise<ClaimedJob | null> {
  return transaction(async (client) => {
    await client.query("SELECT 1 FROM queues WHERE id = $1 FOR UPDATE", [queueId]);
    await withQueueAdvisoryLock(client, queueId);

    const claimed = await client.query<JobRow>(
      `
      WITH candidate AS (
        SELECT j.id
        FROM jobs j
        JOIN queues q ON q.id = j.queue_id
        WHERE j.queue_id = $1
          AND q.paused = false
          AND j.status IN ('queued', 'scheduled')
          AND j.run_at <= now()
          AND NOT EXISTS (
            SELECT 1
            FROM job_dependencies d
            JOIN jobs parent ON parent.id = d.depends_on_job_id
            WHERE d.job_id = j.id AND parent.status <> 'completed'
          )
          AND (
            q.max_concurrency IS NULL OR
            (
              SELECT count(*)
              FROM jobs active
              WHERE active.queue_id = j.queue_id
                AND active.status IN ('claimed', 'running')
            ) < q.max_concurrency
          )
        ORDER BY j.priority DESC, j.run_at ASC, j.created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE jobs j
      SET status = 'claimed',
          claimed_by = $2,
          claimed_at = now(),
          attempts = attempts + 1,
          updated_at = now()
      FROM candidate
      WHERE j.id = candidate.id
      RETURNING j.*
      `,
      [queueId, workerId]
    );

    if (claimed.rowCount === 0) {
      return null;
    }

    const job = claimed.rows[0];
    const execution = await client.query<{ id: string }>(
      `
      INSERT INTO job_executions (job_id, queue_id, worker_id, idempotency_key, attempt, status)
      VALUES ($1, $2, $3, $4, $5, 'claimed')
      RETURNING id
      `,
      [job.id, job.queue_id, workerId, job.idempotency_key, job.attempts]
    );

    await logJob(client, job.id, execution.rows[0].id, "info", "Job claimed", { workerId });
    await publishEvent({
      type: "job.updated",
      projectId: job.project_id,
      queueId: job.queue_id,
      jobId: job.id,
      payload: { status: "claimed", workerId }
    });

    return { ...job, execution_id: execution.rows[0].id };
  });
}

export async function markJobRunning(jobId: string, executionId: string): Promise<void> {
  const result = await query<JobRow>(
    `
    UPDATE jobs
    SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = $1 AND status = 'claimed'
    RETURNING *
    `,
    [jobId]
  );

  await query("UPDATE job_executions SET status = 'running' WHERE id = $1", [executionId]);
  if ((result.rowCount ?? 0) > 0) {
    await publishEvent({
      type: "job.updated",
      projectId: result.rows[0].project_id,
      queueId: result.rows[0].queue_id,
      jobId,
      payload: { status: "running" }
    });
  }
}

export async function hasCompletedIdempotencyKey(idempotencyKey: string | null): Promise<boolean> {
  if (!idempotencyKey) {
    return false;
  }

  const result = await query(
    "SELECT 1 FROM job_executions WHERE idempotency_key = $1 AND status = 'completed' LIMIT 1",
    [idempotencyKey]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function completeJob(jobId: string, executionId: string, responseCode?: number, responseBody?: string): Promise<void> {
  await transaction(async (client) => {
    const result = await client.query<JobRow>(
      `
      UPDATE jobs
      SET status = 'completed',
          completed_at = now(),
          claimed_by = NULL,
          claimed_at = NULL,
          updated_at = now()
      WHERE id = $1
      RETURNING *
      `,
      [jobId]
    );

    await client.query(
      `
      UPDATE job_executions
      SET status = 'completed', finished_at = now(), response_code = $2, response_body = $3
      WHERE id = $1
      `,
      [executionId, responseCode ?? null, responseBody?.slice(0, 4000) ?? null]
    );

    if (result.rowCount) {
      await logJob(client, jobId, executionId, "info", "Job completed", { responseCode });
      await publishEvent({
        type: "job.updated",
        projectId: result.rows[0].project_id,
        queueId: result.rows[0].queue_id,
        jobId,
        payload: { status: "completed" }
      });
    }
  });
}

export async function skipJobAsIdempotent(jobId: string, executionId: string): Promise<void> {
  await transaction(async (client) => {
    const result = await client.query<JobRow>(
      `
      UPDATE jobs
      SET status = 'completed',
          completed_at = now(),
          claimed_by = NULL,
          claimed_at = NULL,
          updated_at = now()
      WHERE id = $1
      RETURNING *
      `,
      [jobId]
    );

    await client.query(
      "UPDATE job_executions SET status = 'skipped_idempotent', finished_at = now() WHERE id = $1",
      [executionId]
    );

    await logJob(client, jobId, executionId, "info", "Job skipped because idempotency key was already completed");

    if (result.rowCount) {
      await publishEvent({
        type: "job.updated",
        projectId: result.rows[0].project_id,
        queueId: result.rows[0].queue_id,
        jobId,
        payload: { status: "completed", idempotent: true }
      });
    }
  });
}

export async function failJob(jobId: string, executionId: string, error: string, responseCode?: number, responseBody?: string): Promise<void> {
  await transaction(async (client) => {
    const jobResult = await client.query<JobRow>(
      `
      SELECT j.*, rp.strategy, rp.base_delay_seconds, rp.max_delay_seconds
      FROM jobs j
      LEFT JOIN retry_policies rp ON rp.id = j.retry_policy_id
      WHERE j.id = $1
      FOR UPDATE OF j
      `,
      [jobId]
    );

    if (jobResult.rowCount === 0) {
      return;
    }

    const job = jobResult.rows[0] as JobRow & Partial<RetryPolicy>;
    const shouldRetry = job.attempts < job.max_attempts;

    await client.query(
      `
      UPDATE job_executions
      SET status = 'failed', finished_at = now(), response_code = $2, response_body = $3, error = $4
      WHERE id = $1
      `,
      [executionId, responseCode ?? null, responseBody?.slice(0, 4000) ?? null, error.slice(0, 4000)]
    );

    if (shouldRetry) {
      const policy: RetryPolicy = {
        strategy: (job.strategy ?? "exponential") as RetryPolicy["strategy"],
        base_delay_seconds: Number(job.base_delay_seconds ?? 5),
        max_delay_seconds: Number(job.max_delay_seconds ?? 300)
      };
      const delaySeconds = computeRetryDelaySeconds(policy, job.attempts);

      await client.query(
        `
        UPDATE jobs
        SET status = 'scheduled',
            run_at = now() + ($2 || ' seconds')::interval,
            claimed_by = NULL,
            claimed_at = NULL,
            failed_at = now(),
            last_error = $3,
            updated_at = now()
        WHERE id = $1
        `,
        [jobId, delaySeconds, error.slice(0, 4000)]
      );
      await logJob(client, jobId, executionId, "warn", "Job failed and was scheduled for retry", { delaySeconds, error });
      await publishEvent({
        type: "job.updated",
        projectId: job.project_id,
        queueId: job.queue_id,
        jobId,
        payload: { status: "scheduled", delaySeconds }
      });
      return;
    }

    await client.query(
      `
      UPDATE jobs
      SET status = 'dead_lettered',
          claimed_by = NULL,
          claimed_at = NULL,
          failed_at = now(),
          last_error = $2,
          updated_at = now()
      WHERE id = $1
      `,
      [jobId, error.slice(0, 4000)]
    );
    await client.query(
      `
      INSERT INTO dead_letter_queue (job_id, queue_id, reason, payload, attempts)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (job_id) DO UPDATE SET reason = EXCLUDED.reason, attempts = EXCLUDED.attempts, failed_at = now()
      `,
      [job.id, job.queue_id, error.slice(0, 4000), job.payload, job.attempts]
    );
    await logJob(client, jobId, executionId, "error", "Job moved to dead letter queue", { error });
    await publishEvent({
      type: "job.updated",
      projectId: job.project_id,
      queueId: job.queue_id,
      jobId,
      payload: { status: "dead_lettered" }
    });
  });
}

export async function retryDeadLetterJob(jobId: string): Promise<JobRow> {
  return transaction(async (client) => {
    const result = await client.query<JobRow>(
      `
      UPDATE jobs
      SET status = 'queued',
          run_at = now(),
          claimed_by = NULL,
          claimed_at = NULL,
          last_error = NULL,
          updated_at = now()
      WHERE id = $1 AND status = 'dead_lettered'
      RETURNING *
      `,
      [jobId]
    );

    if (result.rowCount === 0) {
      throw new Error("Job is not in the dead letter queue");
    }

    await client.query("DELETE FROM dead_letter_queue WHERE job_id = $1", [jobId]);
    await logJob(client, jobId, null, "info", "Dead-lettered job manually retried");
    return result.rows[0];
  });
}

export async function logJob(
  client: pg.PoolClient,
  jobId: string,
  executionId: string | null,
  level: "debug" | "info" | "warn" | "error",
  message: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await client.query(
    "INSERT INTO job_logs (job_id, execution_id, level, message, metadata) VALUES ($1, $2, $3, $4, $5)",
    [jobId, executionId, level, message, metadata]
  );
}
