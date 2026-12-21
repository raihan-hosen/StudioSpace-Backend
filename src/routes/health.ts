import { Router } from "express";

import { databaseState } from "../config/db";

export const healthRouter = Router();

/**
 * Liveness/readiness probe for the API.
 * Always returns 200 as long as the process is up; `db` reports MongoDB state.
 */
healthRouter.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "studiospace-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    db: databaseState(),
  });
});
