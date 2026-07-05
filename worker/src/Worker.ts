import { config } from "../../api/src/core/config.js";
import {
  claimNextJob,
  completeJob,
  failJob,
  hasCompletedIdempotencyKey,
  markJobRunning,
  skipJobAsIdempotent,
  type ClaimedJob
} from "../../api/src/core/jobs.js";
import { pool } from "../../api/src/core/db.js";
import { deregisterWorker, heartbeat, markWorkerDraining, registerWorker } from "./heartbeat.js";

type WorkerOptions = {
  workerId: string;
  concurrency: number;
  pollIntervalMs: number;
  webhookTimeoutMs: number;
};

export class SchedulerWorker {
  private stopping = false;
  private polling?: NodeJS.Timeout;
  private heartbeatTimer?: NodeJS.Timeout;
  private readonly inFlight = new Map<string, { promise: Promise<void>; controller: AbortController }>();

  constructor(private readonly options: WorkerOptions) {}

  async start(): Promise<void> {
    await registerWorker(this.options.workerId, this.options.concurrency);
    this.heartbeatTimer = setInterval(() => {
      heartbeat(this.options.workerId, this.inFlight.size).catch((err) =>
        console.error("[worker] heartbeat failed:", err)
      );
    }, config.heartbeatIntervalMs);
    await heartbeat(this.options.workerId, 0);
    this.polling = setInterval(() => {
      this.pollOnce().catch((err) => console.error("[worker] pollOnce failed:", err));
    }, this.options.pollIntervalMs);
    await this.pollOnce();
  }

  async shutdown(timeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 20000), secondaryTimeoutMs = 5000): Promise<void> {
    this.stopping = true;
    if (this.polling) {
      clearInterval(this.polling);
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }

    await markWorkerDraining(this.options.workerId);

    // 1. Wait for natural completion within the grace period (timeoutMs)
    const allFinished = Promise.allSettled([...this.inFlight.values()].map(x => x.promise));
    
    let timedOut = false;
    const timeoutPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve();
      }, timeoutMs);
    });

    await Promise.race([allFinished, timeoutPromise]);

    // 2. If grace period exceeded, trigger aborts on remaining controllers
    if (timedOut && this.inFlight.size > 0) {
      console.log(`Grace period of ${timeoutMs}ms exceeded. Aborting remaining ${this.inFlight.size} jobs.`);
      for (const { controller } of this.inFlight.values()) {
        controller.abort();
      }

      // 3. Hard secondary timeout to wait for DB failure writes to settle
      const allAbortedFinished = Promise.allSettled([...this.inFlight.values()].map(x => x.promise));
      let secondaryTimedOut = false;
      const secondaryTimeoutPromise = new Promise<void>((resolve) => {
        setTimeout(() => {
          secondaryTimedOut = true;
          resolve();
        }, secondaryTimeoutMs);
      });

      await Promise.race([allAbortedFinished, secondaryTimeoutPromise]);

      if (secondaryTimedOut && this.inFlight.size > 0) {
        console.error(`Secondary timeout of ${secondaryTimeoutMs}ms exceeded. Forcing exit despite remaining jobs.`);
      }
    }

    await deregisterWorker(this.options.workerId);
  }

  async pollOnce(): Promise<void> {
    if (this.stopping || this.inFlight.size >= this.options.concurrency) {
      return;
    }

    const queueIds = await pool.query<{ id: string }>("SELECT id FROM queues WHERE paused = false ORDER BY created_at ASC");
    for (const queue of queueIds.rows) {
      if (this.stopping || this.inFlight.size >= this.options.concurrency) {
        return;
      }

      const job = await claimNextJob(queue.id, this.options.workerId);
      if (!job) {
        continue;
      }

      console.log(`[worker:${this.options.workerId}] claimed job ${job.id} execution ${job.execution_id}`);
      const controller = new AbortController();
      const execution = this.execute(job, controller.signal).finally(() => {
        this.inFlight.delete(job.execution_id);
      });
      this.inFlight.set(job.execution_id, { promise: execution, controller });
    }
  }

  private async execute(job: ClaimedJob, signal: AbortSignal): Promise<void> {
    try {
      if (await hasCompletedIdempotencyKey(job.idempotency_key)) {
        console.log(`[worker:${this.options.workerId}] skipped idempotent job ${job.id}`);
        await skipJobAsIdempotent(job.id, job.execution_id);
        return;
      }

      await markJobRunning(job.id, job.execution_id);
      console.log(`[worker:${this.options.workerId}] running job ${job.id}`);
      const result = await callWebhook(job.webhook_url, job.payload, this.options.webhookTimeoutMs, signal);
      if (result.ok) {
        await completeJob(job.id, job.execution_id, result.status, result.body);
        console.log(`[worker:${this.options.workerId}] completed job ${job.id}`);
      } else {
        await failJob(job.id, job.execution_id, `Webhook returned HTTP ${result.status}`, result.status, result.body);
        console.log(`[worker:${this.options.workerId}] failed job ${job.id} with HTTP ${result.status}`);
      }
    } catch (error) {
      const message = error instanceof Error && error.name === "AbortError"
        ? `Webhook timed out after ${this.options.webhookTimeoutMs}ms`
        : (error instanceof Error ? error.message : "Unknown worker error");
      await failJob(job.id, job.execution_id, message);
      console.error(`[worker:${this.options.workerId}] failed job ${job.id}: ${message}`);
    }
  }
}

export async function callWebhook(webhookUrl: string, payload: unknown, timeoutMs: number, parentSignal?: AbortSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const onAbort = () => controller.abort();
  if (parentSignal) {
    parentSignal.addEventListener("abort", onAbort);
    if (parentSignal.aborted) {
      controller.abort();
    }
  }

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const body = await response.text();
    return { ok: response.status >= 200 && response.status < 300, status: response.status, body };
  } finally {
    clearTimeout(timeout);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onAbort);
    }
  }
}
