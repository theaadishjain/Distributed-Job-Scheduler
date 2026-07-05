import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../api/src/app.js";
import { pool } from "../../api/src/core/db.js";
import { redis } from "../../api/src/core/redis.js";
import { resetDatabase, createFixture, createJob } from "../helpers/db.js";
import { claimNextJob, completeJob, failJob } from "../../api/src/core/jobs.js";

describe("scheduler requirements integration tests", () => {
  const app = createApp();

  beforeEach(async () => {
    await resetDatabase();
    if (redis.status === "wait") {
      await redis.connect();
    }
    await redis.flushdb();
  });

  async function bootstrapAuth() {
    const register = await request(app).post("/auth/register").send({
      organizationName: "Test Org",
      organizationSlug: "test-org",
      email: "test@example.com",
      name: "Tester",
      password: "password123"
    });
    const token = register.body.token as string;
    const project = await request(app).post("/projects").set("authorization", `Bearer ${token}`).send({ name: "API Project" });
    const queue = await request(app)
      .post("/queues")
      .set("authorization", `Bearer ${token}`)
      .send({ projectId: project.body.data.id, name: "critical", maxConcurrency: 1 });
    return { token, projectId: project.body.data.id, queueId: queue.body.data.id };
  }

  it("1. workflow dependencies: child job is not claimable until parent completes", async () => {
    const fixture = await createFixture();
    const parentId = await createJob(fixture, { name: "parent-job" });
    const childId = await createJob(fixture, { name: "child-job" });

    // Link dependency
    await pool.query("INSERT INTO job_dependencies (job_id, depends_on_job_id) VALUES ($1, $2)", [childId, parentId]);
    await pool.query("UPDATE jobs SET depends_on = ARRAY[$2::uuid] WHERE id = $1", [childId, parentId]);

    // Try to claim first. Since queue has max_concurrency 1, parent is claimed
    const firstClaim = await claimNextJob(fixture.queueId, "worker-1");
    expect(firstClaim?.id).toBe(parentId);

    // Try to claim child while parent is not complete
    const secondClaim = await claimNextJob(fixture.queueId, "worker-2");
    expect(secondClaim).toBeNull(); // Child cannot be claimed

    // Complete parent
    await completeJob(parentId, firstClaim!.execution_id, 200, "success");

    // Child is now claimable
    const thirdClaim = await claimNextJob(fixture.queueId, "worker-3");
    expect(thirdClaim?.id).toBe(childId);
  });

  it("2. batch status pagination: GET /batches/:id supports limit and offset", async () => {
    const { token, projectId, queueId } = await bootstrapAuth();

    // Create a batch with 3 jobs
    const batchRes = await request(app)
      .post("/batches")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "Test Batch Pagination",
        jobs: [
          { name: "job1", webhookUrl: "https://example.com/hook1" },
          { name: "job2", webhookUrl: "https://example.com/hook2" },
          { name: "job3", webhookUrl: "https://example.com/hook3" }
        ]
      });

    const batchId = batchRes.body.data.id;

    // Retrieve batch summary with limit=2
    const res1 = await request(app)
      .get(`/batches/${batchId}?limit=2&offset=0`)
      .set("authorization", `Bearer ${token}`);

    expect(res1.status).toBe(200);
    expect(res1.body.data.jobs).toHaveLength(2);
    expect(res1.body.pagination).toMatchObject({
      limit: 2,
      offset: 0,
      total: 3
    });

    // Retrieve batch summary offset=2
    const res2 = await request(app)
      .get(`/batches/${batchId}?limit=2&offset=2`)
      .set("authorization", `Bearer ${token}`);

    expect(res2.status).toBe(200);
    expect(res2.body.data.jobs).toHaveLength(1);
    expect(res2.body.pagination).toMatchObject({
      limit: 2,
      offset: 2,
      total: 3
    });
  });

  it("3. rate limiter: triggers 429 when capacity is exceeded", async () => {
    const { token, projectId, queueId } = await bootstrapAuth();

    // Set rate limit key for project with 0 remaining capacity to force 429
    const key = `rate-limit:project:${projectId}`;
    await redis.hmset(key, "tokens", 0, "updated_at", Date.now());

    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "rate-limited-job",
        webhookUrl: "https://example.com/hook",
        payload: {}
      });

    expect(res.status).toBe(429);
    expect(res.body.message).toBe("Rate limit exceeded");
  });

  it("4. queue-level max_concurrency: limits claimed jobs", async () => {
    const fixture = await createFixture();
    
    // Set max concurrency of queue to 2
    await pool.query("UPDATE queues SET max_concurrency = 2 WHERE id = $1", [fixture.queueId]);

    // Create 3 jobs in the queue
    const j1 = await createJob(fixture, { name: "j1" });
    const j2 = await createJob(fixture, { name: "j2" });
    const j3 = await createJob(fixture, { name: "j3" });

    // Claim 1
    const claim1 = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim1?.id).toBe(j1);

    // Claim 2
    const claim2 = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim2?.id).toBe(j2);

    // Claim 3 - should fail because max concurrency (2) is reached
    const claim3 = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim3).toBeNull();

    // Complete job 1
    await completeJob(j1, claim1!.execution_id, 200, "success");

    // Claim 3 again - should now succeed
    const claim3Retry = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim3Retry?.id).toBe(j3);
  });

  it("5. DLQ transition: job moves to DLQ after max attempts exceeded", async () => {
    const fixture = await createFixture();
    const jobId = await createJob(fixture, { maxAttempts: 2 });

    // 1st attempt
    const claim1 = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim1?.id).toBe(jobId);
    await failJob(jobId, claim1!.execution_id, "first error", 500, "fail");

    const jobAfter1 = await pool.query("SELECT status, attempts FROM jobs WHERE id = $1", [jobId]);
    expect(jobAfter1.rows[0].status).toBe("scheduled");
    expect(jobAfter1.rows[0].attempts).toBe(1);

    // Reset run_at to allow immediate claim
    await pool.query("UPDATE jobs SET run_at = now() WHERE id = $1", [jobId]);

    // 2nd attempt
    const claim2 = await claimNextJob(fixture.queueId, "worker-1");
    expect(claim2?.id).toBe(jobId);
    await failJob(jobId, claim2!.execution_id, "second error", 500, "fail");

    const jobAfter2 = await pool.query("SELECT status, attempts FROM jobs WHERE id = $1", [jobId]);
    expect(jobAfter2.rows[0].status).toBe("dead_lettered");
    expect(jobAfter2.rows[0].attempts).toBe(2);

    // Verify DLQ entry
    const dlq = await pool.query("SELECT * FROM dead_letter_queue WHERE job_id = $1", [jobId]);
    expect(dlq.rowCount).toBe(1);
    expect(dlq.rows[0].reason).toBe("second error");
  });
});
