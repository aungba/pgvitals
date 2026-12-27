import IORedis from "ioredis";
import { config } from "../config.js";

let connection: IORedis | null = null;

/** The Redis connection shared by BullMQ and the collectors. */
export function getRedis(): IORedis {
  // BullMQ requires maxRetriesPerRequest: null
  connection ??= new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
  return connection;
}

export async function closeRedis(): Promise<void> {
  const open = connection;
  connection = null;
  await open?.quit();
}
