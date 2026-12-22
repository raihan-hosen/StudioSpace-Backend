/**
 * Canonical entity types for StudioSpace.
 *
 * These are the *wire* shapes: what the API returns and what the client types
 * against. They are deliberately plain interfaces (no `Date`, no Mongoose
 * documents) so both ends share them without a runtime dependency.
 *
 * On the server, Mongoose documents are converted to these shapes before they
 * leave the route handler (`toJSON()`/explicit mapping in
 * `server/src/models/`). On the client they are the `data` slot of
 * {@link ApiSuccess}.
 *
 * IDs are stable opaque strings (MongoDB `ObjectId` hex, or any UUID the server
 * issues). **Email is display/index metadata only** — authorization always
 * keys off the id (`ownerId`, `guestId`, `hostId`), never the email address.
 */

import type { BookingStatus, StudioCategory } from "./enums.js";

/** Geographic location attached to a studio. */
export interface Location {
  /** Free-text street address, e.g. "123 Studio Lane". */
  address: string;
  /** City name — indexed for filtering. */
  city: string;
  /** ISO 3166-1 alpha-2 country code, e.g. "US". */
  country: string;
  /** Optional postal code. */
  postalCode?: string;
  /** Optional geographic coordinates. */
  coordinates?: {
    lat: number;
    lng: number;
  };
}

/**
 * A platform account. `id` is the authorization identity; `email` is kept for
 * display, login lookup and uniqueness only.
 */
export interface User {
  /** Stable, opaque account id. The only identity used for authz checks. */
  id: string;
  /** Login address — display/index/unique only, never an authz key. */
  email: string;
  /** Name shown in the UI. */
  name: string;
  /** Optional profile image URL (resolved against the image host). */
  avatarUrl?: string;
  createdAt: string;
  updatedAt: string;
}

