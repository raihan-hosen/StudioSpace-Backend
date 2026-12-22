import { z } from "zod";

import type { ApiErrorCode } from "./enums.js";

/**
 * Standard API envelope shapes.
 *
 * Every `/api/*` response is one of exactly two shapes, so clients can unwrap
 * blindly:
 *
 * ```jsonc
 * // success
 * { "data": <payload>, "meta": { "requestId": "…", "pagination": { … } } }
 *
 * // failure
 * { "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [ … ] },
 *   "meta": { "requestId": "…" } }
 * ```
 *
 * See `docs/API.md` for the full contract, status-code table and examples.
 */

/** 1-based pagination metadata attached to list responses. */
export interface PaginationMeta {
  /** Current page number, 1-based. */
  page: number;
  /** Page size actually applied (clamped to `MAX_LIMIT`). */
  limit: number;
  /** Total number of items across all pages. */
  total: number;
  /** `ceil(total / limit)`; `0` when there are no items. */
  totalPages: number;
  /** `page < totalPages`. */
  hasNext: boolean;
  /** `page > 1`. */
  hasPrev: boolean;
}

/** Envelope metadata present on *every* response. */
export interface ResponseMeta {
  /** Correlates a response with server logs; also echoed as `X-Request-Id`. */
  requestId: string;
  /** Only present on paginated list responses. */
  pagination?: PaginationMeta;
}

/** Successful response envelope. */
export interface ApiSuccess<T> {
  data: T;
  meta: ResponseMeta;
}

/** A single field-level validation problem. */
export interface ApiErrorDetail {
  /** Dotted path into the offending payload, e.g. `"location.city"` or `""` for the body root. */
  path: string;
  /** Human-readable explanation, safe to show to end users. */
  message: string;
}

/** The `error` slot of a failure envelope. */
export interface ApiErrorBody {
  /** Stable, machine-readable code — switch on this, not on `message`. */
  code: ApiErrorCode;
  /** Human-readable summary; safe to show to end users. */
  message: string;
  /** Field-level problems for `VALIDATION_ERROR`; absent for other codes. */
  details?: ApiErrorDetail[];
}

/** Failed response envelope. */
export interface ApiFailure {
  error: ApiErrorBody;
  meta: ResponseMeta;
}

/** Either envelope; discriminate on the presence of `error`. */
export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/** Type guard: the success branch of {@link ApiResponse}. */
export function isApiSuccess<T>(response: ApiResponse<T>): response is ApiSuccess<T> {
  return "data" in response;
}

/** Type guard: the failure branch of {@link ApiResponse}. */
export function isApiFailure<T>(response: ApiResponse<T>): response is ApiFailure {
  return "error" in response;
}

/** Payload of `GET /api/health` — the one endpoint that never requires auth. */
export interface HealthPayload {
  /** Always `"ok"` while the process is up (the HTTP status carries health). */
  status: string;
  service: string;
  /** ISO 8601 timestamp of the response. */
  timestamp: string;
  uptimeSeconds: number;
  /** MongoDB state: `connected` | `disconnected` | `connecting` | … */
  db: string;
}

/** Header carrying the request id in both directions. */
export const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * Accepted shape for a client-supplied request id. Anything else (too long, odd
 * characters) is discarded and replaced with a generated UUID so a hostile
 * client cannot inject content into logs.
 */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** Default `page` query parameter. */
export const DEFAULT_PAGE = 1;
/** Default `limit` query parameter. */
export const DEFAULT_LIMIT = 20;
/** Hard upper bound for `limit` — prevents `?limit=1000000`. */
export const MAX_LIMIT = 100;

/**
 * Validated pagination query (`?page=&limit=`). Values arrive as strings from
 * the query string and are coerced; junk, zero, negatives and oversized limits
 * are rejected with `VALIDATION_ERROR`.
 */
export const paginationQuerySchema = z.object({
  page: z.coerce
    .number("page must be a number")
    .int("page must be a whole number")
    .min(1, "page must be 1 or greater")
    .default(DEFAULT_PAGE),
  limit: z.coerce
    .number("limit must be a number")
    .int("limit must be a whole number")
    .min(1, "limit must be 1 or greater")
    .max(MAX_LIMIT, `limit must be ${MAX_LIMIT} or less`)
    .default(DEFAULT_LIMIT),
});

export type PaginationQuery = z.output<typeof paginationQuerySchema>;

/** Build the `meta.pagination` block for a list response. */
export function buildPagination(
  query: PaginationQuery,
  total: number,
): PaginationMeta {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const totalPages = Math.ceil(safeTotal / query.limit);
  return {
    page: query.page,
    limit: query.limit,
    total: safeTotal,
    totalPages,
    hasNext: query.page < totalPages,
    hasPrev: query.page > 1,
  };
}
