/**
 * Zod validators for every write the API accepts.
 *
 * Rules of the road:
 *
 * - **Strict objects** — unknown keys are rejected, so a typo'd field fails
 *   loudly instead of being silently dropped.
 * - **Trimmed, non-empty strings** — `"   "` is rejected, not stored.
 * - **Finite, bounded numbers** — `NaN`, `Infinity`, negatives, non-integers
 *   where integers are required, and absurd magnitudes are all rejected.
 * - **Cross-field checks** run in `superRefine` and attach a `path`, so the
 *   client can highlight the exact input that is wrong.
 *
 * Create schemas carry defaults; update schemas are the same field schemas
 * wrapped in `.optional()` **without** defaults (`.partial()` on a schema with
 * defaults would re-inject them, silently overwriting fields the client never
 * sent) and reject an empty object.
 *
 * Fields the server derives are deliberately absent from the inputs:
 * `ownerId`/`ownerName`/`ownerEmail` come from the session, booking rate
 * snapshots and `totalAmount`/`totalHours` are computed from the studio and
 * the time window, and `rating`/`totalReviews` are aggregates.
 */

import { z } from "zod";

import {
  BOOKING_STATUSES,
  STUDIO_CATEGORIES,
  type BookingStatus,
  type StudioCategory,
} from "./enums.js";
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT, paginationQuerySchema } from "./api.js";

/** `HH:mm` in 24-hour time (e.g. `09:30`, `23:59`). */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Error code/message shorthands kept here so wording is consistent. */
const MSG = {
  required: (field: string) => `${field} is required`,
  empty: (field: string) => `${field} must not be empty`,
  tooShort: (field: string, n: number) => `${field} must be at least ${n} characters`,
  tooLong: (field: string, n: number) => `${field} must be ${n} characters or fewer`,
  notNumber: (field: string) => `${field} must be a number`,
  notInt: (field: string) => `${field} must be a whole number`,
  positive: (field: string) => `${field} must be greater than 0`,
  nonNegative: (field: string) => `${field} must be 0 or greater`,
} as const;

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

/**
 * Opaque resource id (MongoDB ObjectId hex, UUID, or similar). Deliberately
 * permissive about format — the server, not the client, proves existence —
 * but bounded so junk cannot be echoed into queries or logs.
 */
export const idSchema = z
  .string()
  .trim()
  .min(1, MSG.required("id"))
  .max(64, MSG.tooLong("id", 64))
  .regex(/^[A-Za-z0-9_-]+$/, "id contains invalid characters");

export type IdParam = { id: string };

/** Path-parameter object for single-resource routes (`/api/studios/:id`). */
export const idParamSchema = z.object({ id: idSchema }).strict();

/* ------------------------------------------------------------------ */
/* Location                                                            */
/* ------------------------------------------------------------------ */

const locationSchema = z
  .object({
    address: z.string().trim().min(1, MSG.empty("address")).max(200, MSG.tooLong("address", 200)),
    city: z.string().trim().min(1, MSG.empty("city")).max(100, MSG.tooLong("city", 100)),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/, "country must be a 2-letter ISO code")
      .max(2, "country must be a 2-letter ISO code"),
    postalCode: z
      .string()
      .trim()
      .min(1, MSG.empty("postalCode"))
      .max(20, MSG.tooLong("postalCode", 20))
      .optional(),
    coordinates: z
      .object({
        lat: z
          .number(MSG.notNumber("latitude"))
          .finite("latitude must be a finite number")
          .min(-90, "latitude must be -90 or greater")
          .max(90, "latitude must be 90 or less"),
        lng: z
          .number(MSG.notNumber("longitude"))
          .finite("longitude must be a finite number")
          .min(-180, "longitude must be -180 or greater")
          .max(180, "longitude must be 180 or less"),
      })
      .strict()
      .optional(),
  })
  .strict();

/* ------------------------------------------------------------------ */
/* Studio create / update                                              */
/* ------------------------------------------------------------------ */