/** A bookable studio listing. */
export interface Studio {
  /** Stable listing id — the authorization key for ownership. */
  id: string;
  title: string;
  category: StudioCategory;
  /** Price per hour in the smallest currency unit's decimal form (e.g. 45.5). */
  hourlyRate: number;
  /** Refundable deposit held for the booking. */
  securityDeposit: number;
  /** Maximum number of people allowed at once. */
  maxCapacity: number;
  location: Location;
  /** Primary cover image URL/path. */
  imageUrl?: string;
  /** Additional images, in display order. */
  gallery: string[];
  /** Free-form feature list, e.g. ["Wi-Fi", "Green screen"]. */
  amenities: string[];
  /** Long-form description shown on the listing page. */
  overview: string;
  /** Stable id of the owning user — the authorization key for edits. */
  ownerId: string;
  /** Denormalized owner email for display; not an authz key. */
  ownerEmail: string;
  /** Denormalized owner display name. */
  ownerName: string;
  /** Aggregate score, 0–5. `0` while there are no reviews. */
  rating: number;
  /** Number of reviews contributing to `rating`. */
  totalReviews: number;
  /**
   * Public visibility. Inactive listings stay in the owner's management view
   * but are excluded from Explore, featured, detail and booking endpoints.
   */
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * Public studio listing returned by unauthenticated browse endpoints.
 * Owner identity and contact fields are deliberately excluded.
 */
export type PublicStudio = Omit<Studio, "ownerId" | "ownerEmail" | "ownerName">;

/** Confirmed time window for a studio on one date. */
export interface BookedWindow {
  startTime: string;
  endTime: string;
}

/** Convenience availability payload for the booking form (not authoritative). */
export interface StudioAvailability {
  date: string;
  operatingHours: { open: string; close: string };
  /** Confirmed bookings only; pending requests never block a slot. */
  confirmed: BookedWindow[];
}

/** Safe, display-only host information. Never includes contact or account fields. */
export interface PublicStudioHost {
  /** Display name of the studio owner. */
  name: string;
  /** Optional profile image URL. */
  avatarUrl?: string;
}

/** Studio detail payload: public listing fields plus safe host display info. */
export type PublicStudioDetail = PublicStudio & {
  host: PublicStudioHost;
};

/** A review as shown publicly: author identity is reduced to a display name. */
export type PublicReview = Pick<
  Review,
  "id" | "guestName" | "rating" | "comment" | "createdAt"
>;

/** Booking counters for one side of a user's dashboard (guest or host). */
export interface DashboardBookingCounts {
  total: number;
  pending: number;
  confirmed: number;
  /** Pending or confirmed with a booking date today or later. */
  upcoming: number;
  completed: number;
  cancelled: number;
}

export type DashboardActivityKind =
  | "booking-requested"
  | "booking-received"
  | "studio-listed";

/** One recent dashboard event, already safe for the signed-in user. */
export interface DashboardActivity {
  id: string;
  kind: DashboardActivityKind;
  title: string;
  description: string;
  createdAt: string;
  href: string;
  /** Present for booking activity. */
  status?: BookingStatus;
}

/** Payload of `GET /api/dashboard/summary`, scoped to the current user. */
export interface DashboardSummary {
  user: {
    id: string;
    name: string;
    email: string;
    avatarUrl?: string;
    createdAt: string;
  };
  /** True when the user owns at least one studio or has received a booking. */
  isHost: boolean;
  studios: { total: number };
  bookings: {
    asGuest: DashboardBookingCounts;
    asHost: DashboardBookingCounts;
  };
  recentActivity: DashboardActivity[];
}

/** Whether the signed-in user can review a studio, and why not if not. */
export interface ReviewEligibility {
  eligible: boolean;
  /** Machine-readable reason: `ok`, `already-reviewed`, `no-completed-booking`. */
  reason: "ok" | "already-reviewed" | "no-completed-booking";
  /** Human explanation safe to show in the UI. */
  message: string;
  hasReview: boolean;
}

/** Result of creating a review: the public review plus refreshed aggregates. */
export interface CreateReviewResult {
  review: PublicReview;
  studio: { rating: number; totalReviews: number };
}

/** A saved studio entry returned by the wishlist API. */
export interface SavedStudio {
  id: string;
  studioId: string;
  createdAt: string;
  /** Null when the listing was removed or deactivated after being saved. */
  studio: PublicStudio | null;
}

/** A booking of a studio by a guest for one date/time window. */
export interface Booking {
  /** Stable booking id. */
  id: string;
  /** The studio being booked. */
  studioId: string;
  /** Denormalized studio title for list views. */
  studioTitle: string;
  /** Stable id of the guest — the authorization key for the guest. */
  guestId: string;
  /** Denormalized guest email for display; not an authz key. */
  guestEmail: string;
  /** Denormalized guest display name. */
  guestName: string;
  /** Stable id of the studio owner (host) — the authorization key for the host. */
  hostId: string;
  /** Calendar date of the booking, `YYYY-MM-DD`. */
  bookingDate: string;
  /** Start time, `HH:mm` (24-hour, local to the studio). */
  startTime: string;
  /** End time, `HH:mm` (24-hour, local to the studio); must be after `startTime`. */
  endTime: string;
  /** Duration in hours; derived from the time window. */
  totalHours: number;
  /** Hourly rate at the time of booking (snapshot, not the studio's current rate). */
  hourlyRate: number;
  /** Security deposit at the time of booking (snapshot). */
  securityDeposit: number;
  /** `totalHours * hourlyRate + securityDeposit`. */
  totalAmount: number;
  status: BookingStatus;
  /** Set when a host confirms the request. */
  confirmedAt?: string;
  /** Set when the guest cancels or the host rejects. */
  cancelledAt?: string;
  /** Who ended the booking; `host` also covers rejection. */
  cancelledBy?: "guest" | "host";
  createdAt: string;
  updatedAt: string;
}

/** A guest's review of a studio they booked. */
export interface Review {
  /** Stable review id. */
  id: string;
  /** The review's target studio. */
  studioId: string;
  /** Stable id of the author — the authorization key for edits/deletes. */
  guestId: string;
  /** Denormalized author display name. */
  guestName: string;
  /** Rating given, 1–5. */
  rating: number;
  /** Optional written feedback. */
  comment?: string;
  createdAt: string;
  updatedAt: string;
}

/** A guest's saved studio. `userId + studioId` is unique. */
export interface Wishlist {
  /** Stable wishlist entry id. */
  id: string;
  /** Stable id of the saving user — the authorization key. */
  userId: string;
  /** The saved studio. */
  studioId: string;
  createdAt: string;
}
