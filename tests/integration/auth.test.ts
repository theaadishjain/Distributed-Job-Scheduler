import { describe, it, expect } from "vitest";
import { query } from "../../api/src/core/db.js";

const apiUrl = "http://localhost:4000";

describe("Auth Flow", () => {
  const testEmail = `test_${Date.now()}@example.com`;
  const testPassword = "password123";

  it("should successfully register a new user with an organization and project", async () => {
    const res = await fetch(`${apiUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, name: "Test User", password: testPassword })
    });
    
    expect(res.status).toBe(201);
    const data = await res.json();
    
    expect(data.token).toBeDefined();
    expect(data.user).toBeDefined();
    expect(data.user.email).toBe(testEmail);
    expect(data.user.role).toBe("owner");
    expect(data.user.organization_id).toBeDefined();
    
    // Check if the default project was created
    const projects = await query("SELECT * FROM projects WHERE organization_id = $1", [data.user.organization_id]);
    expect(projects.rowCount).toBe(1);
    expect(projects.rows[0].name).toBe("Default Project");
    expect(projects.rows[0].api_key_hash).toBeDefined();
  });

  it("should reject duplicate registration", async () => {
    const res = await fetch(`${apiUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, name: "Test User 2", password: testPassword })
    });
    
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(text).toContain("Email already in use");
  });
  
  it("should enforce validation (password length)", async () => {
    const res = await fetch(`${apiUrl}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `fail_${Date.now()}@example.com`, name: "Short Pass", password: "short" })
    });
    
    expect(res.status).toBe(400); // Bad Request from Zod validation
  });
});
