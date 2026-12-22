import { createApp } from "../src/app.js";
import { connectDatabase } from "../src/config/db.js";

/**
 * Vercel serverless entry point for the Express API.
 *
 * Static imports keep the function traceable by Vercel's bundler. Mongo
 * connection failures are logged but never crash the function: /api/health
 * reports the DB state and auth routes answer 503 until it is fixed.
 */

try {
  connectDatabase().catch((error: unknown) => {
    console.error(
      "[db] connection failed:",
      error instanceof Error ? error.message : String(error),
    );
  });
} catch (error: unknown) {
  // connectDatabase can throw synchronously in production for a missing or
  // malformed MONGODB_URI. Keep serving so the health probe can report it.
  console.error(
    "[db] connection failed:",
    error instanceof Error ? error.message : String(error),
  );
}

export default createApp();
