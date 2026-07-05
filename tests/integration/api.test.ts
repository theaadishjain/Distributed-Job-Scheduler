import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../api/src/app.js";
import { pool } from "../../api/src/core/db.js";
import { redis } from "../../api/src/core/redis.js";
import { resetDatabase } from "../helpers/db.js";

describe("REST API", () => {
  const app = createApp();

  beforeEach(async () => {
    await resetDatabase();
    if (redis.status === "wait") {
      await redis.connect();
    }
    await redis.flushdb();
  });

  async function bootstrap() {
    const register = await request(app).post("/auth/register").send({
      organizationName: "API Org",
      organizationSlug: "api-org",
      email: "owner@example.com",
      name: "Owner",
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

  it("authenticates and creates a job", async () => {
    const { token, projectId, queueId } = await bootstrap();
    const created = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "API job",
        webhookUrl: "https://example.com/webhook",
        payload: { ok: true },
        idempotencyKey: "api-job-1"
      });

    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe("queued");
  });

  it("claims a job through the API", async () => {
    const { token, projectId, queueId } = await bootstrap();
    await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({ projectId, queueId, name: "claim me", webhookUrl: "https://example.com/webhook", payload: {} });

    const claim = await request(app).post(`/queues/${queueId}/claim`).set("authorization", `Bearer ${token}`).send({ workerId: "api-test" });
    expect(claim.status).toBe(200);
    expect(claim.body.data.status).toBe("claimed");

    const executions = await pool.query("SELECT * FROM job_executions WHERE worker_id = 'api-test'");
    expect(executions.rowCount).toBe(1);
  });
});
