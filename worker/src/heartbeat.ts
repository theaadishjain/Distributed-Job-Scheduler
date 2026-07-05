import os from "node:os";
import { publishEvent } from "../../api/src/core/events.js";
import { pool, query, transaction } from "../../api/src/core/db.js";

export async function registerWorker(workerId: string, concurrency: number): Promise<void> {
  await transaction(async (client) => {
    await client.query(
      `
      INSERT INTO workers (id, hostname, status, concurrency)
      VALUES ($1, $2, 'online', $3)
      ON CONFLICT (id) DO UPDATE
      SET hostname = EXCLUDED.hostname,
          status = 'online',
          concurrency = EXCLUDED.concurrency,
          stopped_at = NULL,
          updated_at = now()
      `,
      [workerId, os.hostname(), concurrency]
    );
    await client.query(
      `
      INSERT INTO worker_heartbeats (worker_id, last_seen_at, in_flight)
      VALUES ($1, now(), 0)
      ON CONFLICT (worker_id) DO UPDATE
      SET last_seen_at = now(), in_flight = 0
      `,
      [workerId]
    );
  });

  await publishEvent({ type: "worker.updated", workerId, payload: { status: "online", concurrency } });
}

export async function heartbeat(workerId: string, inFlight: number): Promise<void> {
  await query(
    `
    UPDATE worker_heartbeats
    SET last_seen_at = now(), in_flight = $2
    WHERE worker_id = $1
    `,
    [workerId, inFlight]
  );
  await query("UPDATE workers SET updated_at = now(), status = 'online' WHERE id = $1 AND status <> 'draining'", [workerId]);
}

export async function markWorkerDraining(workerId: string): Promise<void> {
  await query("UPDATE workers SET status = 'draining', updated_at = now() WHERE id = $1", [workerId]);
  await publishEvent({ type: "worker.updated", workerId, payload: { status: "draining" } });
}

export async function deregisterWorker(workerId: string): Promise<void> {
  await transaction(async (client) => {
    await client.query("DELETE FROM worker_heartbeats WHERE worker_id = $1", [workerId]);
    await client.query("UPDATE workers SET status = 'offline', stopped_at = now(), updated_at = now() WHERE id = $1", [workerId]);

    const jobs = await client.query<{ id: string; project_id: string; queue_id: string }>(
      `
      UPDATE jobs
      SET status = 'queued',
          claimed_by = NULL,
          claimed_at = NULL,
          run_at = now(),
          updated_at = now(),
          last_error = 'Worker shut down before job completion'
      WHERE claimed_by = $1 AND status IN ('claimed', 'running')
      RETURNING id, project_id, queue_id
      `,
      [workerId]
    );

    for (const job of jobs.rows) {
      await client.query(
        `
        UPDATE job_executions
        SET status = 'failed', finished_at = now(), error = 'Worker shut down before job completion'
        WHERE job_id = $1 AND worker_id = $2 AND status IN ('claimed', 'running')
        `,
        [job.id, workerId]
      );
      await client.query(
        "INSERT INTO job_logs (job_id, level, message, metadata) VALUES ($1, 'warn', $2, $3)",
        [job.id, "Requeued job because worker shut down", { workerId }]
      );
      await publishEvent({
        type: "job.updated",
        projectId: job.project_id,
        queueId: job.queue_id,
        jobId: job.id,
        payload: { status: "queued", recoveredFrom: workerId }
      });
    }
  });
  await publishEvent({ type: "worker.updated", workerId, payload: { status: "offline" } });
}

export async function requeueStaleWorkers(staleAfterMs: number): Promise<number> {
  const staleWorkers = await pool.query<{ worker_id: string }>(
    `
    SELECT worker_id
    FROM worker_heartbeats
    WHERE last_seen_at < now() - ($1 || ' milliseconds')::interval
    `,
    [staleAfterMs]
  );

  let requeued = 0;
  for (const row of staleWorkers.rows) {
    await transaction(async (client) => {
      await client.query("UPDATE workers SET status = 'stale', updated_at = now() WHERE id = $1", [row.worker_id]);
      const jobs = await client.query<{ id: string; project_id: string; queue_id: string }>(
        `
        UPDATE jobs
        SET status = 'queued',
            claimed_by = NULL,
            claimed_at = NULL,
            run_at = now(),
            updated_at = now(),
            last_error = 'Worker heartbeat became stale before completion'
        WHERE claimed_by = $1 AND status IN ('claimed', 'running')
        RETURNING id, project_id, queue_id
        `,
        [row.worker_id]
      );

      for (const job of jobs.rows) {
        await client.query(
          `
          UPDATE job_executions
          SET status = 'failed', finished_at = now(), error = 'Worker heartbeat became stale before completion'
          WHERE job_id = $1 AND worker_id = $2 AND status IN ('claimed', 'running')
          `,
          [job.id, row.worker_id]
        );
        await client.query(
          "INSERT INTO job_logs (job_id, level, message, metadata) VALUES ($1, 'warn', $2, $3)",
          [job.id, "Requeued job from stale worker", { workerId: row.worker_id }]
        );
        await publishEvent({
          type: "job.updated",
          projectId: job.project_id,
          queueId: job.queue_id,
          jobId: job.id,
          payload: { status: "queued", recoveredFrom: row.worker_id }
        });
        console.log(`[reaper] requeued job ${job.id} from stale worker ${row.worker_id}`);
      }

      requeued += jobs.rowCount ?? 0;
    });
  }

  return requeued;
}
