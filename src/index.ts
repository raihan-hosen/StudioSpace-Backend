import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase, redactCredentials } from "./config/db.js";
import { env } from "./config/env.js";

/** Log-safe description of any thrown value (credentials scrubbed). */
function errorMessage(error: unknown): string {
  return redactCredentials(error instanceof Error ? error.message : String(error));
}

const app = createApp();

// Start the (non-blocking) DB connection before binding the port: a
// production misconfiguration throws synchronously here, so we exit before
// the API ever accepts a connection. The connection itself continues in the
// background — /api/health answers even if MongoDB is down (ARCHITECTURE.md §4).
let databaseStartup: Promise<void>;
try {
  databaseStartup = connectDatabase();
} catch (error: unknown) {
  console.error(errorMessage(error));
  process.exit(1);
}

const server = app.listen(env.port, () => {
  console.log(
    `[api] StudioSpace API listening on http://localhost:${env.port} (${env.nodeEnv})`,
  );
});

databaseStartup.catch((error: unknown) => {
  console.warn(`[db] continuing without database: ${errorMessage(error)}`);
});

/** Close the HTTP server first, then drain the DB pool, then exit. */
function shutdown(signal: string): void {
  console.log(`[api] received ${signal}, shutting down`);

  // Hard deadline: never hang forever on a stuck socket or pool.
  const forceExit = setTimeout(() => {
    console.warn("[api] shutdown timed out, forcing exit");
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  server.close(() => {
    disconnectDatabase()
      .catch((error: unknown) => {
        console.warn(`[db] error during shutdown: ${errorMessage(error)}`);
      })
      .finally(() => {
        clearTimeout(forceExit);
        process.exit(0);
      });
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
