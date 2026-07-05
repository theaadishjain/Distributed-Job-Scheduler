import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { config } from "../core/config.js";
import { HttpError, asyncHandler } from "./errors.js";
import { query } from "../core/db.js";

export type AuthUser = {
  id: string;
  organizationId: string;
  email: string;
  role: string;
};

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
    apiProject?: { id: string; organizationId: string; };
  }
}

export const requireAuth: RequestHandler = asyncHandler(async (req, _res, next) => {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    next(new HttpError(401, "Missing bearer token"));
    return;
  }

  const token = header.slice("Bearer ".length);

  if (token.startsWith("sk_")) {
    const hash = createHash("sha256").update(token).digest("hex");
    const result = await query("SELECT id, organization_id FROM projects WHERE api_key_hash = $1", [hash]);
    if (result.rowCount) {
      req.apiProject = { id: result.rows[0].id, organizationId: result.rows[0].organization_id };
      next();
      return;
    }
    next(new HttpError(401, "Invalid API key"));
    return;
  }

  try {
    req.user = jwt.verify(token, config.jwtSecret) as AuthUser;
    next();
  } catch {
    next(new HttpError(401, "Invalid bearer token"));
  }
});

export function signToken(user: AuthUser): string {
  return jwt.sign(user, config.jwtSecret, { expiresIn: "12h" });
}
