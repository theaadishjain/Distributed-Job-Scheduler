import { describe, it, expect, beforeAll } from "vitest";

const apiUrl = "http://localhost:4000";

describe("API Key Authentication Flow", () => {
  let userToken = "";
  let apiKey = "";
  let projectId = "";
  let queueId = "";

  beforeAll(async () => {
    // 1. Create a user to get a project and token
    const res = await fetch(`${apiUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `apikey_${Date.now()}@example.com`, name: "API Key User", password: "password123" })
    });
    userToken = (await res.json()).token;

    // 2. Create a new project to obtain a fresh API Key
    const projRes = await fetch(`${apiUrl}/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${userToken}` },
      body: JSON.stringify({ name: "API Project" })
    });
    const projData = await projRes.json();
    projectId = projData.data.id;
    apiKey = projData.apiKey; // e.g. sk_123456...

    // 3. Create a queue under this project using the USER token
    const qRes = await fetch(`${apiUrl}/queues`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${userToken}` },
      body: JSON.stringify({
        projectId: projectId,
        name: "API Queue",
        maxConcurrency: 2,
        paused: false
      })
    });
    queueId = (await qRes.json()).data.id;
  });

  it("should allow enqueueing a job using ONLY the API key", async () => {
    const res = await fetch(`${apiUrl}/jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Note: Using API Key, NOT userToken
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        // Notice we are NOT passing projectId; it should be inferred
        queueId: queueId,
        name: "Programmatic Job",
        webhookUrl: "http://example.com/webhook",
        payload: { source: "api-key" }
      })
    });

    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.data.name).toBe("Programmatic Job");
    expect(data.data.project_id).toBe(projectId); // Inferred successfully
    expect(data.data.queue_id).toBe(queueId);
  });

  it("should allow fetching jobs for the project using the API key", async () => {
    const res = await fetch(`${apiUrl}/jobs`, {
      headers: { "Authorization": `Bearer ${apiKey}` }
    });
    
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.data.length).toBeGreaterThan(0);
    // All returned jobs should belong to the inferred project
    for (const job of data.data) {
      expect(job.project_id).toBe(projectId);
    }
  });

  it("should reject an invalid API key", async () => {
    const res = await fetch(`${apiUrl}/jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer sk_invalid_key_123`
      },
      body: JSON.stringify({
        queueId: queueId,
        name: "Bad Job",
        webhookUrl: "http://example.com/webhook"
      })
    });

    expect(res.status).toBe(401);
  });

  it("should reject accessing a queue from a different project even in the same org", async () => {
    // 1. Create a second project + queue with the USER token
    const p2Res = await fetch(`${apiUrl}/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${userToken}` },
      body: JSON.stringify({ name: "Another Project" })
    });
    const p2Id = (await p2Res.json()).data.id;

    const q2Res = await fetch(`${apiUrl}/queues`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${userToken}` },
      body: JSON.stringify({ projectId: p2Id, name: "Another Queue", maxConcurrency: 1, paused: false })
    });
    const q2Id = (await q2Res.json()).data.id;

    // 2. Try to enqueue into the second project's queue using the FIRST project's API key
    const res = await fetch(`${apiUrl}/jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}` // Belongs to Project 1
      },
      body: JSON.stringify({
        queueId: q2Id, // Belongs to Project 2
        name: "Stolen Job",
        webhookUrl: "http://example.com/webhook"
      })
    });

    // Should be rejected by assertQueueOwnership because q2Id doesn't belong to API Key's project
    expect(res.status).toBe(403);
  });
});
