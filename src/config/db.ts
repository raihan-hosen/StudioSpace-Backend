import mongoose from "mongoose";

import { env } from "./env.js";

/**
 * MongoDB connection lifecycle.
 *
 * Guarantees:
 *
 * - **Reuse** — `connectDatabase()` memoizes its in-flight/settled promise, so
 *   calling it from several places (startup, tests, retries) never opens a
 *   second connection pool. If a first attempt *fails*, the memo is cleared so
 *   a later call can retry.
 * - **Startup validation** — in production a missing or malformed
 *   `MONGODB_URI` fails fast with a clear message; in development the same
 *   situation is a warning and the API keeps booting (ARCHITECTURE.md §4).
 * - **Non-blocking** — a failed connect rejects (callers log and continue);
 *   `/api/health` still answers with `db: "disconnected"`.
 * - **Graceful shutdown** — `disconnectDatabase()` drains the pool so
 *   in-flight writes finish before the process exits.
 * - **No credential leakage** — every log line goes through
 *   {@link redactUri} or {@link redactCredentials}; the raw URI is never
 *   printed, including inside driver error messages.
 */

/** In-flight or successfully settled connection. `null` = not started/failed. */
let connectPromise: Promise<void> | null = null;

/** The connection's `error` listener is attached once, not per attempt. */
let errorListenerAttached = false;

/** Whether `uri` looks like a MongoDB connection string (no credentials logged). */
export function isValidMongoUri(uri: string): boolean {
  if (!uri) return false;
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) return false;
  // Strip the scheme; what remains must be non-empty and contain a host.
  const rest = uri.replace(/^mongodb(\+srv)?:\/\//, "");
  const withoutCredentials = rest.replace(/^[^@/]*@/, "");
  return withoutCredentials.length > 0 && /^[A-Za-z0-9.[\]:-]/.test(withoutCredentials);
}

/**
 * Fail fast in production when the database cannot possibly work; warn and
 * continue in development so `npm run dev` works before `.env` is filled in.
 */
function assertMongoUriConfigured(): boolean {
  const uri = env.mongoUri;

  if (!uri) {
    if (env.nodeEnv === "production") {
      throw new Error(
        "[db] MONGODB_URI is required in production — refusing to start without a database",
      );
    }
    console.warn("[db] MONGODB_URI not set — running without a database");
    return false;
  }

  if (!isValidMongoUri(uri)) {
    if (env.nodeEnv === "production") {
      throw new Error(
        `[db] MONGODB_URI is malformed (expected mongodb:// or mongodb+srv://) — refusing to start`,
      );
    }
    console.warn("[db] MONGODB_URI is malformed — running without a database");
    return false;
  }

  return true;
}

/**
 * Connect to MongoDB. Never throws on failure at boot: the API stays up and
 * reports `db: "disconnected"` from /api/health so probes can observe it.
 *
 * Safe to call repeatedly — concurrent/repeat calls share one connection.
 */
export function connectDatabase(): Promise<void> {
  if (connectPromise) return connectPromise;
  if (mongoose.connection.readyState === 1) return Promise.resolve();

  if (!assertMongoUriConfigured()) {
    // Not memoized: a later call (after the env is fixed, or from a test)
    // must be able to try again. Re-warns only when someone calls again.
    return Promise.resolve();
  }

  connectPromise = (async () => {
    // Attach once — never `removeAllListeners()`, which could strip a handler
    // mongoose installed itself.
    if (!errorListenerAttached) {
      errorListenerAttached = true;
      mongoose.connection.on("error", (error: Error) => {
        console.error("[db] connection error:", redactCredentials(error.message));
      });
    }

    try {
      await mongoose.connect(env.mongoUri, {
        serverSelectionTimeoutMS: 5000,
        // Reuse one pool instead of leaking sockets across calls.
        maxPoolSize: 10,
        minPoolSize: 0,
      });
    } catch (error: unknown) {
      // Driver errors can embed the connection string — scrub before the
      // message reaches logs or the caller (index.ts logs it).
      const safe = redactCredentials(
        error instanceof Error ? error.message : String(error),
      );
      console.error(`[db] connection failed: ${safe}`);
      if (error instanceof Error) {
        // Mutate in place so the original error (type, code, stack) survives
        // without its credentials, then rethrow the very same object.
        error.message = safe;
        throw error;
      }
      // Non-Error throw (rare): rethrow its scrubbed form — same kind of
      // value, credentials removed, and no new error object to attach a cause to.
      throw safe;
    }

    console.log(`[db] connected to ${redactUri(env.mongoUri)}`);
  })();

  // Allow a retry after a failed attempt; keep the memo on success.
  connectPromise.catch(() => {
    connectPromise = null;
  });

  return connectPromise;
}

/**
 * Close the connection pool. Idempotent and safe to call when never connected.
 * Wired into the SIGINT/SIGTERM path in `src/index.ts`.
 */
export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) {
    connectPromise = null;
    return;
  }
  await mongoose.connection.close();
  connectPromise = null;
  console.log("[db] connection closed");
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

/**
 * Strip credentials from a URI before logging it.
 * `mongodb://user:pass@host/db` → `mongodb://***@host/db`.
 */
export function redactUri(uri: string): string {
  return uri.replace(/\/\/([^@/]+)@/, "//***@");
}

/**
 * Redact credentials anywhere they appear in arbitrary text (error messages,
 * stack fragments) — the driver sometimes echoes the full connection string,
 * and some errors name the authenticated user outside of it.
 */
export function redactCredentials(text: string): string {
  return text
    .replace(/\/\/([^@\s/"']+)@/g, "//***@")
    .replace(/\buser:\s*[^\s;,)]+/gi, "user: ***");
}
