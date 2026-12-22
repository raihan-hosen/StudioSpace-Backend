import type { PublicReview, Review as ReviewWire } from "../shared/index.js";
import { Schema, model, type ObjectId } from "mongoose";

/**
 * Guest reviews of studios.
 *
 * `guestId` is the authorization key for editing/deleting a review;
 * `guestName` is denormalized display data. Writes to a review must also
 * update the parent studio's `rating`/`totalReviews` aggregates (done in the
 * review flow, not here).
 *
 * Indexes (justified):
 * - `{ studioId: 1, createdAt: -1 }` — the studio detail page lists a
 *   studio's reviews newest-first; without it every page view collscans.
 */
export interface ReviewDoc {
  _id: ObjectId;
  studioId: ObjectId;
  /** Stable author identity — authorization key. */
  guestId: ObjectId;
  /** Denormalized display name only. */
  guestName: string;
  rating: number;
  comment?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<ReviewDoc>(
  {
    studioId: { type: Schema.Types.ObjectId, required: true, ref: "Studio" },
    guestId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    guestName: { type: String, required: true, trim: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 2000 },
  },
  { timestamps: true, collection: "reviews" },
);

reviewSchema.index({ studioId: 1, createdAt: -1 });
// One review per user per studio (duplicate prevention is a DB invariant).
reviewSchema.index({ studioId: 1, guestId: 1 }, { unique: true });

export const Review = model<ReviewDoc>("Review", reviewSchema, "reviews");

/** Map a stored review to the shared `Review` wire shape. */
export function toReviewWire(doc: ReviewDoc): ReviewWire {
  return {
    id: doc._id.toString(),
    studioId: doc.studioId.toString(),
    guestId: doc.guestId.toString(),
    guestName: doc.guestName,
    rating: doc.rating,
    ...(doc.comment ? { comment: doc.comment } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** Public review shape: author id, studio id and internal timestamps removed. */
export function toPublicReviewWire(doc: ReviewDoc): PublicReview {
  return {
    id: doc._id.toString(),
    guestName: doc.guestName,
    rating: doc.rating,
    ...(doc.comment ? { comment: doc.comment } : {}),
    createdAt: doc.createdAt.toISOString(),
  };
}
