import http from "node:http";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { createApp } from "./app.js";
import { config } from "./core/config.js";
import { closeRedis, ensureRedis, redisPub, redisSub } from "./core/redis.js";
import { closeDb } from "./core/db.js";

const app = createApp();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: config.frontendOrigin, credentials: true }
});

await ensureRedis();
io.adapter(createAdapter(redisPub, redisSub));
await redisSub.subscribe("scheduler.events");
redisSub.on("message", (_channel: string, message: string) => {
  io.emit("scheduler:event", JSON.parse(message));
});

server.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
});

async function shutdown() {
  server.close();
  await closeRedis();
  await closeDb();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
