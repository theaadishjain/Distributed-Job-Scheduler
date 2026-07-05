import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { randomBytes, createHash } from "node:crypto";
import { query, transaction } from "../core/db.js";
import { asyncHandler, HttpError, validateBody } from "../middleware/errors.js";
import { signToken } from "../middleware/auth.js";

const router = Router();

const registerSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  password: z.string().min(8)
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

router.post(
  "/register",
  validateBody(registerSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof registerSchema>;
    const passwordHash = await bcrypt.hash(body.password, 10);
    
    // Check for duplicate email
    const existing = await query("SELECT id FROM users WHERE email = $1", [body.email]);
    if (existing.rowCount && existing.rowCount > 0) {
      throw new HttpError(409, "Email already in use");
    }

    const orgName = `${body.name}'s Organization`;
    const orgSlug = body.name.toLowerCase().replace(/[^a-z0-9-]/g, '-') + '-' + Math.random().toString(36).slice(2, 6);

    const user = await transaction(async (client) => {
      const org = await client.query<{ id: string }>(
        "INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id",
        [orgName, orgSlug]
      );
      const created = await client.query<{ id: string; organization_id: string; email: string; role: string }>(
        `
        INSERT INTO users (organization_id, email, password_hash, name, role)
        VALUES ($1, $2, $3, $4, 'owner')
        RETURNING id, organization_id, email, role
        `,
        [org.rows[0].id, body.email, passwordHash, body.name]
      );
      const apiKey = `sk_${randomBytes(24).toString("hex")}`;
      const apiKeyHash = createHash("sha256").update(apiKey).digest("hex");
      
      await client.query(
        "INSERT INTO projects (organization_id, name, api_key_hash) VALUES ($1, 'Default Project', $2)",
        [org.rows[0].id, apiKeyHash]
      );
      return created.rows[0];
    });

    const token = signToken({ id: user.id, organizationId: user.organization_id, email: user.email, role: user.role });
    res.status(201).json({ token, user });
  })
);

router.post(
  "/login",
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof loginSchema>;
    const user = await query<{ id: string; organization_id: string; email: string; role: string; password_hash: string }>(
      "SELECT id, organization_id, email, role, password_hash FROM users WHERE email = $1 LIMIT 1",
      [body.email]
    );

    if (!user.rowCount || !(await bcrypt.compare(body.password, user.rows[0].password_hash))) {
      throw new HttpError(401, "Invalid email or password");
    }

    const token = signToken({
      id: user.rows[0].id,
      organizationId: user.rows[0].organization_id,
      email: user.rows[0].email,
      role: user.rows[0].role
    });
    res.json({ token });
  })
);

export default router;
