import cors from "cors";
import express, { type Express } from "express";

import { env } from "./config/env";
import { healthRouter } from "./routes/health";

/** Build the Express app (kept separate from listening so tests can drive it directly). */
export function createApp(): Express {
  const app = express();

  app.use(express.json({ limit: "1mb" }));
  app.use(
    cors({
      origin: env.corsOrigins.length > 0 ? env.corsOrigins : true,
      credentials: true,
    }),
  );

  app.use("/api", healthRouter);

  // Unknown API route -> structured 404 (Express 5 async-safe).
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Central error handler — never leaks stack traces to clients.
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error("[api] unhandled error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    },
  );

  return app;
}
