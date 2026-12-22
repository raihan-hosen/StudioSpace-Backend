import { Types } from "mongoose";

import { Booking, Review, Studio } from "../models/index.js";
import type { ReviewEligibility } from "../shared/index.js";

import { withMongoLock } from "./mongo-lock.js";

/**
 * Review rules and aggregate maintenance.
 *
 * Eligibility: a user may review a studio only after a **Completed** booking
 * for it, and only once per studio. Both checks are server-side; the client
 * endpoint is informational only.
 */
export async function reviewEligibility(
  studioId: string,
  userId: string,
): Promise<ReviewEligibility> {
  const [completedBookings, existingReviews] = await Promise.all([
    Booking.countDocuments()
      .where("studioId")
      .equals(studioId)
      .where("guestId")
      .equals(userId)
      .where("status")
      .equals("Completed"),
    Review.countDocuments().where("studioId").equals(studioId).where("guestId").equals(userId),
  ]);

  if (existingReviews > 0) {
    return {
      eligible: false,
      reason: "already-reviewed",
      message: "You already reviewed this studio.",
      hasReview: true,
    };
  }
  if (completedBookings === 0) {
    return {
      eligible: false,
      reason: "no-completed-booking",
      message: "Only guests with a completed booking can review this studio.",
      hasReview: false,
    };
  }
  return {
    eligible: true,
    reason: "ok",
    message: "You can review this studio.",
    hasReview: false,
  };
}

/**
 * Rebuild `rating`/`totalReviews` from the reviews collection. Runs under a
 * per-studio lock so two concurrent review writes cannot leave a stale
 * aggregate behind (read-then-write is otherwise racy).
 */
export async function recalculateStudioRating(
  studioId: string,
): Promise<{ rating: number; totalReviews: number }> {
  return withMongoLock(`${studioId}:reviews`, async () => {
    const [aggregate] = await Review.aggregate<{ rating: number; totalReviews: number }>([
      { $match: { studioId: new Types.ObjectId(studioId) } },
      {
        $group: {
          _id: null,
          rating: { $avg: "$rating" },
          totalReviews: { $sum: 1 },
        },
      },
    ]);

    const rating = aggregate ? Math.round(aggregate.rating * 10) / 10 : 0;
    const totalReviews = aggregate?.totalReviews ?? 0;
    await Studio.findByIdAndUpdate(studioId, { $set: { rating, totalReviews } });
    return { rating, totalReviews };
  });
}
