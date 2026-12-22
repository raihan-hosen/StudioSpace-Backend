import mongoose from "mongoose";

import { connectDatabase, databaseState, disconnectDatabase } from "../config/db.js";
import { Booking, Review, Studio, User, Wishlist } from "../models/index.js";

/**
 * One-off database bootstrap: `npm run db:init --workspace server`.
 *
 * MongoDB creates a database lazily on the first write, so this script simply
 * connects with the configured `MONGODB_URI` (which points at the StudioSpace
 * database), creates every collection the app uses and builds the Mongoose
 * indexes. Better Auth's own collections are created here too; its indexes are
 * added automatically the first time an auth endpoint runs.
 *
 * Idempotent: existing collections and indexes are left untouched.
 */

/** Collections owned by Better Auth (model names configured in auth.ts). */
const AUTH_COLLECTIONS = ["sessions", "accounts", "verifications"] as const;

async function ensureCollection(name: string): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");
  const exists = await db.listCollections({ name }, { nameOnly: true }).hasNext();
  if (!exists) {
    await db.createCollection(name);
    console.log(`[db] created collection "${name}"`);
  }
}

async function main(): Promise<void> {
  await connectDatabase();
  if (databaseState() !== "connected") {
    throw new Error(
      "Could not connect to MongoDB. Check MONGODB_URI (and that the Atlas user/password are correct).",
    );
  }

  const db = mongoose.connection.db;
  if (!db) throw new Error("Database is not connected");
  console.log(`[db] initialising database "${db.databaseName}"`);

  for (const model of [User, Studio, Booking, Review, Wishlist]) {
    await ensureCollection(model.collection.collectionName);
    await model.createIndexes();
  }
  for (const name of AUTH_COLLECTIONS) {
    await ensureCollection(name);
  }

  console.log(`[db] database "${db.databaseName}" is ready`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase();
  });
