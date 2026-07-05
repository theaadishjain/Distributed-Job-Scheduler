import type { RequestHandler } from "express";
import { redis } from "../core/redis.js";
import { HttpError } from "./errors.js";

const lua = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])
local bucket = redis.call('HMGET', key, 'tokens', 'updated_at')
local tokens = tonumber(bucket[1]) or capacity
local updated_at = tonumber(bucket[2]) or now
local delta = math.max(0, now - updated_at)
tokens = math.min(capacity, tokens + delta * refill)
if tokens < 1 then
  redis.call('HMSET', key, 'tokens', tokens, 'updated_at', now)
  redis.call('PEXPIRE', key, ttl)
  return {0, tokens}
end
tokens = tokens - 1
redis.call('HMSET', key, 'tokens', tokens, 'updated_at', now)
redis.call('PEXPIRE', key, ttl)
return {1, tokens}
`;

export function tokenBucket(limit: { capacity: number; refillPerSecond: number }): RequestHandler {
  return async (req, _res, next) => {
    try {
      const projectId = req.body?.projectId ?? req.query.projectId ?? "unknown";
      const key = `rate-limit:project:${projectId}`;
      const now = Date.now();
      const allowed = (await redis.eval(
        lua,
        1,
        key,
        limit.capacity,
        limit.refillPerSecond / 1000,
        now,
        60000
      )) as [number, number];

      if (Number(allowed[0]) !== 1) {
        next(new HttpError(429, "Rate limit exceeded"));
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
