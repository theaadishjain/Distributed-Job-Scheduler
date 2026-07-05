import bcrypt from "bcryptjs";
import { pool, transaction } from "../api/src/core/db.js";

async function main() {
  await transaction(async (client) => {
    const passwordHash = await bcrypt.hash("password123", 10);
    const org = await client.query<{ id: string }>(
      `
      INSERT INTO organizations (name, slug)
      VALUES ('Acme Ops', 'acme-ops')
      ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
      RETURNING id
      `
    );

    const user = await client.query(
      `
      INSERT INTO users (organization_id, email, password_hash, name, role)
      VALUES ($1, 'admin@example.com', $2, 'Admin User', 'owner')
      ON CONFLICT (organization_id, email) DO UPDATE SET password_hash = EXCLUDED.password_hash
      RETURNING id
      `,
      [org.rows[0].id, passwordHash]
    );

    const project = await client.query<{ id: string }>(
      `
      INSERT INTO projects (organization_id, name, api_key_hash)
      VALUES ($1, 'Fulfillment Platform', 'seed-api-key-hash')
      ON CONFLICT (organization_id, name) DO UPDATE SET updated_at = now()
      RETURNING id
      `,
      [org.rows[0].id]
    );

    const retryPolicy = await client.query<{ id: string }>(
      `
      INSERT INTO retry_policies (project_id, name, strategy, max_attempts, base_delay_seconds, max_delay_seconds)
      VALUES ($1, 'default exponential', 'exponential', 3, 5, 120)
      ON CONFLICT (project_id, name) DO UPDATE
      SET strategy = EXCLUDED.strategy, max_attempts = EXCLUDED.max_attempts
      RETURNING id
      `,
      [project.rows[0].id]
    );

    const queue = await client.query<{ id: string }>(
      `
      INSERT INTO queues (project_id, retry_policy_id, name, max_concurrency)
      VALUES ($1, $2, 'email-webhooks', 3)
      ON CONFLICT (project_id, name) DO UPDATE
      SET retry_policy_id = EXCLUDED.retry_policy_id, max_concurrency = EXCLUDED.max_concurrency
      RETURNING id
      `,
      [project.rows[0].id, retryPolicy.rows[0].id]
    );

    const batch = await client.query<{ id: string }>(
      `
      INSERT INTO batches (project_id, name, total_jobs)
      VALUES ($1, 'Welcome email batch', 6)
      RETURNING id
      `,
      [project.rows[0].id]
    );

    for (let index = 1; index <= 6; index += 1) {
      await client.query(
        `
        INSERT INTO jobs (project_id, queue_id, batch_id, retry_policy_id, name, webhook_url, payload, idempotency_key, max_attempts)
        VALUES ($1, $2, $3, $4, $5, 'https://httpbin.org/status/200', $6, $7, 3)
        ON CONFLICT (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
        `,
        [
          project.rows[0].id,
          queue.rows[0].id,
          batch.rows[0].id,
          retryPolicy.rows[0].id,
          `Send welcome email ${index}`,
          { userId: index, template: "welcome" },
          `welcome-email-${index}`
        ]
      );
    }

    console.log("Seeded admin@example.com / password123");
    console.log(`User ${user.rows[0].id}, project ${project.rows[0].id}, queue ${queue.rows[0].id}`);
  });

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