/**
 * A stored image reference: an absolute http(s) URL or a root-relative path
 * served by the app/CDN. Rejects `javascript:`, `data:` and other schemes so a
 * listing can never inject executable content into `<img src>`.
 */
const imageRefField = z
  .string()
  .trim()
  .min(1, MSG.empty("image"))
  .max(500, MSG.tooLong("image", 500))
  .refine(
    (value) => /^https?:\/\/[^\s]+$/i.test(value) || value.startsWith("/"),
    "image must be an http(s) URL or a path starting with /",
  );

const titleField = z
  .string()
  .trim()
  .min(3, MSG.tooShort("title", 3))
  .max(120, MSG.tooLong("title", 120));

const categoryField = z.enum(STUDIO_CATEGORIES, {
  message: `category must be one of: ${STUDIO_CATEGORIES.join(", ")}`,
});

const hourlyRateField = z
  .number(MSG.notNumber("hourlyRate"))
  .finite("hourlyRate must be a finite number")
  .positive(MSG.positive("hourlyRate"))
  .max(100_000, "hourlyRate must be 100000 or less");

const securityDepositField = z
  .number(MSG.notNumber("securityDeposit"))
  .finite("securityDeposit must be a finite number")
  .min(0, MSG.nonNegative("securityDeposit"))
  .max(1_000_000, "securityDeposit must be 1000000 or less");

const maxCapacityField = z
  .number(MSG.notNumber("maxCapacity"))
  .int(MSG.notInt("maxCapacity"))
  .min(1, "maxCapacity must be 1 or greater")
  .max(10_000, "maxCapacity must be 10000 or less");

const overviewField = z
  .string()
  .trim()
  .min(1, MSG.empty("overview"))
  .max(5_000, MSG.tooLong("overview", 5000));

const galleryField = z
  .array(imageRefField)
  .max(30, "gallery must have 30 images or fewer");

const amenitiesField = z
  .array(
    z
      .string()
      .trim()
      .min(1, MSG.empty("amenity"))
      .max(100, MSG.tooLong("amenity", 100)),
  )
  .max(50, "amenities must have 50 entries or fewer");

/**
 * Input for `POST /api/studios`. All listing fields are required except the
 * image references, gallery and amenities (which default to empty).
 */
export const createStudioSchema = z
  .object({
    title: titleField,
    category: categoryField,
    hourlyRate: hourlyRateField,
    securityDeposit: securityDepositField,
    maxCapacity: maxCapacityField,
    location: locationSchema,
    imageUrl: imageRefField.optional(),
    gallery: galleryField.default([]),
    amenities: amenitiesField.default([]),
    overview: overviewField,
  })
  .strict();

/**
 * Input for `PATCH /api/studios/:id`. Same field rules as create, every field
 * optional, **no defaults** — an absent key means "leave unchanged". An empty
 * body is rejected so a no-op PATCH cannot succeed silently.
 */
export const updateStudioSchema = z
  .object({
    title: titleField.optional(),
    category: categoryField.optional(),
    hourlyRate: hourlyRateField.optional(),
    securityDeposit: securityDepositField.optional(),
    maxCapacity: maxCapacityField.optional(),
    location: locationSchema.optional(),
    imageUrl: imageRefField.optional(),
    gallery: galleryField.optional(),
    amenities: amenitiesField.optional(),
    overview: overviewField.optional(),
    /** Owners can hide/reactivate a listing without deleting its booking history. */
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "at least one field must be provided to update",
    path: [],
  });

export type CreateStudioInput = z.output<typeof createStudioSchema>;
export type UpdateStudioInput = z.output<typeof updateStudioSchema>;

/* ------------------------------------------------------------------ */
/* Booking create / status update                                      */
/* ------------------------------------------------------------------ */

const bookingDateField = z.iso.date("bookingDate must be a valid YYYY-MM-DD date");
const startTimeField = z
  .string()
  .trim()
  .regex(TIME_PATTERN, "startTime must be HH:mm in 24-hour time (00:00–23:59)");
