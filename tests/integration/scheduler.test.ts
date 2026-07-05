import { describe, it, expect, beforeEach } from "vitest";
import { pool } from "../../api/src/core/db.js";
import { tickScheduledJobs } from "../../scheduler/src/index.js";
import { createFixture, resetDatabase } from "../helpers/db.js";

describe("scheduler tick", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("creates a job for a due scheduled_job and updates next_run_at", async () => {
    const fixture = await createFixture();

    const insertResult = await pool.query(
      `
      INSERT INTO scheduled_jobs (queue_id, name, cron_expression, webhook_url, payload, enabled, next_run_at)
      VALUES ($1, 'cron-job', '*/5 * * * *', 'http://example.com/cron', '{}', true, now() - interval '1 minute')
      RETURNING id, next_run_at
      `,
      [fixture.queueId]
    );
    const scheduledJobId = insertResult.rows[0].id;
    const oldNextRunAt = insertResult.rows[0].next_run_at;

    const processed = await tickScheduledJobs();
    expect(processed).toBe(1);

    const updated = await pool.query("SELECT next_run_at FROM scheduled_jobs WHERE id = $1", [scheduledJobId]);
    expect(updated.rows[0].next_run_at.getTime()).toBeGreaterThan(oldNextRunAt.getTime());

    const jobs = await pool.query("SELECT * FROM jobs WHERE scheduled_job_id = $1", [scheduledJobId]);
    expect(jobs.rowCount).toBe(1);
    expect(jobs.rows[0].status).toBe("queued");
    expect(jobs.rows[0].name).toBe("cron-job");
  });
});
