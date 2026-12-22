/**
 * Canonical enumerations for StudioSpace.
 *
 * This package (``) is the **single source of truth** for data
 * shapes: the Express API validates against these values and the Next.js client
 * renders from the very same constants, so the two can never drift apart.
 *
 * ## How to extend
 *
 * Adding a value is a one-line change here; API validation and client types pick
 * it up automatically on the next build. Never fork a copy of these lists into
 * `client/` or `server/`.
 */

/** Studio categories offered by the marketplace (canonical wire values). */
export const STUDIO_CATEGORIES = [
  "photography",
  "film",
  "audio",
  "post-production",
  "rehearsal",
  "event",
] as const;

export type StudioCategory = (typeof STUDIO_CATEGORIES)[number];

/**
 * Human-readable labels for each category. Kept in sync with `STUDIO_CATEGORIES`
 * by the `Record` type — omitting or misspelling a key is a compile error.
 */
export const STUDIO_CATEGORY_LABELS: Record<StudioCategory, string> = {
  photography: "Photo",
  film: "Film",
  audio: "Audio",
  "post-production": "Post",
  rehearsal: "Rehearsal",
  event: "Event",
};

/** Booking lifecycle states (canonical wire values — casing is significant). */
export const BOOKING_STATUSES = [
  "Pending",
  "Confirmed",
  "Completed",
  "Cancelled",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/**
 * Allowed booking status transitions. Route handlers must reject any transition
 * that is not listed here so the lifecycle cannot be rewound (e.g. a completed
 * booking can never go back to Pending).
 */
export const BOOKING_STATUS_TRANSITIONS: Record<
  BookingStatus,
  readonly BookingStatus[]
> = {
  Pending: ["Confirmed", "Cancelled"],
  Confirmed: ["Completed", "Cancelled"],
  Completed: [],
  Cancelled: [],
};

/** Whether a booking may move from `from` to `to`. */
export function canTransition(
  from: BookingStatus,
  to: BookingStatus,
): boolean {
  return BOOKING_STATUS_TRANSITIONS[from].includes(to);
}

/**
 * Machine-readable error codes returned in the `error.code` slot of every failed
 * API response. Paired with its HTTP status in {@link API_ERROR_STATUS}.
 */
export const API_ERROR_CODES = [
  "BAD_REQUEST",
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** The HTTP status each error code is served with. Exhaustive by construction. */
export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};
