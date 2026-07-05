import { Router } from "express";
import { z } from "zod";
import { query, transaction } from "../core/db.js";
import { retryDeadLetterJob } from "../core/jobs.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, validateBody } from "../middleware/errors.js";
import { tokenBucket } from "../middleware/rateLimit.js";
import { requireOwnership, assertProjectOwnership, assertQueueOwnership } from "../middleware/ownership.js";

const router = Router();
router.use(requireAuth);

const createJobSchema = z.object({
  projectId: z.string().uuid().optional(),
  queueId: z.string().uuid(),
  name: z.string().min(1),
  webhookUrl: z.string().url(),
  payload: z.record(z.unknown()).default({}).refine(
    (val) => JSON.stringify(val).length <= 102400,
    { message: "Payload size must not exceed 100KB" }
  ),
  runAt: z.string().datetime().optional(),
  idempotencyKey: z.string().min(1).optional(),
  dependsOn: z.array(z.string().uuid()).max(100).default([]),
  batchId: z.string().uuid().optional()
});

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50), 100);
    const offset = Number(req.query.offset ?? 0);
    const jobs = await query(
      `
      SELECT j.*
      FROM jobs j
      JOIN projects p ON p.id = j.project_id
      WHERE p.organization_id = $1
        AND ($2::uuid IS NULL OR j.project_id = $2)
        AND ($3::uuid IS NULL OR j.queue_id = $3)
        AND ($4::text[] IS NULL OR j.status = ANY($4::text[]))
        AND ($5::timestamptz IS NULL OR j.created_at >= $5)
        AND ($6::timestamptz IS NULL OR j.created_at <= $6)
      ORDER BY j.created_at DESC
      LIMIT $7 OFFSET $8
      `,
      [
        (req.user?.organizationId ?? req.apiProject?.organizationId)!,
        req.apiProject?.id ?? null,
        req.query.queueId ?? null,
        req.query.status ? (req.query.status as string).split(",") : null,
        req.query.createdAfter ?? null,
        req.query.createdBefore ?? null,
        limit,
        offset
      ]
    );
    res.json({ data: jobs.rows, pagination: { limit, offset } });
  })
);

router.get(
  "/:id",
  requireOwnership("job"),
  asyncHandler(async (req, res) => {
    const job = await query("SELECT * FROM jobs WHERE id = $1", [req.params.id]);
    if (!job.rowCount) {
      res.status(404).json({ error: "Not Found", message: "Job not found" });
      return;
    }
    res.json({ data: job.rows[0] });
  })
);

router.post(
  "/",
  tokenBucket({ capacity: 60, refillPerSecond: 2 }),
  validateBody(createJobSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof createJobSchema>;
    const projectId = body.projectId ?? req.apiProject?.id;
    if (!projectId) {
      res.status(400).json({ error: "Bad Request", message: "projectId is required" });
      return;
    }

    const orgId = (req.user?.organizationId ?? req.apiProject?.organizationId)!;
    
    // M6 & IDOR Fix: ensure project and queue both belong to org, and queue belongs to project
    await assertProjectOwnership(projectId, orgId, req.apiProject?.id);
    await assertQueueOwnership(body.queueId, orgId, req.apiProject?.id);
    
    const queueCheck = await query("SELECT id FROM queues WHERE id = $1 AND project_id = $2", [body.queueId, projectId]);
    if (!queueCheck.rowCount) {
      res.status(400).json({ error: "Bad Request", message: "Queue does not belong to the specified project" });
      return;
    }

    const { job, isDuplicate } = await transaction(async (client) => {
      if (body.idempotencyKey) {
        const existing = await client.query(
          "SELECT * FROM jobs WHERE project_id = $1 AND idempotency_key = $2 FOR UPDATE",
          [projectId, body.idempotencyKey]
        );
        if (existing.rowCount && existing.rowCount > 0) {
          return { job: existing.rows[0], isDuplicate: true };
        }
      }

      const created = await client.query(
        `
        INSERT INTO jobs (project_id, queue_id, batch_id, name, webhook_url, payload, run_at, status, idempotency_key, depends_on)
        VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), CASE WHEN $7::timestamptz IS NULL THEN 'queued' ELSE 'scheduled' END, $8, $9::uuid[])
        ON CONFLICT (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL
        DO UPDATE SET updated_at = jobs.updated_at
        RETURNING *
        `,
        [
          projectId,
          body.queueId,
          body.batchId ?? null,
          body.name,
          body.webhookUrl,
          body.payload,
          body.runAt ?? null,
          body.idempotencyKey ?? null,
          body.dependsOn
        ]
      );

      for (const parentId of body.dependsOn) {
        await client.query("INSERT INTO job_dependencies (job_id, depends_on_job_id) VALUES ($1, $2)", [created.rows[0].id, parentId]);
      }

      return { job: created.rows[0], isDuplicate: false };
    });

    if (isDuplicate) {
      res.status(200).json({ data: job });
    } else {
      res.status(201).json({ data: job });
    }
  })
);

router.post(
  "/:id/retry",
  requireOwnership("job"),
  asyncHandler(async (req, res) => {
    try {
      const job = await retryDeadLetterJob(req.params.id);
      res.json({ data: job });
    } catch (e: any) {
      if (e.message === "Job is not in the dead letter queue") {
        res.status(404).json({ error: "Not Found", message: "Job not found or not dead-lettered" });
      } else {
        throw e;
      }
    }
  })
);

router.get(
  "/:id/logs",
  requireOwnership("job"),
  asyncHandler(async (req, res) => {
    const logs = await query(
      "SELECT * FROM job_logs WHERE job_id = $1 ORDER BY created_at DESC LIMIT 200",
      [req.params.id]
    );
    res.json({ data: logs.rows });
  })
);

export default router;
