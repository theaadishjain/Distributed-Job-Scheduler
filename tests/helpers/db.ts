import { randomUUID } from "node:crypto";
import { pool, transaction } from "../../api/src/core/db.js";

export async function resetDatabase() {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await pool.query(`
        TRUNCATE
          dead_letter_queue,
          job_logs,
          job_executions,
          worker_heartbeats,
          workers,
          job_dependencies,
          jobs,
          scheduled_jobs,
          batches,
          queues,
          retry_policies,
          projects,
          users,
          organizations
        RESTART IDENTITY CASCADE
      `);
      return;
    } catch (err: any) {
      // 40P01 = deadlock_detected — retry after a brief pause
      if (err.code === "40P01" && attempt < 4) {
        await new Promise(r => setTimeout(r, 100 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

export async function createFixture() {
  const suffix = randomUUID().slice(0, 8);
  return transaction(async (client) => {
    const org = await client.query<{ id: string }>(
      "INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id",
      [`Org ${suffix}`, `org-${suffix}`]
    );
    const project = await client.query<{ id: string }>(
      "INSERT INTO projects (organization_id, name, api_key_hash) VALUES ($1, $2, 'test') RETURNING id",
      [org.rows[0].id, `Project ${suffix}`]
    );
    const retryPolicy = await client.query<{ id: string }>(
      `
      INSERT INTO retry_policies (project_id, name, strategy, max_attempts, base_delay_seconds, max_delay_seconds)
      VALUES ($1, 'test', 'fixed', 3, 1, 60)
      RETURNING id
      `,
      [project.rows[0].id]
    );
    const queue = await client.query<{ id: string }>(
      `
      INSERT INTO queues (project_id, retry_policy_id, name, max_concurrency)
      VALUES ($1, $2, 'default', 1)
      RETURNING id
      `,
      [project.rows[0].id, retryPolicy.rows[0].id]
    );

    return {
      orgId: org.rows[0].id,
      projectId: project.rows[0].id,
      retryPolicyId: retryPolicy.rows[0].id,
      queueId: queue.rows[0].id
    };
  });
}

export async function createJob(fixture: Awaited<ReturnType<typeof createFixture>>, overrides: Record<string, unknown> = {}) {
  const values = {
    name: "Test job",
    webhookUrl: "https://example.com/webhook",
    payload: {},
    status: "queued",
    runAt: new Date(Date.now() - 5000),
    idempotencyKey: null,
    maxAttempts: 3,
    ...overrides
  };

  const result = await pool.query<{ id: string }>(
    `
    INSERT INTO jobs (project_id, queue_id, retry_policy_id, name, webhook_url, payload, status, run_at, idempotency_key, max_attempts)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    RETURNING id
    `,
    [
      fixture.projectId,
      fixture.queueId,
      fixture.retryPolicyId,
      values.name,
      values.webhookUrl,
      values.payload,
      values.status,
      values.runAt,
      values.idempotencyKey,
      values.maxAttempts
    ]
  );
  return result.rows[0].id;
}
