import { createApp } from "./app";
import { connectDatabase } from "./config/db";
import { env } from "./config/env";

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(
    `[api] StudioSpace API listening on http://localhost:${env.port} (${env.nodeEnv})`,
  );
});

// Database connection is intentionally non-blocking: the API answers /api/health
// even when MongoDB is unavailable.
connectDatabase().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[db] continuing without database: ${message}`);
});

function shutdown(signal: string): void {
  console.log(`[api] received ${signal}, shutting down`);
  server.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
