import { Router } from "express";
import { z } from "zod";
import { query, transaction } from "../core/db.js";
import { batchSummary } from "../core/queues.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, validateBody } from "../middleware/errors.js";
import { requireOwnership, assertProjectOwnership } from "../middleware/ownership.js";

const router = Router();
router.use(requireAuth);

const batchSchema = z.object({
  projectId: z.string().uuid(),
  queueId: z.string().uuid(),
  name: z.string().min(1),
  jobs: z.array(
    z.object({
      name: z.string().min(1),
      webhookUrl: z.string().url(),
      payload: z.record(z.unknown()).default({}).refine(
        (val) => JSON.stringify(val).length <= 102400,
        { message: "Payload size must not exceed 100KB" }
      ),
      idempotencyKey: z.string().optional()
    })
  ).min(1)
});

// L3 fix: removed dynamic import — query is a stable top-level import
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const batches = await query(
      `
      SELECT
        b.id,
        b.name,
        b.total_jobs,
        count(j.id)::int AS observed_jobs,
        count(*) FILTER (WHERE j.status = 'completed')::int AS completed,
        count(*) FILTER (WHERE j.status IN ('failed', 'dead_lettered'))::int AS failed,
        count(*) FILTER (WHERE j.status IN ('queued', 'scheduled', 'claimed', 'running'))::int AS active
      FROM batches b
      JOIN projects p ON p.id = b.project_id
      LEFT JOIN jobs j ON j.batch_id = b.id
      WHERE p.organization_id = $1
      GROUP BY b.id
      ORDER BY b.created_at DESC
      LIMIT 50
      `,
      [req.user!.organizationId]
    );
    res.json({ data: batches.rows });
  })
);

router.post(
  "/",
  validateBody(batchSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof batchSchema>;
    const batch = await transaction(async (client) => {
      // H1 fix: verify projectId belongs to the authenticated org before inserting
      await assertProjectOwnership(body.projectId, req.user!.organizationId);

      const created = await client.query<{ id: string }>(
        "INSERT INTO batches (project_id, name, total_jobs) VALUES ($1, $2, $3) RETURNING *",
        [body.projectId, body.name, body.jobs.length]
      );
      for (const job of body.jobs) {
        await client.query(
          `
          INSERT INTO jobs (project_id, queue_id, batch_id, name, webhook_url, payload, idempotency_key)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [body.projectId, body.queueId, created.rows[0].id, job.name, job.webhookUrl, job.payload, job.idempotencyKey ?? null]
        );
      }
      return created.rows[0];
    });
    res.status(201).json({ data: batch });
  })
);

router.get(
  "/:id",
  requireOwnership("batch"),
  asyncHandler(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50), 100);
    const offset = Number(req.query.offset ?? 0);

    // H2 fix: batch summary
    const result = await query(
      `
      SELECT
        b.id,
        b.name,
        b.total_jobs,
        count(j.id)::int AS observed_jobs,
        count(*) FILTER (WHERE j.status = 'completed')::int AS completed,
        count(*) FILTER (WHERE j.status IN ('failed', 'dead_lettered'))::int AS failed,
        count(*) FILTER (WHERE j.status IN ('queued', 'scheduled', 'claimed', 'running'))::int AS active
      FROM batches b
      LEFT JOIN jobs j ON j.batch_id = b.id
      WHERE b.id = $1
      GROUP BY b.id
      `,
      [req.params.id]
    );

    if (!result.rowCount) {
      // L1 fix: consistent error shape with message field
      res.status(404).json({ error: "Not Found", message: "Batch not found" });
      return;
    }

    const summary = result.rows[0];
    const jobs = await query(
      `
      SELECT *
      FROM jobs
      WHERE batch_id = $1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3
      `,
      [req.params.id, limit, offset]
    );

    res.json({
      data: {
        ...summary,
        jobs: jobs.rows
      },
      pagination: {
        limit,
        offset,
        total: summary.total_jobs
      }
    });
  })
);

export default router;
