import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { config } from "./core/config.js";
import authRoutes from "./routes/auth.js";
import projectRoutes from "./routes/projects.js";
import queueRoutes from "./routes/queues.js";
import jobRoutes from "./routes/jobs.js";
import batchRoutes from "./routes/batches.js";
import systemRoutes from "./routes/system.js";
import { errorHandler, notFound } from "./middleware/errors.js";

export function createApp() {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: config.frontendOrigin, credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(morgan("combined"));

  app.get("/health", (_req, res) => res.json({ ok: true }));
  // Sink endpoint for test jobs — worker POSTs webhook here; returns 200 so jobs complete.
  app.post("/webhook/test", (req, res) => {
    console.log("[webhook/test] received:", JSON.stringify(req.body).slice(0, 200));
    res.json({ received: true });
  });
  app.use("/auth", authRoutes);
  app.use("/projects", projectRoutes);
  app.use("/queues", queueRoutes);
  app.use("/jobs", jobRoutes);
  app.use("/batches", batchRoutes);
  app.use("/", systemRoutes);
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
