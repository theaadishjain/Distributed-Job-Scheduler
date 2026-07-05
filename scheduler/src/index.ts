import cronParser from "cron-parser";
import { config } from "../../api/src/core/config.js";
import { publishEvent } from "../../api/src/core/events.js";
import { pool, transaction } from "../../api/src/core/db.js";

export async function tickScheduledJobs(limit = 50): Promise<number> {
  return transaction(async (client) => {
    const due = await client.query<{
      id: string;
      queue_id: string;
      name: string;
      cron_expression: string;
      webhook_url: string;
      payload: unknown;
      idempotency_key: string | null;
    }>(
      `
      SELECT *
      FROM scheduled_jobs
      WHERE enabled = true AND next_run_at <= now()
      ORDER BY next_run_at ASC
      LIMIT $1
      FOR UPDATE SKIP LOCKED
      `,
      [limit]
    );

    for (const scheduled of due.rows) {
      const queue = await client.query<{ project_id: string; retry_policy_id: string | null }>(
        "SELECT project_id, retry_policy_id FROM queues WHERE id = $1",
        [scheduled.queue_id]
      );
      if (!queue.rowCount) {
        continue;
      }

      const idempotencyKey = scheduled.idempotency_key
        ? `${scheduled.idempotency_key}:${new Date().toISOString().slice(0, 16)}`
        : null;

      const job = await client.query<{ id: string }>(
        `
        INSERT INTO jobs (project_id, queue_id, scheduled_job_id, retry_policy_id, name, webhook_url, payload, status, run_at, idempotency_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'queued', now(), $8)
        RETURNING id
        `,
        [
          queue.rows[0].project_id,
          scheduled.queue_id,
          scheduled.id,
          queue.rows[0].retry_policy_id,
          scheduled.name,
          scheduled.webhook_url,
          scheduled.payload,
          idempotencyKey
        ]
      );

      const interval = cronParser.parseExpression(scheduled.cron_expression, { currentDate: new Date() });
      await client.query(
        "UPDATE scheduled_jobs SET last_run_at = now(), next_run_at = $2, updated_at = now() WHERE id = $1",
        [scheduled.id, interval.next().toDate()]
      );
      await publishEvent({
        type: "job.updated",
        projectId: queue.rows[0].project_id,
        queueId: scheduled.queue_id,
        jobId: job.rows[0].id,
        payload: { status: "queued", source: "scheduled_job" }
      });
    }

    return due.rowCount ?? 0;
  });
}

if (process.argv[1]?.endsWith("scheduler/src/index.ts")) {
  process.on("unhandledRejection", (reason) => {
    console.error("[scheduler] Unhandled promise rejection:", reason);
  });
  process.on("uncaughtException", (err) => {
    console.error("[scheduler] Uncaught exception:", err);
    process.exit(1);
  });

  setInterval(() => {
    tickScheduledJobs().catch((error) => console.error("[scheduler] tick failed:", error));
  }, config.pollIntervalMs);

  process.on("SIGTERM", async () => {
    await pool.end();
    process.exit(0);
  });
}
