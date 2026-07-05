import { Redis } from "ioredis";
import { config } from "./config.js";

export const redis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
export const redisPub = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
export const redisSub = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });

export async function ensureRedis(): Promise<void> {
  await Promise.all([
    redis.status === "wait" ? redis.connect() : Promise.resolve(),
    redisPub.status === "wait" ? redisPub.connect() : Promise.resolve(),
    redisSub.status === "wait" ? redisSub.connect() : Promise.resolve()
  ]);
}

export async function closeRedis(): Promise<void> {
  await Promise.allSettled([redis.quit(), redisPub.quit(), redisSub.quit()]);
}