const endTimeField = z
  .string()
  .trim()
  .regex(TIME_PATTERN, "endTime must be HH:mm in 24-hour time (00:00–23:59)");

/**
 * Input for `POST /api/bookings`.
 *
 * Only the *intent* is supplied: which studio, which date, what window. The
 * server derives everything else — guest identity from the session, host and
 * rate snapshots from the studio, `totalHours`/`totalAmount` from the window —
 * so a client can never price its own booking.
 *
 * Cross-field rule: `endTime` must be strictly after `startTime` on the same
 * date; a reversed or zero-length window is a `VALIDATION_ERROR` pointing at
 * `endTime`.
 */
export const createBookingSchema = z
  .object({
    studioId: idSchema,
    bookingDate: bookingDateField,
    startTime: startTimeField,
    endTime: endTimeField,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.endTime <= value.startTime) {
      ctx.addIssue({
        code: "custom",
        path: ["endTime"],
        message: "endTime must be after startTime",
      });
    }
  });

/**
 * Input for `PATCH /api/bookings/:id/status` — the only mutable field on a
 * booking. Whether the transition is *legal* from the current state is
 * checked server-side with `canTransition()` (it needs the stored status).
 */
export const updateBookingStatusSchema = z
  .object({
    status: z.enum(BOOKING_STATUSES, {
      message: `status must be one of: ${BOOKING_STATUSES.join(", ")}`,
    }),
  })
  .strict();

/**
 * Body of `POST /api/uploads/image`: a base64 data URL (validated again on the
 * server) plus an optional display name. Binary files are never stored in Mongo.
 */
export const uploadImageSchema = z
  .object({
    image: z.string().min(1, "image is required").max(8_000_000, "image is too large"),
    name: z.string().trim().max(100, MSG.tooLong("name", 100)).optional(),
  })
  .strict();

export type UploadImageInput = z.output<typeof uploadImageSchema>;

/** `GET /api/studios/:id/availability?date=YYYY-MM-DD` query. */
export const studioAvailabilityQuerySchema = z.object({
  date: z.iso.date("date must be a valid YYYY-MM-DD date"),
});

export type StudioAvailabilityQuery = z.output<typeof studioAvailabilityQuerySchema>;

export type CreateBookingInput = z.output<typeof createBookingSchema>;
export type UpdateBookingStatusInput = z.output<typeof updateBookingStatusSchema>;

/* ------------------------------------------------------------------ */
/* Review / wishlist                                                   */
/* ------------------------------------------------------------------ */

const reviewFields = {
  rating: z
    .number(MSG.notNumber("rating"))
    .int(MSG.notInt("rating"))
    .min(1, "rating must be 1 or greater")
    .max(5, "rating must be 5 or less"),
  comment: z
    .string()
    .trim()
    .max(2_000, MSG.tooLong("comment", 2000))
    .optional(),
};

function refineReviewComment(
  value: { comment?: string },
  ctx: z.RefinementCtx,
): void {
  if (value.comment !== undefined && value.comment.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["comment"],
      message: "comment must not be empty — omit it instead",
    });
  }
}

/** Rating/comment only (the studio comes from the URL path). */
export const reviewInputSchema = z
  .object(reviewFields)
  .strict()
  .superRefine(refineReviewComment);

export type ReviewInput = z.output<typeof reviewInputSchema>;

/** Input for `POST /api/reviews`. `guestId`/`studioId` linkage is proven server-side. */
export const createReviewSchema = z
  .object({ studioId: idSchema, ...reviewFields })
  .strict()
  .superRefine(refineReviewComment);

/** Input for `POST /api/wishlist`. */
export const addToWishlistSchema = z
  .object({
    studioId: idSchema,
  })
  .strict();

export type CreateReviewInput = z.output<typeof createReviewSchema>;
export type AddToWishlistInput = z.output<typeof addToWishlistSchema>;

