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
  photography: "Photo Studio",
  film: "Film Stage",
  audio: "Podcast Lounge",
  "post-production": "Post Suite",
  rehearsal: "Music Suite",
  event: "Workshop",
};

/** Display metadata for a category, keyed by its canonical wire value. */
export interface StudioCategoryMeta {
  value: StudioCategory;
  label: string;
  description: string;
}

export const STUDIO_CATEGORY_META: Record<StudioCategory, StudioCategoryMeta> = {
  photography: {
    value: "photography",
    label: STUDIO_CATEGORY_LABELS.photography,
    description: "Daylight lofts, cyc walls and editorial sets.",
  },
  film: {
    value: "film",
    label: STUDIO_CATEGORY_LABELS.film,
    description: "Blackout stages, lighting grids and screening rooms.",
  },
  audio: {
    value: "audio",
    label: STUDIO_CATEGORY_LABELS.audio,
    description: "Quiet rooms built for interviews and voice work.",
  },
  "post-production": {
    value: "post-production",
    label: STUDIO_CATEGORY_LABELS["post-production"],
    description: "Edit bays, colour suites and finishing rooms.",
  },
  rehearsal: {
    value: "rehearsal",
    label: STUDIO_CATEGORY_LABELS.rehearsal,
    description: "Live rooms, backline and acoustically warm spaces.",
  },
  event: {
    value: "event",
    label: STUDIO_CATEGORY_LABELS.event,
    description: "Flexible spaces for set builds, talks and workshops.",
  },
};

/**
 * The five categories shown as tiles on the homepage (and in this order).
 * `post-production` stays available in the Explore filter but is not a tile.
 */
export const STUDIO_CATEGORY_CARDS = [
  STUDIO_CATEGORY_META.photography,
  STUDIO_CATEGORY_META.film,
  STUDIO_CATEGORY_META.audio,
  STUDIO_CATEGORY_META.rehearsal,
  STUDIO_CATEGORY_META.event,
] as const;

/** Daily operating window for bookings (24-hour `HH:mm`). */
export interface OperatingHours {
  open: string;
  close: string;
}

/**
 * Configured studio operating hours. One daily window for now; per-studio or
 * per-weekday hours would extend this shape without changing the booking rule.
 */
export const STUDIO_OPERATING_HOURS: OperatingHours = { open: "08:00", close: "22:00" };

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
