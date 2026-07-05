import { closeDb } from "../api/src/core/db.js";
import { closeRedis } from "../api/src/core/redis.js";

export function setup() {
  return async () => {
    await closeRedis();
    await closeDb();
  };
}
