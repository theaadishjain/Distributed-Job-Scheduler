import { redisPub } from "./redis.js";

export type SchedulerEvent = {
  type: "job.updated" | "queue.updated" | "worker.updated" | "batch.updated";
  projectId?: string;
  queueId?: string;
  jobId?: string;
  workerId?: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

export async function publishEvent(event: Omit<SchedulerEvent, "occurredAt">): Promise<void> {
  const message: SchedulerEvent = { ...event, occurredAt: new Date().toISOString() };
  try {
    await redisPub.publish("scheduler.events", JSON.stringify(message));
  } catch {
    // Redis fanout must not make the database transition fail.
  }
}