/* ------------------------------------------------------------------ */
/* List queries                                                        */
/* ------------------------------------------------------------------ */

/**
 * `GET /api/studios` query. Extends the shared pagination schema (which
 * coerces and defaults `page`/`limit`) with optional filters; every filter is
 * opt-in and validated, so `?category=nope` is a 400 rather than an
 * unfiltered list.
 */
/** Allowed ordering for `GET /api/studios`. */
export const STUDIO_SORT_OPTIONS = ["newest", "rate-asc", "rate-desc", "rating"] as const;
export type StudioSortOption = (typeof STUDIO_SORT_OPTIONS)[number];

/** Query-string numbers: an omitted or empty value means "no filter". */
function optionalQueryNumber(schema: z.ZodType<number>) {
  return z.preprocess(
    (value) => (value === "" || value === undefined || value === null ? undefined : value),
    schema.optional(),
  );
}

export const listStudiosQuerySchema = paginationQuerySchema
  .extend({
    category: categoryField.optional(),
    /** Free-text search over title/overview/city/country. */
    q: z.string().trim().min(1, MSG.empty("q")).max(100, MSG.tooLong("q", 100)).optional(),
    /** City or country name, matched case-insensitively. */
    location: z
      .string()
      .trim()
      .min(1, MSG.empty("location"))
      .max(100, MSG.tooLong("location", 100))
      .optional(),
    minRate: optionalQueryNumber(z.coerce.number().min(0, "minRate must be 0 or greater")),
    maxRate: optionalQueryNumber(z.coerce.number().min(0, "maxRate must be 0 or greater")),
    minCapacity: optionalQueryNumber(
      z.coerce.number().int("minCapacity must be a whole number").min(1, "minCapacity must be 1 or greater"),
    ),
    sort: z.enum(STUDIO_SORT_OPTIONS).default("newest"),
  })
  .superRefine((value, ctx) => {
    if (value.minRate !== undefined && value.maxRate !== undefined && value.minRate > value.maxRate) {
      ctx.addIssue({
        code: "custom",
        path: ["maxRate"],
        message: "maxRate must be greater than or equal to minRate",
      });
    }
  });

/** `GET /api/bookings/my` and `GET /api/host/bookings` query. */
export const bookingListQuerySchema = paginationQuerySchema.extend({
  status: z
    .enum(BOOKING_STATUSES, {
      message: `status must be one of: ${BOOKING_STATUSES.join(", ")}`,
    })
    .optional(),
});

export type BookingListQuery = z.output<typeof bookingListQuerySchema>;

/** `GET /api/bookings` query — filter by status and/or studio. */
export const listBookingsQuerySchema = paginationQuerySchema.extend({
  status: z
    .enum(BOOKING_STATUSES, {
      message: `status must be one of: ${BOOKING_STATUSES.join(", ")}`,
    })
    .optional(),
  studioId: idSchema.optional(),
  guestId: idSchema.optional(),
  hostId: idSchema.optional(),
});

/** `GET /api/reviews` query — filter by studio and/or author. */
export const listReviewsQuerySchema = paginationQuerySchema.extend({
  studioId: idSchema.optional(),
  guestId: idSchema.optional(),
});

export type ListStudiosQuery = z.output<typeof listStudiosQuerySchema>;
export type ListBookingsQuery = z.output<typeof listBookingsQuerySchema>;
export type ListReviewsQuery = z.output<typeof listReviewsQuerySchema>;

/* ------------------------------------------------------------------ */
/* Authentication                                                      */
/* ------------------------------------------------------------------ */

/** Default landing page after authentication when no safe destination was preserved. */
export const DEFAULT_AUTH_REDIRECT = "/account";

/**
 * Password policy (registration only — login accepts whatever was stored):
 * at least 6 characters, with at least one uppercase and one lowercase letter.
 *
 * The same schema is used by the client forms and by the Express API (and by
 * the Better Auth hook), so the rule cannot drift between the two.
 */
