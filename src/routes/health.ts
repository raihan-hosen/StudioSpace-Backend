import { Router } from "express";

import { databaseState } from "../config/db.js";
import { sendSuccess } from "../middleware/respond.js";

export const healthRouter = Router();

/**
 * Liveness/readiness probe for the API.
 * Always returns 200 as long as the process is up; `db` reports MongoDB state
 * (`"disconnected"` when the database is down — ARCHITECTURE.md §4).
 * Wrapped in the standard success envelope like every other endpoint.
 */
healthRouter.get("/health", (_req, res) => {
  sendSuccess(res, {
    status: "ok",
    service: "studiospace-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    db: databaseState(),
  });
});
