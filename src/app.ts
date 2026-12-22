import { toNodeHandler } from "better-auth/node";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";

import { getAuthBundle, isGoogleConfigured, type AuthBundle } from "./auth.js";
import { redactCredentials } from "./config/db.js";
import { env } from "./config/env.js";
import { createRequireAuth } from "./middleware/auth.js";
import { createCsrfProtection } from "./middleware/csrf.js";
import { sendFailure } from "./middleware/respond.js";
import { requestId } from "./middleware/requestId.js";
import { createAuthRouter } from "./routes/auth.js";
import { createBookingsRouter } from "./routes/bookings.js";
import { createDashboardRouter } from "./routes/dashboard.js";
import { healthRouter } from "./routes/health.js";
import { createUploadsRouter } from "./routes/uploads.js";
import { createWishlistRouter } from "./routes/wishlist.js";
import { createStudiosRouter } from "./routes/studios.js";

export interface CreateAppOptions {
  /** Override auth (tests inject an in-memory Better Auth adapter). */
  auth?: AuthBundle;
  /** Exact browser origins allowed to send credentialed requests. */
  corsOrigins?: readonly string[];
}

function normalizeOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

/**
 * Defer constructing the default Better Auth instance until an auth endpoint
 * is actually hit, so `/api/health` and the rest of the API keep booting even
 * when MongoDB is down (ARCHITECTURE.md §4).
 */
function lazyAuthBundle(): AuthBundle {
  return {
    get auth() {
      return getAuthBundle().auth;
    },
    // Provider availability and redirect origins come straight from env: the
    // login page can render even when MongoDB (and therefore Better Auth) is down.
    get googleEnabled() {
      return isGoogleConfigured();
    },
    get clientUrl() {
      return env.clientUrl;
    },
    get usesMongoDatabase() {
      return getAuthBundle().usesMongoDatabase;
    },
  };
}

/** Build the Express app (kept separate from listening so tests can drive it directly). */
export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const authBundle = options.auth ?? lazyAuthBundle();
  const allowedOrigins = (options.corsOrigins ?? env.corsOrigins).map(normalizeOrigin);
  const allowedOriginSet = new Set(allowedOrigins);

  // First: every response (including 404s and thrown errors) carries a
  // request id in the header and the envelope.
  app.use(requestId);

  // Uploads carry a base64 image, so they get a larger parser than the rest of
  // the API. The global 1 MB parser below skips already-parsed bodies.
  app.use("/api/uploads", express.json({ limit: "8mb" }));
  app.use(express.json({ limit: "1mb" }));

  // Credentialed CORS: echo only exact configured origins, never "*".
  // Requests without an Origin header (curl, server-to-server, same-origin
  // GETs) are not CORS requests and pass through untouched.
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, allowedOriginSet.has(normalizeOrigin(origin)));
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "X-Request-Id"],
      maxAge: 600,
    }),
  );

  // CSRF guard for every state-changing /api request (Better Auth also applies
  // its own origin/Fetch-Metadata checks to the endpoints it serves).
  app.use("/api", createCsrfProtection([...allowedOrigins, env.betterAuthUrl]));

  app.use("/api", healthRouter);

  // Our auth facade (/providers, /register, /login, /me, /logout, /google).
  // Mounted before Better Auth's handler so these exact paths win.
  app.use("/api/auth", createAuthRouter(authBundle, [...allowedOrigins, env.betterAuthUrl]));

  // Better Auth's own endpoints: Google callback, native sign-in/up,
  // get-session, sign-out, etc. The Node handler is created on first use.
  let betterAuthHandler: ReturnType<typeof toNodeHandler> | null = null;
  app.all("/api/auth/*splat", (req, res, next) => {
    try {
      if (!betterAuthHandler) betterAuthHandler = toNodeHandler(authBundle.auth);
      betterAuthHandler(req, res);
    } catch (error) {
      next(error);
    }
  });

  // Protected domain mutations (each router attaches its own auth middleware).
  app.use("/api", createStudiosRouter(authBundle));
  app.use("/api", createBookingsRouter(authBundle));
  app.use("/api", createDashboardRouter(authBundle));
  app.use("/api", createUploadsRouter(authBundle));
  app.use("/api", createWishlistRouter(authBundle));

  // Secure-by-default: any non-auth API mutation that reaches the app without
  // a verified session is rejected with 401 before routing/feature handlers.
  const requireAuth = createRequireAuth(authBundle);
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      next();
      return;
    }
    requireAuth(req, res, next);
  });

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

  const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
  const code = (err as { code?: unknown } | null)?.code;
  if (statusCode === 503 || code === "SERVICE_UNAVAILABLE") {
    sendFailure(res, "SERVICE_UNAVAILABLE", "A required service is temporarily unavailable");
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