export const PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

export const passwordSchema = z
  .string(MSG.required("password"))
  .min(PASSWORD_MIN_LENGTH, MSG.tooShort("password", PASSWORD_MIN_LENGTH))
  .max(PASSWORD_MAX_LENGTH, MSG.tooLong("password", PASSWORD_MAX_LENGTH))
  .regex(/[a-z]/, "password must include a lowercase letter")
  .regex(/[A-Z]/, "password must include an uppercase letter");

const authEmailField = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, MSG.required("email"))
  .max(254, MSG.tooLong("email", 254))
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email must be a valid email address");

const authNameField = z
  .string()
  .trim()
  .min(1, MSG.required("name"))
  .max(120, MSG.tooLong("name", 120));

/** Empty string is accepted from the form and normalised to "not provided". */
const photoUrlField = z
  .string()
  .trim()
  .max(500, MSG.tooLong("photoUrl", 500))
  .refine(
    (value) => value === "" || /^https?:\/\/[^\s]+$/i.test(value),
    "photoUrl must be a valid http(s) URL",
  )
  .optional()
  .transform((value) => (value ? value : undefined));

/** Input for `POST /api/auth/register`. */
export const registerSchema = z
  .object({
    name: authNameField,
    email: authEmailField,
    photoUrl: photoUrlField,
    password: passwordSchema,
  })
  .strict();

export type RegisterInput = z.output<typeof registerSchema>;

/**
 * Input for `POST /api/auth/login`. No password policy here: an old/weak
 * password simply fails credential verification with a 401.
 */
export const loginSchema = z
  .object({
    email: authEmailField,
    password: z
      .string(MSG.required("password"))
      .min(1, MSG.required("password"))
      .max(PASSWORD_MAX_LENGTH, MSG.tooLong("password", PASSWORD_MAX_LENGTH)),
  })
  .strict();

export type LoginInput = z.output<typeof loginSchema>;

/**
 * Prevent open redirects on post-login / OAuth returns. Only a same-origin
 * absolute path is accepted (`/account`, `/studios?saved=1`); protocol-relative
 * (`//evil.example`), backslash tricks and absolute URLs fall back to the
 * default destination.
 */
export function safeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return DEFAULT_AUTH_REDIRECT;
  const value = raw.trim();
  if (value.length === 0 || value.length > 512) return DEFAULT_AUTH_REDIRECT;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return DEFAULT_AUTH_REDIRECT;
  }
  // Reject control characters and whitespace that could smuggle a new origin.
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || /\s/.test(char) || char === "\\") {
      return DEFAULT_AUTH_REDIRECT;
    }
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Re-exports: enum validators                                         */
/* ------------------------------------------------------------------ */

/**
 * Standalone enum validators, exported so route handlers (and the client)
 * validate a lone enum value with the exact same wording as the full schemas.
 */
export const studioCategorySchema = categoryField;
export const bookingStatusSchema = z.enum(BOOKING_STATUSES, {
  message: `status must be one of: ${BOOKING_STATUSES.join(", ")}`,
});

export type StudioCategoryInput = z.output<typeof studioCategorySchema>;
export type BookingStatusInput = z.output<typeof bookingStatusSchema>;

/* ------------------------------------------------------------------ */
/* Shared type aliases derived from the schemas                        */
/* ------------------------------------------------------------------ */

/** A category as accepted on the wire. */
export type StudioCategoryValue = StudioCategory;
/** A booking status as accepted on the wire. */
export type BookingStatusValue = BookingStatus;

/** Re-exported so consumers can type query-string state without importing zod. */
export type { PaginationQuery } from "./api.js";

/** Pagination defaults, re-exported for clients building query strings. */
export const PAGINATION_DEFAULTS = {
  page: DEFAULT_PAGE,
  limit: DEFAULT_LIMIT,
  maxLimit: MAX_LIMIT,
} as const;
