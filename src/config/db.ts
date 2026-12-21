import mongoose from "mongoose";

import { env } from "./env";

/**
 * Connect to MongoDB. Never throws on failure at boot: the API stays up and
 * reports `db: "disconnected"` from /api/health so probes can observe it.
 */
export async function connectDatabase(): Promise<void> {
  if (!env.mongoUri) {
    console.warn("[db] MONGODB_URI not set — running without a database");
    return;
  }

  mongoose.connection.on("error", (error) => {
    console.error("[db] connection error:", error.message);
  });

  await mongoose.connect(env.mongoUri, {
    serverSelectionTimeoutMS: 5000,
  });
  console.log(`[db] connected to ${redactUri(env.mongoUri)}`);
}

/** Human-readable connection state for health checks. */
export function databaseState(): string {
  switch (mongoose.connection.readyState) {
    case 0:
      return "disconnected";
    case 1:
      return "connected";
    case 2:
      return "connecting";
    case 3:
      return "disconnecting";
    default:
      return "unknown";
  }
}

/** Strip credentials from a URI before logging it. */
function redactUri(uri: string): string {
  return uri.replace(/\/\/([^@/]+)@/, "//***@");
}
