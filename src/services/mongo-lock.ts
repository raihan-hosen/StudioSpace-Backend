import { randomUUID } from "node:crypto";

import mongoose from "mongoose";

/**
 * Short-lived distributed lock backed by a MongoDB collection.
 *
 * Used to serialize read-check-write sequences that MongoDB cannot express as
 * one atomic update (booking overlap checks, review aggregate rebuilds). Works
 * on standalone MongoDB, replica sets and Atlas.
 *
 * Prerequisites/failure behaviour:
 * - Locks expire after 15s, so a crashed holder cannot block forever.
 * - Contenders wait up to ~3s, then the caller gets `LockBusyError` (routes map
 *   it to 503).
 * - The TTL index only cleans up leftovers; acquisition also treats expired
 *   locks as free.
 */

interface LockDoc {
  _id: string;
  holder: string;
  expiresAt: Date;
}

const LOCK_TTL_MS = 15_000;
const LOCK_WAIT_MS = 3_000;
let lockIndexReady = false;

export class LockBusyError extends Error {
  readonly code = "BUSY";

  constructor(message = "Another request is in progress. Please try again.") {
    super(message);
    this.name = "LockBusyError";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function locks() {
  const db = mongoose.connection.db;
  if (!db) throw new LockBusyError("The database is not connected.");
  const collection = db.collection<LockDoc>("mongo_locks");
  if (!lockIndexReady) {
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    lockIndexReady = true;
  }
  return collection;
}

/** Run `work` while holding `key`; resolves to the work's result. */
export async function withMongoLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const collection = await locks();
  const holder = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    const now = new Date();
    try {
      const claimed = await collection.findOneAndUpdate(
        { _id: key, expiresAt: { $lt: now } },
        { $set: { holder, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
        { upsert: true, returnDocument: "after" },
      );
      if (claimed) {
        try {
          return await work();
        } finally {
          await collection.deleteOne({ _id: key, holder });
        }
      }
    } catch (error: unknown) {
      // An unexpired lock exists: upsert collided on the unique _id. Retry.
      if ((error as { code?: number }).code !== 11000) throw error;
    }

    if (Date.now() >= deadline) throw new LockBusyError();
    await delay(20 + Math.floor(Math.random() * 40));
  }
}
