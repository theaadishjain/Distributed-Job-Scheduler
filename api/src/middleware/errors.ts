import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError, type ZodSchema } from "zod";

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export const asyncHandler = (handler: RequestHandler): RequestHandler => {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
};

export function validateBody(schema: ZodSchema): RequestHandler {
  return (req, _res, next) => {
    try {
      req.body = schema.parse(req.body);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, "Route not found"));
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ZodError) {
    res.status(400).json({
      error: "ValidationError",
      details: error.errors.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
    });
    return;
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.name, message: error.message });
    return;
  }

  res.status(500).json({ error: "InternalServerError", message: error instanceof Error ? error.message : "Unknown error" });
};
