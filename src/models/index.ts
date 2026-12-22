/**
 * Mongoose models — the only place schemas live (ARCHITECTURE.md §4: no
 * schema-less ad-hoc writes from routes).
 *
 * Each file exports:
 * - the typed `…Doc` storage interface,
 * - the Mongoose model with its justified indexes (see file headers),
 * - `to…Wire()` mapping to the shared `` entity type —
 *   the boundary between MongoDB documents and API responses.
 *
 * Import models from here (`import { Studio } from "../models/index.js"`) so model
 * registration order stays deterministic.
 */

export { User, toUserWire, type UserDoc } from "./user.js";
export {
  Studio,
  toPublicStudioWire,
  toStudioWire,
  type StudioDoc,
  type StudioLocationDoc,
} from "./studio.js";
export { Booking, toBookingWire, type BookingDoc } from "./booking.js";
export { Review, toPublicReviewWire, toReviewWire, type ReviewDoc } from "./review.js";
export { Wishlist, toWishlistWire, type WishlistDoc } from "./wishlist.js";
