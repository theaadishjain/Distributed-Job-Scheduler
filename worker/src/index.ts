import { config } from "../../api/src/core/config.js";
import { SchedulerWorker } from "./Worker.js";
import { startReaper } from "./reaper.js";

// Surface any missed promise rejections so they appear in logs and don't
// silently corrupt worker state (Node.js may otherwise emit just a warning).
process.on("unhandledRejection", (reason) => {
  console.error("[worker] Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[worker] Uncaught exception:", err);
  process.exit(1);
});

const worker = new SchedulerWorker({
  workerId: config.workerId,
  concurrency: config.workerConcurrency,
  pollIntervalMs: config.pollIntervalMs,
  webhookTimeoutMs: config.webhookTimeoutMs
});
const reaper = startReaper();

async function shutdown(signal: string) {
  console.log(`Received ${signal}; draining worker`);
  clearInterval(reaper);
  await worker.shutdown();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

worker.start().catch((error) => {
  console.error(error);
  process.exit(1);
});
