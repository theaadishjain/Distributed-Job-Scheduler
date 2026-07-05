import { describe, it, expect, beforeEach } from "vitest";
import { pool } from "../../api/src/core/db.js";
import { claimNextJob } from "../../api/src/core/jobs.js";
import { requeueStaleWorkers } from "../../worker/src/heartbeat.js";
import { createFixture, createJob, resetDatabase } from "../helpers/db.js";

describe("reaper idempotency", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("calling requeueStaleWorkers twice does not double-touch a stale job, and a subsequent claim lands at attempts=2", async () => {
    const fixture = await createFixture();

    const STALE_WORKER_ID = "worker-reaper-idem-test";
    await pool.query(
      `INSERT INTO workers (id, hostname, status, concurrency)
       VALUES ($1, 'test-host', 'online', 1)
       ON CONFLICT (id) DO UPDATE SET status = 'online'`,
      [STALE_WORKER_ID]
    );
    await pool.query(
      `INSERT INTO worker_heartbeats (worker_id, last_seen_at, in_flight)
       VALUES ($1, now() - interval '2 minutes', 0)
       ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now() - interval '2 minutes'`,
      [STALE_WORKER_ID]
    );

    const jobId = await createJob(fixture);
    await pool.query(
      `UPDATE jobs SET status = 'running', claimed_by = $1, claimed_at = now(), attempts = 1 WHERE id = $2`,
      [STALE_WORKER_ID, jobId]
    );
    await pool.query(
      `INSERT INTO job_executions (job_id, queue_id, worker_id, attempt, status)
       VALUES ($1, $2, $3, 1, 'running')`,
      [jobId, fixture.queueId, STALE_WORKER_ID]
    );

    const requeued1 = await requeueStaleWorkers(1000);
    const requeued2 = await requeueStaleWorkers(1000);

    expect(requeued1).toBe(1);
    expect(requeued2).toBe(0);

    const jobRow = await pool.query("SELECT status, attempts, claimed_by FROM jobs WHERE id = $1", [jobId]);
    expect(jobRow.rows[0].status).toBe("queued");
    expect(jobRow.rows[0].claimed_by).toBeNull();
    expect(jobRow.rows[0].attempts).toBe(1);

    const executions = await pool.query("SELECT status FROM job_executions WHERE job_id = $1", [jobId]);
    expect(executions.rowCount).toBe(1);
    expect(executions.rows[0].status).toBe("failed");

    const HEALTHY_WORKER_ID = "worker-healthy-test";
    await pool.query(
      `INSERT INTO workers (id, hostname, status, concurrency)
       VALUES ($1, 'test-host', 'online', 4)
       ON CONFLICT (id) DO UPDATE SET status = 'online'`,
      [HEALTHY_WORKER_ID]
    );

    const claimed = await claimNextJob(fixture.queueId, HEALTHY_WORKER_ID);
    expect(claimed).not.toBeNull();
    expect(claimed!.id).toBe(jobId);

    const afterClaim = await pool.query("SELECT attempts, claimed_by, status FROM jobs WHERE id = $1", [jobId]);
    expect(afterClaim.rows[0].attempts).toBe(2);
    expect(afterClaim.rows[0].claimed_by).toBe(HEALTHY_WORKER_ID);
    expect(afterClaim.rows[0].status).toBe("claimed");

    const allExecutions = await pool.query(
      "SELECT worker_id, status FROM job_executions WHERE job_id = $1 ORDER BY attempt ASC",
      [jobId]
    );
    expect(allExecutions.rowCount).toBe(2);
    expect(allExecutions.rows[0]).toMatchObject({ worker_id: STALE_WORKER_ID, status: "failed" });
    expect(allExecutions.rows[1]).toMatchObject({ worker_id: HEALTHY_WORKER_ID, status: "claimed" });
  });
});
