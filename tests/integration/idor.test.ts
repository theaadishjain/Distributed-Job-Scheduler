import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../api/src/app.js";
import { pool } from "../../api/src/core/db.js";
import { redis } from "../../api/src/core/redis.js";
import { resetDatabase } from "../helpers/db.js";

describe("IDOR Prevention", () => {
  const app = createApp();
  let org1: any;
  let org2: any;
  let org1Project2Id: string;
  let org1Queue2Id: string;

  beforeAll(async () => {
    await resetDatabase();
    if (redis.status === "wait") {
      await redis.connect();
    }
    await redis.flushdb();

    org1 = await createOrgContext("Org 1", "org1");
    org2 = await createOrgContext("Org 2", "org2");

    // Create a second project and queue for Org 1 to test cross-project, same-org IDOR (M6)
    const project2 = await request(app)
      .post("/projects")
      .set("authorization", `Bearer ${org1.token}`)
      .send({ name: "Org 1 Project 2" });
    org1Project2Id = project2.body.data.id;

    const queue2 = await request(app)
      .post("/queues")
      .set("authorization", `Bearer ${org1.token}`)
      .send({ projectId: org1Project2Id, name: "Org 1 Queue 2", maxConcurrency: 5 });
    org1Queue2Id = queue2.body.data.id;
    
    // Set up C4 Job in dead_lettered state
    await pool.query("UPDATE jobs SET status = 'dead_lettered', claimed_by = NULL, claimed_at = NULL WHERE id = $1", [org1.jobId]);
    await pool.query("INSERT INTO dead_letter_queue (job_id, queue_id, reason, payload, attempts) VALUES ($1, $2, 'test', '{}', 5)", [org1.jobId, org1.queueId]);
  });

  async function createOrgContext(name: string, slug: string) {
    const register = await request(app).post("/auth/register").send({
      organizationName: name,
      organizationSlug: slug,
      email: `${slug}@example.com`,
      name: "Owner",
      password: "password123"
    });
    const token = register.body.token as string;
    
    const project = await request(app)
      .post("/projects")
      .set("authorization", `Bearer ${token}`)
      .send({ name: `${name} Project` });
    
    const projectId = project.body.data.id;

    const queue = await request(app)
      .post("/queues")
      .set("authorization", `Bearer ${token}`)
      .send({ projectId, name: `${name} Queue`, maxConcurrency: 5 });
    
    const queueId = queue.body.data.id;

    const job = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "Test Job",
        webhookUrl: "https://example.com/webhook",
        payload: {}
      });

    const batch = await request(app)
      .post("/batches")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "Test Batch",
        jobs: [
          { name: "batch-job-1", webhookUrl: "https://example.com", payload: {} }
        ]
      });

    return { token, projectId, queueId, jobId: job.body.data.id, batchId: batch.body.data.id };
  }

  it("H1: POST /batches prevents cross-org projectId", async () => {
    const res = await request(app)
      .post("/batches")
      .set("authorization", `Bearer ${org2.token}`)
      .send({
        projectId: org1.projectId, // Using Org1's project!
        queueId: org2.queueId,
        name: "Malicious Batch",
        jobs: [{ name: "foo", webhookUrl: "https://example.com", payload: {} }]
      });
    expect(res.status).toBe(403);
  });

  it("H7: POST /queues prevents cross-org projectId", async () => {
    const res = await request(app)
      .post("/queues")
      .set("authorization", `Bearer ${org2.token}`)
      .send({
        projectId: org1.projectId,
        name: "Malicious Queue",
        maxConcurrency: 1
      });
    expect(res.status).toBe(403);
  });

  it("M6: POST /jobs prevents cross-org queueId", async () => {
    // Valid project (Org2), but Queue belongs to Org1
    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${org2.token}`)
      .send({
        projectId: org2.projectId,
        queueId: org1.queueId,
        name: "M6 Job",
        webhookUrl: "https://example.com",
        payload: {}
      });
    expect(res.status).toBeGreaterThanOrEqual(400); // 403 or 400
  });

  it("M6: POST /jobs prevents cross-org projectId", async () => {
    // Queue belongs to Org2, but Project belongs to Org1
    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${org2.token}`)
      .send({
        projectId: org1.projectId,
        queueId: org2.queueId,
        name: "M6 Job",
        webhookUrl: "https://example.com",
        payload: {}
      });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("M6: POST /jobs prevents same-org, cross-project queue usage", async () => {
    // Both Project and Queue belong to Org1, but the Queue belongs to Project2!
    // Attempting to create a job using Project1's ID but Project2's Queue ID
    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${org1.token}`)
      .send({
        projectId: org1.projectId, // Project 1
        queueId: org1Queue2Id,     // Queue in Project 2
        name: "M6 Cross-Project Job",
        webhookUrl: "https://example.com",
        payload: {}
      });
    expect(res.status).toBe(400); // Fails the specific check: "Queue does not belong to the specified project"
  });

  it("C4: POST /jobs/:id/retry prevents cross-org access", async () => {
    const res = await request(app)
      .post(`/jobs/${org1.jobId}/retry`)
      .set("authorization", `Bearer ${org2.token}`);
    expect(res.status).toBe(404);
  });

  it("C5: GET /jobs/:id/logs prevents cross-org access", async () => {
    const res = await request(app)
      .get(`/jobs/${org1.jobId}/logs`)
      .set("authorization", `Bearer ${org2.token}`);
    expect(res.status).toBe(404);
  });

  it("C6: PATCH /queues/:id prevents cross-org access", async () => {
    const res = await request(app)
      .patch(`/queues/${org1.queueId}`)
      .set("authorization", `Bearer ${org2.token}`)
      .send({ paused: true });
    expect(res.status).toBe(404);
  });

  it("C6: GET /queues/:id/stats prevents cross-org access", async () => {
    const res = await request(app)
      .get(`/queues/${org1.queueId}/stats`)
      .set("authorization", `Bearer ${org2.token}`);
    expect(res.status).toBe(404);
  });

  it("C7: POST /queues/:id/claim prevents cross-org access", async () => {
    const res = await request(app)
      .post(`/queues/${org1.queueId}/claim`)
      .set("authorization", `Bearer ${org2.token}`)
      .send({ workerId: "malicious" });
    expect(res.status).toBe(404);
  });

  it("H2: GET /batches/:id prevents cross-org access", async () => {
    const res = await request(app)
      .get(`/batches/${org1.batchId}`)
      .set("authorization", `Bearer ${org2.token}`);
    expect(res.status).toBe(404);
  });
});
