import { describe, it, expect, beforeAll } from "vitest";
import { query } from "../../api/src/core/db.js";

const apiUrl = "http://localhost:4000";

describe("Project and Queue Flow", () => {
  let token = "";
  let orgId = "";

  beforeAll(async () => {
    const testEmail = `test_proj_${Date.now()}@example.com`;
    const testPassword = "password123";

    const res = await fetch(`${apiUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, name: "Test Proj User", password: testPassword })
    });
    const data = await res.json();
    token = data.token;
    orgId = data.user.organization_id;
  });

  it("should create a second project for the user", async () => {
    const res = await fetch(`${apiUrl}/projects`, {
      method: "POST",
      headers: { 
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({ name: "Second Project" })
    });
    
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.data.name).toBe("Second Project");
    expect(data.apiKey).toBeDefined();

    // Verify it shows up in GET /projects
    const listRes = await fetch(`${apiUrl}/projects`, {
      headers: { "Authorization": `Bearer ${token}` }
    });
    const listData = await listRes.json();
    expect(listData.data.length).toBe(2); // Default Project + Second Project
    const secondProject = listData.data.find((p: any) => p.name === "Second Project");
    expect(secondProject).toBeDefined();
    
    // Create a queue under the new project
    const qRes = await fetch(`${apiUrl}/queues`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },
      body: JSON.stringify({
        projectId: secondProject.id,
        name: "Second Project Queue",
        maxConcurrency: 2,
        paused: false
      })
    });
    
    expect(qRes.status).toBe(201);
    const qData = await qRes.json();
    expect(qData.data.name).toBe("Second Project Queue");
    expect(qData.data.project_id).toBe(secondProject.id);

    // Verify it shows up in GET /queues
    const qsRes = await fetch(`${apiUrl}/queues`, {
      headers: { "Authorization": `Bearer ${token}` }
    });
    const qsData = await qsRes.json();
    const theQueue = qsData.data.find((q: any) => q.name === "Second Project Queue");
    expect(theQueue).toBeDefined();
    expect(theQueue.project_id).toBe(secondProject.id);
  });
});
