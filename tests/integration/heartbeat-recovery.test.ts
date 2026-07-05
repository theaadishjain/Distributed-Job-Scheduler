import { beforeEach, describe, expect, it } from "vitest";
import { pool, transaction } from "../../api/src/core/db.js";
import { createFixture, createJob, resetDatabase } from "../helpers/db.js";
import { requeueStaleWorkers } from "../../worker/src/heartbeat.js";

describe("heartbeat recovery", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("requeues running jobs owned by a stale worker", async () => {
    const fixture = await createFixture();
    const jobId = await createJob(fixture);

    await transaction(async (client) => {
      await client.query(
        "INSERT INTO workers (id, hostname, status, concurrency) VALUES ('worker-dead', 'test-host', 'online', 1)"
      );
      await client.query(
        `
        INSERT INTO worker_heartbeats (worker_id, last_seen_at, in_flight)
        VALUES ('worker-dead', now() - interval '5 minutes', 1)
        `
      );
      await client.query(
        `
        UPDATE jobs
        SET status = 'running', claimed_by = 'worker-dead', claimed_at = now(), started_at = now(), attempts = 1
        WHERE id = $1
        `,
        [jobId]
      );
      await client.query(
        `
        INSERT INTO job_executions (job_id, queue_id, worker_id, attempt, status)
        VALUES ($1, $2, 'worker-dead', 1, 'running')
        `,
        [jobId, fixture.queueId]
      );
    });

    const recovered = await requeueStaleWorkers(1000);
    expect(recovered).toBe(1);

    const job = await pool.query("SELECT status, claimed_by, run_at FROM jobs WHERE id = $1", [jobId]);
    expect(job.rows[0].status).toBe("queued");
    expect(job.rows[0].claimed_by).toBeNull();

    const execution = await pool.query("SELECT status, error FROM job_executions WHERE job_id = $1", [jobId]);
    expect(execution.rows[0].status).toBe("failed");
    expect(execution.rows[0].error).toContain("stale");
  });
});
