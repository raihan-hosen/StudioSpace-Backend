import type { Request, Response } from "express";

import { createApp } from "../src/app.js";
import { connectDatabase } from "../src/config/db.js";

/**
 * Vercel serverless entry point for the Express API.
 *
 * The connection is awaited per invocation (it is memoized, so warm instances
 * resolve immediately) so `/api/health` and auth never race the initial Atlas
 * handshake. A failed connection is logged but does not crash the function:
 * health reports the DB state and auth routes answer 503.
 */

const app = createApp();

export default async function handler(req: Request, res: Response): Promise<void> {
  try {
    await connectDatabase();
  } catch (error: unknown) {
    console.error(
      "[db] connection failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
  app(req, res);
}
