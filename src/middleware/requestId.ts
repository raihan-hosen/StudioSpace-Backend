import { randomUUID } from "node:crypto";

import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from "@studiospace/shared";
import type { NextFunction, Request, Response } from "express";

/**
 * Assign every request a correlation id.
 *
 * - Echoes a well-formed client-supplied `X-Request-Id` (so the browser can
 *   correlate its own logs with ours).
 * - Replaces anything else — too long, odd characters, oversized headers —
 *   with a generated UUID, so a hostile client cannot inject content into
 *   logs or other responses.
 * - Sets the id on the response header *before* any handler runs, so even
 *   404s and thrown errors carry it.
 */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(REQUEST_ID_HEADER);
  const id =
    incoming !== undefined && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();

  // Stash it for handlers and the error middleware.
  res.locals.requestId = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
}

/** The request id for the current response (set by {@link requestId}). */
export function getRequestId(res: Response): string {
  const id = res.locals.requestId;
  return typeof id === "string" ? id : "unknown";
}
