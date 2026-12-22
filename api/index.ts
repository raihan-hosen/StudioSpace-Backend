import type { Express, Request, Response } from "express";

/**
 * Vercel serverless entry point for the Express API.
 *
 * Loading is deliberately defensive: a missing/invalid environment variable
 * (for example MONGODB_URI or BETTER_AUTH_SECRET) must not take the whole
 * function down with Vercel's opaque FUNCTION_INVOCATION_FAILED. Instead the
 * real error is logged and the caller gets a JSON 503 they can act on.
 */

let appPromise: Promise<Express> | null = null;

async function loadApp(): Promise<Express> {
  if (!appPromise) {
    appPromise = (async () => {
      const { connectDatabase } = await import("../src/config/db.js");
      try {
        await connectDatabase();
      } catch (error: unknown) {
        // Keep the API up: /api/health reports the DB state and auth routes
        // answer 503 until the connection is fixed.
        console.error(
          "[db] connection failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
      const { createApp } = await import("../src/app.js");
      return createApp();
    })();
  }
  return appPromise;
}

export default async function handler(req: Request, res: Response): Promise<void> {
  try {
    const app = await loadApp();
    app(req, res);
  } catch (error: unknown) {
    console.error("[api] failed to initialise:", error);
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "The API could not start. Check the server environment configuration.",
        },
        meta: { requestId: "startup" },
      }),
    );
  }
}
