import type { Wishlist as WishlistWire } from "@studiospace/shared";
import { Schema, model, type ObjectId } from "mongoose";

/**
 * Saved studios per user.
 *
 * Indexes (justified):
 * - unique `{ userId: 1, studioId: 1 }` — the uniqueness invariant itself:
 *   a studio can be saved once per user (double-clicking "save" must not
 *   create duplicates), and the same index serves `GET /api/wishlist`.
 *   Uniqueness is enforced by the database, not by a read-then-write race
 *   in the route handler.
 *
 * `userId` is the authorization key; there is no email on this collection.
 */
export interface WishlistDoc {
  _id: ObjectId;
  /** Stable owner identity — authorization key. */
  userId: ObjectId;
  studioId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const wishlistSchema = new Schema<WishlistDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    studioId: { type: Schema.Types.ObjectId, required: true, ref: "Studio" },
  },
  { timestamps: true, collection: "wishlists" },
);

wishlistSchema.index({ userId: 1, studioId: 1 }, { unique: true });

export const Wishlist = model<WishlistDoc>("Wishlist", wishlistSchema, "wishlists");

/** Map a stored wishlist entry to the shared `Wishlist` wire shape. */
export function toWishlistWire(doc: WishlistDoc): WishlistWire {
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    studioId: doc.studioId.toString(),
    createdAt: doc.createdAt.toISOString(),
  };
}
