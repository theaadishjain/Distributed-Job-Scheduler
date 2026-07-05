import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../api/src/app.js";
import { redis } from "../../api/src/core/redis.js";
import { resetDatabase } from "../helpers/db.js";

describe("validation integration tests", () => {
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

  it("fails to create job with payload size > 100KB", async () => {
    const { token, projectId, queueId } = await bootstrapAuth();
    
    // Create large payload (> 100KB)
    const largePayload: Record<string, string> = {};
    for (let i = 0; i < 1000; i++) {
      largePayload[`key_${i}`] = "a".repeat(110); // total size > 110KB
    }

    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "oversized-job",
        webhookUrl: "https://example.com/hook",
        payload: largePayload
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("ValidationError");
    expect(res.body.details[0].message).toContain("Payload size must not exceed 100KB");
  });

  it("fails to create job with dependsOn array length > 100", async () => {
    const { token, projectId, queueId } = await bootstrapAuth();
    
    // Create > 100 fake UUIDs
    const dependsOn = Array.from({ length: 101 }, () => "c15c6102-1d2f-49bd-b412-a9ae9609c758");

    const res = await request(app)
      .post("/jobs")
      .set("authorization", `Bearer ${token}`)
      .send({
        projectId,
        queueId,
        name: "too-many-deps-job",
        webhookUrl: "https://example.com/hook",
        payload: {},
        dependsOn
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("ValidationError");
    expect(res.body.details[0].message).toContain("Array must contain at most 100 element");
  });
});
