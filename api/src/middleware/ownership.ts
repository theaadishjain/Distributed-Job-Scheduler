import type { RequestHandler } from "express";
import { query } from "../core/db.js";
import { HttpError, asyncHandler } from "./errors.js";

type ResourceType = "project" | "queue" | "job" | "batch";

/**
 * Middleware that ensures a resource accessed by an ID parameter belongs to the authenticated context.
 */
export function requireOwnership(resourceType: ResourceType, idParamName = "id"): RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const id = req.params[idParamName];
    if (!id) {
      throw new HttpError(400, `Missing ${idParamName} parameter`);
    }

    let sql = "";
    let params: any[] = [];

    if (req.user) {
      const orgId = req.user.organizationId;
      switch (resourceType) {
        case "project": sql = "SELECT id FROM projects WHERE id = $1 AND organization_id = $2"; break;
        case "queue": sql = "SELECT q.id FROM queues q JOIN projects p ON p.id = q.project_id WHERE q.id = $1 AND p.organization_id = $2"; break;
        case "job": sql = "SELECT j.id FROM jobs j JOIN projects p ON p.id = j.project_id WHERE j.id = $1 AND p.organization_id = $2"; break;
        case "batch": sql = "SELECT b.id FROM batches b JOIN projects p ON p.id = b.project_id WHERE b.id = $1 AND p.organization_id = $2"; break;
      }
      params = [id, orgId];
    } else if (req.apiProject) {
      const projId = req.apiProject.id;
      switch (resourceType) {
        case "project": sql = "SELECT id FROM projects WHERE id = $1 AND id = $2"; break;
        case "queue": sql = "SELECT id FROM queues WHERE id = $1 AND project_id = $2"; break;
        case "job": sql = "SELECT id FROM jobs WHERE id = $1 AND project_id = $2"; break;
        case "batch": sql = "SELECT id FROM batches WHERE id = $1 AND project_id = $2"; break;
      }
      params = [id, projId];
    } else {
      throw new HttpError(401, "Unauthorized context");
    }

    const result = await query(sql, params);
    if (!result.rowCount) {
      throw new HttpError(404, `${resourceType.charAt(0).toUpperCase() + resourceType.slice(1)} not found`);
    }

    next();
  });
}

/**
 * Helper function for POST/PATCH bodies to ensure a projectId belongs to the authenticated context.
 */
export async function assertProjectOwnership(projectId: string, organizationId: string, apiProjectId?: string): Promise<void> {
  if (apiProjectId) {
    if (projectId !== apiProjectId) throw new HttpError(403, "Project ID does not match the API Key's project");
    return;
  }
  const project = await query("SELECT id FROM projects WHERE id = $1 AND organization_id = $2", [projectId, organizationId]);
  if (!project.rowCount) {
    throw new HttpError(403, "Project not found or does not belong to your organization");
  }
}

/**
 * Helper function for POST/PATCH bodies to ensure a queueId belongs to the authenticated context.
 */
export async function assertQueueOwnership(queueId: string, organizationId: string, apiProjectId?: string): Promise<void> {
  let sql = "";
  let params: any[] = [];
  if (apiProjectId) {
    sql = "SELECT id FROM queues WHERE id = $1 AND project_id = $2";
    params = [queueId, apiProjectId];
  } else {
    sql = "SELECT q.id FROM queues q JOIN projects p ON p.id = q.project_id WHERE q.id = $1 AND p.organization_id = $2";
    params = [queueId, organizationId];
  }
  const result = await query(sql, params);
  if (!result.rowCount) {
    throw new HttpError(403, "Queue not found or does not belong to your organization/project");
  }
}
