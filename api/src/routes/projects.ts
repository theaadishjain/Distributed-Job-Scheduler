import { Router } from "express";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { query } from "../core/db.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler, validateBody } from "../middleware/errors.js";

const router = Router();
router.use(requireAuth);

const projectSchema = z.object({ name: z.string().min(1) });

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const projects = await query("SELECT id, name, created_at, updated_at FROM projects WHERE organization_id = $1 ORDER BY created_at DESC", [
      req.user!.organizationId
    ]);
    res.json({ data: projects.rows });
  })
);

router.post(
  "/",
  validateBody(projectSchema),
  asyncHandler(async (req, res) => {
    const apiKey = `sk_${randomBytes(24).toString("hex")}`;
    const apiKeyHash = createHash("sha256").update(apiKey).digest("hex");
    const project = await query(
      "INSERT INTO projects (organization_id, name, api_key_hash) VALUES ($1, $2, $3) RETURNING id, name, created_at",
      [req.user!.organizationId, req.body.name, apiKeyHash]
    );
    res.status(201).json({ data: project.rows[0], apiKey });
  })
);

export default router;
