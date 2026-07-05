import { Router } from "express";
import { query } from "../core/db.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler } from "../middleware/errors.js";

const router = Router();
router.use(requireAuth);

router.get(
  "/workers",
  asyncHandler(async (_req, res) => {
    const workers = await query(
      `
      SELECT w.*, h.last_seen_at, h.in_flight
      FROM workers w
      LEFT JOIN worker_heartbeats h ON h.worker_id = w.id
      ORDER BY w.updated_at DESC
      LIMIT 200
      `
    );
    res.json({ data: workers.rows });
  })
);

router.get(
  "/metrics",
  asyncHandler(async (_req, res) => {
    const statusCounts = await query("SELECT status, count(*)::int AS count FROM jobs GROUP BY status ORDER BY status");
    
    // Hourly throughput & failures over last 24h
    const throughput = await query(
      `
      SELECT 
        ts.bucket,
        COALESCE(SUM(CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END), 0)::int AS completed,
        COALESCE(SUM(CASE WHEN e.status = 'failed' THEN 1 ELSE 0 END), 0)::int AS failed
      FROM generate_series(date_trunc('hour', now() - interval '23 hours'), date_trunc('hour', now()), interval '1 hour') AS ts(bucket)
      LEFT JOIN job_executions e ON date_trunc('hour', e.finished_at) = ts.bucket
      GROUP BY ts.bucket
      ORDER BY ts.bucket
      `
    );

    // Queue depth trend (approximate based on jobs created per hour minus completed per hour)
    // Actually for simplicity in this demo, let's just return jobs created per hour as a proxy for depth activity,
    // or we can compute pending jobs at the start of each hour.
    const depthTrend = await query(
      `
      SELECT 
        ts.bucket,
        COALESCE(COUNT(j.id), 0)::int AS pending
      FROM generate_series(date_trunc('hour', now() - interval '23 hours'), date_trunc('hour', now()), interval '1 hour') AS ts(bucket)
      LEFT JOIN jobs j ON date_trunc('hour', j.created_at) = ts.bucket AND j.status = 'queued'
      GROUP BY ts.bucket
      ORDER BY ts.bucket
      `
    );

    res.json({ data: { statusCounts: statusCounts.rows, throughput: throughput.rows, depthTrend: depthTrend.rows } });
  })
);

export default router;
