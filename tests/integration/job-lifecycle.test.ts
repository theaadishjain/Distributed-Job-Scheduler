import { beforeEach, describe, expect, it } from "vitest";
import { claimNextJob, completeJob, failJob } from "../../api/src/core/jobs.js";
import { pool } from "../../api/src/core/db.js";
import { createFixture, createJob, resetDatabase } from "../helpers/db.js";

describe("job lifecycle", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("moves failed jobs through retry and then DLQ", async () => {
    const fixture = await createFixture();
    const jobId = await createJob(fixture, { maxAttempts: 2 });

    const first = await claimNextJob(fixture.queueId, "worker-1");
    expect(first?.id).toBe(jobId);
    await failJob(jobId, first!.execution_id, "first failure", 500, "nope");

    const retry = await pool.query("SELECT status, attempts FROM jobs WHERE id = $1", [jobId]);
    expect(retry.rows[0]).toMatchObject({ status: "scheduled", attempts: 1 });

    await pool.query("UPDATE jobs SET run_at = now() WHERE id = $1", [jobId]);
    const second = await claimNextJob(fixture.queueId, "worker-2");
    await failJob(jobId, second!.execution_id, "second failure", 500, "still nope");

    const dead = await pool.query("SELECT status, attempts FROM jobs WHERE id = $1", [jobId]);
    expect(dead.rows[0]).toMatchObject({ status: "dead_lettered", attempts: 2 });

    const dlq = await pool.query("SELECT reason, attempts FROM dead_letter_queue WHERE job_id = $1", [jobId]);
    expect(dlq.rowCount).toBe(1);
    expect(dlq.rows[0]).toMatchObject({ reason: "second failure", attempts: 2 });
  });

  it("blocks a child job until its dependency completes", async () => {
    const fixture = await createFixture();
    const parentId = await createJob(fixture, { name: "parent" });
    const childId = await createJob(fixture, { name: "child" });
    await pool.query("UPDATE jobs SET depends_on = ARRAY[$2::uuid] WHERE id = $1", [childId, parentId]);
    await pool.query("INSERT INTO job_dependencies (job_id, depends_on_job_id) VALUES ($1, $2)", [childId, parentId]);

    const first = await claimNextJob(fixture.queueId, "worker-1");
    expect(first?.id).toBe(parentId);
    await completeJob(parentId, first!.execution_id, 200, "ok");

    const second = await claimNextJob(fixture.queueId, "worker-2");
    expect(second?.id).toBe(childId);
  });
});
