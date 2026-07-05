import dotenv from "dotenv";

dotenv.config();

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? "dev-secret-change-me",
  databaseUrl: process.env.DATABASE_URL ?? "postgres://scheduler:scheduler@localhost:5432/scheduler",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  workerId: process.env.WORKER_ID ?? `worker-${process.env.HOSTNAME ?? process.pid}`,
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 4),
  heartbeatIntervalMs: Number(process.env.HEARTBEAT_INTERVAL_MS ?? 5000),
  workerStaleAfterMs: Number(process.env.WORKER_STALE_AFTER_MS ?? 15000),
  pollIntervalMs: Number(process.env.JOB_POLL_INTERVAL_MS ?? 750),
  webhookTimeoutMs: Number(process.env.WEBHOOK_TIMEOUT_MS ?? 5000),
  frontendOrigin: process.env.FRONTEND_ORIGIN ?? "http://localhost:5173"
};
