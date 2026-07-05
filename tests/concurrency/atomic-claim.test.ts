import { beforeEach, describe, expect, it } from "vitest";
import { claimNextJob } from "../../api/src/core/jobs.js";
import { pool } from "../../api/src/core/db.js";
import { createFixture, createJob, resetDatabase } from "../helpers/db.js";

describe("atomic job claiming", () => {
  beforeEach(async () => {
    if (process.env.DISABLE_DB_CLEANUP !== "1") {
      await resetDatabase();
    }
  });

  it("allows exactly one of five workers to claim one job", async () => {
    const fixture = await createFixture();
    const jobId = await createJob(fixture);
    console.log(`ATOMIC_CLAIM_JOB_ID=${jobId}`);

    const claims = await Promise.all(
      Array.from({ length: 5 }, (_, index) => claimNextJob(fixture.queueId, `worker-${index + 1}`))
    );

    const successful = claims.filter(Boolean);
    expect(successful).toHaveLength(1);
    expect(successful[0]?.id).toBe(jobId);

    const executions = await pool.query("SELECT * FROM job_executions WHERE job_id = $1", [jobId]);
    expect(executions.rowCount).toBe(1);

    const job = await pool.query("SELECT status, claimed_by, attempts FROM jobs WHERE id = $1", [jobId]);
    expect(job.rows[0]).toMatchObject({ status: "claimed", attempts: 1 });
    expect(job.rows[0].claimed_by).toMatch(/^worker-/);
  });

  it("enforces max_concurrency=1 across multiple jobs with concurrent claim attempts", async () => {
    const fixture = await createFixture(); // queue.maxConcurrency is 1
    const jobId1 = await createJob(fixture, { name: "job-1" });
    const jobId2 = await createJob(fixture, { name: "job-2" });
    const jobId3 = await createJob(fixture, { name: "job-3" });

    // Attempt 5 concurrent claims
    const claims = await Promise.all(
      Array.from({ length: 5 }, (_, index) => claimNextJob(fixture.queueId, `worker-${index + 1}`))
    );

    const successful = claims.filter(Boolean);
    
    // Exactly 1 job should have been claimed because maxConcurrency=1
    expect(successful).toHaveLength(1);
    expect(successful[0]?.id).toBe(jobId1);

    // Assert that the database shows exactly 1 job is claimed/running in this queue
    const activeJobs = await pool.query(
      "SELECT count(*) FROM jobs WHERE queue_id = $1 AND status IN ('claimed', 'running')",
      [fixture.queueId]
    );
    expect(Number(activeJobs.rows[0].count)).toBe(1);
  });
});
