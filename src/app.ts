import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";

import { redactCredentials } from "./config/db";
import { env } from "./config/env";
import { sendFailure } from "./middleware/respond";
import { requestId } from "./middleware/requestId";
import { healthRouter } from "./routes/health";

/** Build the Express app (kept separate from listening so tests can drive it directly). */
export function createApp(): Express {
  const app = express();

  // First: every response (including 404s and thrown errors) carries a
  // request id in the header and the envelope.
  app.use(requestId);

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
    sendFailure(res, "NOT_FOUND", "The requested endpoint does not exist");
  });

  // Central error handler — never leaks stack traces to clients.
  app.use(errorHandler);

  return app;
}

/**
 * Central error handler. Exported so tests (and any future app assembly)
 * register the exact same behavior: body-parser failures map onto client
 * codes, everything else becomes a generic 500 with no stack trace.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  // If headers already went out (e.g. a stream died mid-response), the
  // envelope cannot be sent — delegate to Express's default handling.
  if (res.headersSent) {
    next(err);
    return;
  }

  const parsed = parseBodyParserError(err);
  if (parsed) {
    sendFailure(res, parsed.code, parsed.message, { status: parsed.status });
    return;
  }

  // Scrub before logging: a route handler could surface a driver error
  // whose message embeds the connection string.
  const message = redactCredentials(err instanceof Error ? err.message : String(err));
  console.error("[api] unhandled error:", message);
  sendFailure(res, "INTERNAL_ERROR", "Internal server error");
}

/**
 * `express.json()` reports malformed and oversized bodies by throwing an
 * error with a `type` field rather than calling us directly. Map those onto
 * client-facing codes instead of a generic 500.
 */
function parseBodyParserError(
  err: unknown,
): { code: "BAD_REQUEST" | "PAYLOAD_TOO_LARGE"; status: number; message: string } | null {
  if (typeof err !== "object" || err === null) return null;
  const type = (err as { type?: unknown }).type;
  if (type === "entity.parse.failed") {
    return { code: "BAD_REQUEST", status: 400, message: "Request body is not valid JSON" };
  }
  if (type === "entity.too.large") {
    return {
      code: "PAYLOAD_TOO_LARGE",
      status: 413,
      message: "Request body exceeds the 1mb limit",
    };
  }
  return null;
}
