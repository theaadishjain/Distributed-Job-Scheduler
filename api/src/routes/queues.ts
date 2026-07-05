import { Router } from "express";
import { z } from "zod";
import { claimNextJob } from "../core/jobs.js";
import { query } from "../core/db.js";
import { setQueuePaused } from "../core/queues.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, validateBody } from "../middleware/errors.js";
import { requireOwnership, assertProjectOwnership } from "../middleware/ownership.js";

const router = Router();
router.use(requireAuth);

const createQueueSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(1),
  maxConcurrency: z.number().int().positive().default(5),
  retryPolicyId: z.string().uuid().optional(),
  paused: z.boolean().default(false)
});

const patchQueueSchema = z.object({
  paused: z.boolean().optional(),
  maxConcurrency: z.number().int().positive().optional()
});

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const queues = await query(
      `
      SELECT q.*,
        count(j.id) FILTER (WHERE j.status IN ('queued', 'scheduled'))::int AS pending,
        count(j.id) FILTER (WHERE j.status IN ('claimed', 'running'))::int AS active,
        count(j.id) FILTER (WHERE j.status = 'completed')::int AS completed,
        count(j.id) FILTER (WHERE j.status = 'dead_lettered')::int AS dead_lettered
      FROM queues q
      JOIN projects p ON p.id = q.project_id
      LEFT JOIN jobs j ON j.queue_id = q.id
      WHERE p.organization_id = $1 AND ($2::uuid IS NULL OR p.id = $2)
      GROUP BY q.id
      ORDER BY q.created_at DESC
      `,
      [req.user!.organizationId, req.query.projectId ?? null]
    );
    res.json({ data: queues.rows });
  })
);

router.post(
  "/",
  validateBody(createQueueSchema),
  asyncHandler(async (req, res) => {
    await assertProjectOwnership(req.body.projectId, req.user!.organizationId);

    const queue = await query(
      `
      INSERT INTO queues (project_id, name, max_concurrency, retry_policy_id, paused)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
      `,
      [req.body.projectId, req.body.name, req.body.maxConcurrency, req.body.retryPolicyId ?? null, req.body.paused]
    );
    res.status(201).json({ data: queue.rows[0] });
  })
);

router.patch(
  "/:id",
  requireOwnership("queue"),
  validateBody(patchQueueSchema),
  asyncHandler(async (req, res) => {
    if (typeof req.body.paused === "boolean") {
      await setQueuePaused(req.params.id, req.body.paused);
    }
    if (req.body.maxConcurrency) {
      await query("UPDATE queues SET max_concurrency = $2, updated_at = now() WHERE id = $1", [req.params.id, req.body.maxConcurrency]);
    }
    // H3 fix: re-fetch after update to return current state
    const queue = await query("SELECT * FROM queues WHERE id = $1", [req.params.id]);
    res.json({ data: queue.rows[0] });
  })
);

router.get(
  "/:id/stats",
  requireOwnership("queue"),
  asyncHandler(async (req, res) => {
    const counts = await query(
      `
      SELECT
        count(*) FILTER (WHERE status IN ('queued', 'scheduled'))::int AS pending,
        count(*) FILTER (WHERE status IN ('claimed', 'running'))::int AS active,
        count(*) FILTER (WHERE status = 'completed')::int AS completed,
        count(*) FILTER (WHERE status = 'failed')::int AS failed,
        count(*) FILTER (WHERE status = 'dead_lettered')::int AS dead_lettered,
        count(*)::int AS total
      FROM jobs
      WHERE queue_id = $1
      `,
      [req.params.id]
    );
    const throughput = await query(
      `
      SELECT count(*)::int AS completed_last_hour
      FROM job_executions
      WHERE queue_id = $1
        AND status = 'completed'
        AND finished_at > now() - interval '1 hour'
      `,
      [req.params.id]
    );
    res.json({
      data: {
        ...counts.rows[0],
        completed_last_hour: throughput.rows[0].completed_last_hour
      }
    });
  })
);

router.post(
  "/:id/claim",
  requireOwnership("queue"),
  asyncHandler(async (req, res) => {
    const job = await claimNextJob(req.params.id, req.body.workerId ?? "api-worker");
    res.json({ data: job });
  })
);

export default router;
