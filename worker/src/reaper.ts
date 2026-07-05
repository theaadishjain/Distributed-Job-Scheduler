import { config } from "../../api/src/core/config.js";
import { requeueStaleWorkers } from "./heartbeat.js";

export function startReaper(intervalMs = config.heartbeatIntervalMs): NodeJS.Timeout {
  return setInterval(() => {
    requeueStaleWorkers(config.workerStaleAfterMs).catch((err) =>
      console.error("[reaper] requeueStaleWorkers failed:", err)
    );
  }, intervalMs);
}
