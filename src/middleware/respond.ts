import {
  API_ERROR_STATUS,
  buildPagination,
  type ApiErrorCode,
  type ApiErrorDetail,
  type PaginationMeta,
  type PaginationQuery,
} from "@studiospace/shared";
import type { Response } from "express";

import { getRequestId } from "./requestId";

/**
 * The two response envelopes from `@studiospace/shared`, as Express helpers.
 *
 * Every `/api/*` response goes through one of these, so the shape (and the
 * `X-Request-Id` header) is identical everywhere. See `docs/API.md`.
 */

/** `200`-family success: `{ data, meta }`. */
export function sendSuccess<T>(
  res: Response,
  data: T,
  options: { status?: number; pagination?: { query: PaginationQuery; total: number } } = {},
): void {
  const { status = 200, pagination } = options;
  res.status(status).json({
    data,
    meta: {
      requestId: getRequestId(res),
      ...(pagination ? { pagination: buildPagination(pagination.query, pagination.total) } : {}),
    },
  });
}

/**
 * Failure envelope: `{ error: { code, message, details? }, meta }`.
 * The HTTP status comes from {@link API_ERROR_STATUS} unless overridden
 * (e.g. a 409 served with a domain-specific code).
 */
export function sendFailure(
  res: Response,
  code: ApiErrorCode,
  message: string,
  options: { status?: number; details?: ApiErrorDetail[] } = {},
): void {
  const status = options.status ?? API_ERROR_STATUS[code];
  res.status(status).json({
    error: {
      code,
      message,
      ...(options.details && options.details.length > 0 ? { details: options.details } : {}),
    },
    meta: { requestId: getRequestId(res) },
  });
}

/** Convenience: a `VALIDATION_ERROR` with field-level `details`. */
export function sendValidationError(
  res: Response,
  details: ApiErrorDetail[],
  message = "Request validation failed",
): void {
  sendFailure(res, "VALIDATION_ERROR", message, { details });
}

/** Exported for tests and the error handler's type narrowing. */
export type { PaginationMeta };
