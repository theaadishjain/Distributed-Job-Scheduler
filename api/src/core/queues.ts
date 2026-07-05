import { publishEvent } from "./events.js";
import { query, transaction, withQueueAdvisoryLock } from "./db.js";

export async function setQueuePaused(queueId: string, paused: boolean): Promise<void> {
  await transaction(async (client) => {
    await withQueueAdvisoryLock(client, queueId);
    const result = await client.query<{ project_id: string; id: string; paused: boolean }>(
      "UPDATE queues SET paused = $2, updated_at = now() WHERE id = $1 RETURNING project_id, id, paused",
      [queueId, paused]
    );

    if (result.rowCount) {
      await publishEvent({
        type: "queue.updated",
        projectId: result.rows[0].project_id,
        queueId,
        payload: { paused }
      });
    }
  });
}

// L4 fix: removed dynamic import — query is already imported at the top level
export async function batchSummary(batchId: string) {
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
    [batchId]
  );
  return result.rows[0] ?? null;
}
