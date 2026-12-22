import {
  createStudioSchema,
  idParamSchema,
  listStudiosQuerySchema,
  paginationQuerySchema,
  reviewInputSchema,
  STUDIO_CATEGORIES,
  STUDIO_CATEGORY_META,
  STUDIO_OPERATING_HOURS,
  studioAvailabilityQuerySchema,
  updateStudioSchema,
  type CreateStudioInput,
  type ListStudiosQuery,
  type PaginationQuery,
  type ReviewInput,
  type StudioAvailabilityQuery,
  type StudioSortOption,
  type UpdateStudioInput,
} from "../shared/index.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import { Types, type QueryFilter } from "mongoose";

import type { AuthBundle } from "../auth.js";
import { createRequireAuth, requireOwnership } from "../middleware/auth.js";
import { sendFailure, sendSuccess, sendValidationError } from "../middleware/respond.js";
import { validateBody, validateQuery, validatedQuery } from "../middleware/validate.js";
import {
  Booking,
  Review,
  Studio,
  User,
  toPublicReviewWire,
  toPublicStudioWire,
  toStudioWire,
  type ReviewDoc,
  type StudioDoc,
} from "../models/index.js";
import { confirmedWindows } from "../services/booking-service.js";
import { recalculateStudioRating, reviewEligibility } from "../services/review-service.js";

/** Stable sort orders for `GET /api/studios` (ties broken by `_id`). */
const STUDIO_SORTS: Record<StudioSortOption, Record<string, 1 | -1>> = {
  newest: { createdAt: -1, _id: -1 },
  "rate-asc": { hourlyRate: 1, _id: 1 },
  "rate-desc": { hourlyRate: -1, _id: -1 },
  rating: { rating: -1, totalReviews: -1, _id: -1 },
};

/**
 * Escape every regex metacharacter so user input is matched literally. This is
 * what keeps `?q=.*` (or a raw `$where`) from becoming a Mongo operator.
 */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Protected studio mutations (auth boundary demonstration).
 *
 * - `POST /api/studios` derives `ownerId` / `ownerName` / `ownerEmail` from
 *   the verified session — never from the request body.
 * - `PATCH /api/studios/:id` is owner-only: a signed-in non-owner gets
 *   `403 FORBIDDEN`, a missing studio gets `404 NOT_FOUND`.
 */
export function createStudiosRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

  function parseIdParam(req: Request, res: Response, next: NextFunction): void {
    const parsed = idParamSchema.safeParse(req.params);
    if (!parsed.success) {
      sendValidationError(
        res,
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join("."),
          message: issue.message,
        })),
      );
      return;
    }
    res.locals.studioId = parsed.data.id;
    next();
  }

  /**
   * Public featured list for the homepage.
   *
   * Selection rule: **newest listings first** (`createdAt` descending, `_id`
   * descending as a stable tie-breaker), capped at six. Review aggregates are
   * still sparse, so a "top rated" rule would mostly order by zero; switch to
   * `{ rating: -1, totalReviews: -1, createdAt: -1 }` once reviews are
   * meaningful. Fewer than six listings simply returns what exists (possibly
   * an empty array) with `200`.
   */
  router.get("/studios/featured", async (_req, res, next) => {
    try {
      const docs = await Studio.find()
        .where("isActive")
        .ne(false)
        .sort({ createdAt: -1, _id: -1 })
        .limit(6)
        .lean();
      sendSuccess(res, docs.map((doc) => toPublicStudioWire(doc as unknown as StudioDoc)));
    } catch (error: unknown) {
      next(error);
    }
  });

  /** Canonical category metadata (wire value, display label, description). */
  router.get("/studios/categories", (_req, res) => {
    sendSuccess(res, STUDIO_CATEGORIES.map((value) => STUDIO_CATEGORY_META[value]));
  });

  /**
   * Owner management list: every listing owned by the session user, including
   * inactive ones. Declared before `/studios/:id` so "mine" is never an id.
   */
  router.get("/studios/mine", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    try {
      const docs = await Studio.find()
        .where("ownerId")
        .equals(user.id)
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      sendSuccess(res, docs.map((doc) => toStudioWire(doc as unknown as StudioDoc)));
    } catch (error: unknown) {
      next(error);
    }
  });

  /**
   * Public studio discovery: `GET /api/studios`.
   *
   * Every filter is validated and typed by `listStudiosQuerySchema`; the
   * MongoDB filter is assembled only from those typed values (numbers, enum
   * members, escaped regexes) so no user-supplied operator can reach Mongo.
   *
   * Text search limitation: `q` is a case-insensitive substring match over
   * title/overview/city/country. It cannot use the `studio_search_text` index
   * because MongoDB `$text` matches whole stemmed words only ("north" would
   * miss "Northlight") and does not cover location fields. At marketplace
   * scale the escaped-regex scan is acceptable; move to `$text` or Atlas
   * Search when the collection grows.
   */
  router.get(
    "/studios",
    validateQuery(listStudiosQuerySchema),
    async (_req, res, next) => {
      try {
        const query = validatedQuery<ListStudiosQuery>(res);
        const { category, q, location, minRate, maxRate, minCapacity, sort, page, limit } = query;

        // Inactive (soft-deleted) listings never appear in public discovery.
        const filter: QueryFilter<StudioDoc> = { isActive: { $ne: false } };
        if (category) filter.category = category;
        if (minRate !== undefined || maxRate !== undefined) {
          filter.hourlyRate = {
            ...(minRate !== undefined ? { $gte: minRate } : {}),
            ...(maxRate !== undefined ? { $lte: maxRate } : {}),
          };
        }
        if (minCapacity !== undefined) filter.maxCapacity = { $gte: minCapacity };

        // `$and` lets text and location both contribute an `$or` clause.
        const conditions: QueryFilter<StudioDoc>[] = [];
        if (q) {
          const pattern = new RegExp(escapeRegex(q), "i");
          conditions.push({
            $or: [
              { title: pattern },
              { overview: pattern },
              { "location.city": pattern },
              { "location.country": pattern },
            ],
          });
        }
        if (location) {
          const pattern = new RegExp(escapeRegex(location), "i");
          conditions.push({ $or: [{ "location.city": pattern }, { "location.country": pattern }] });
        }
        if (conditions.length > 0) filter.$and = conditions;

        const [docs, total] = await Promise.all([
          Studio.find(filter)
            .sort(STUDIO_SORTS[sort])
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
          Studio.countDocuments(filter),
        ]);

        sendSuccess(
          res,
          docs.map((doc) => toPublicStudioWire(doc as unknown as StudioDoc)),
          { pagination: { query: { page, limit }, total } },
        );
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Invalid ObjectIds are indistinguishable from missing records: both 404. */
  function publicStudioId(req: Request, res: Response): string | null {
    const id = req.params.id;
    if (typeof id !== "string" || !Types.ObjectId.isValid(id)) {
      sendFailure(res, "NOT_FOUND", "Studio not found");
      return null;
    }
    return id;
  }

  /**
   * Public studio detail. Returns the same safe listing projection as the
   * browse endpoints plus display-only host info (name/avatar) — never the
   * owner's email, id or any account field.
   */
  router.get("/studios/:id", async (req, res, next) => {
    const id = publicStudioId(req, res);
    if (!id) return;
    try {
      const doc = await Studio.findById(id).lean();
      if (!doc || doc.isActive === false) {
        sendFailure(res, "NOT_FOUND", "Studio not found");
        return;
      }
      const owner = await User.findById(doc.ownerId).select("name avatarUrl").lean();
      sendSuccess(res, {
        ...toPublicStudioWire(doc as unknown as StudioDoc),
        host: {
          name: owner?.name ?? doc.ownerName,
          ...(owner?.avatarUrl ? { avatarUrl: owner.avatarUrl } : {}),
        },
      });
    } catch (error: unknown) {
      next(error);
    }
  });

  /**
   * Owner-only view of one listing (including inactive ones) used to prefill
   * the edit form. 404 for missing ids, 403 for someone else's record.
   */
  router.get("/studios/:id/manage", requireAuth, async (req, res, next) => {
    const id = publicStudioId(req, res);
    if (!id) return;
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    try {
      const doc = await Studio.findById(id).lean();
      if (!doc) {
        sendFailure(res, "NOT_FOUND", "Studio not found");
        return;
      }
      if (doc.ownerId.toString() !== user.id) {
        sendFailure(res, "FORBIDDEN", "You do not have permission to manage this studio");
        return;
      }
      sendSuccess(res, toStudioWire(doc as unknown as StudioDoc));
    } catch (error: unknown) {
      next(error);
    }
  });

  /** Paginated public reviews for one studio (newest first). */
  router.get(
    "/studios/:id/reviews",
    validateQuery(paginationQuerySchema),
    async (req, res, next) => {
      const id = publicStudioId(req, res);
      if (!id) return;
      const { page, limit } = validatedQuery<PaginationQuery>(res);
      try {
        const studio = await Studio.findById(id).select("_id isActive").lean();
        if (!studio || studio.isActive === false) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }
        const [docs, total] = await Promise.all([
          Review.find()
            .where("studioId")
            .equals(id)
            .sort({ createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
          Review.countDocuments().where("studioId").equals(id),
        ]);
        sendSuccess(
          res,
          docs.map((doc) => toPublicReviewWire(doc as unknown as ReviewDoc)),
          { pagination: { query: { page, limit }, total } },
        );
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Auth-only feedback for the review form (never trusted for enforcement). */
  router.get("/studios/:id/review-eligibility", requireAuth, async (req, res, next) => {
    const id = publicStudioId(req, res);
    if (!id) return;
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    try {
      const studio = await Studio.findById(id).select("_id isActive").lean();
      if (!studio || studio.isActive === false) {
        sendFailure(res, "NOT_FOUND", "Studio not found");
        return;
      }
      sendSuccess(res, await reviewEligibility(id, user.id));
    } catch (error: unknown) {
      next(error);
    }
  });

  /**
   * Create a review. Requires a Completed booking for this studio and allows
   * one review per user per studio (also enforced by a unique index).
   */
  router.post(
    "/studios/:id/reviews",
    requireAuth,
    validateBody(reviewInputSchema),
    async (req, res, next) => {
      const id = publicStudioId(req, res);
      if (!id) return;
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      try {
        const studio = await Studio.findById(id).select("_id isActive").lean();
        if (!studio || studio.isActive === false) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }
        const eligibility = await reviewEligibility(id, user.id);
        if (!eligibility.eligible) {
          sendFailure(
            res,
            eligibility.reason === "already-reviewed" ? "CONFLICT" : "FORBIDDEN",
            eligibility.message,
          );
          return;
        }

        const input = req.body as ReviewInput;
        let review: ReviewDoc;
        try {
          const created = await Review.create({
            studioId: id,
            guestId: user.id,
            guestName: user.name,
            rating: input.rating,
            ...(input.comment ? { comment: input.comment } : {}),
          } as unknown as ReviewDoc);
          review = created.toObject() as ReviewDoc;
        } catch (error: unknown) {
          if ((error as { code?: number }).code === 11000) {
            sendFailure(res, "CONFLICT", "You already reviewed this studio");
            return;
          }
          throw error;
        }

        const aggregate = await recalculateStudioRating(id);
        sendSuccess(
          res,
          { review: toPublicReviewWire(review), studio: aggregate },
          { status: 201 },
        );
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Edit your own review; aggregates are rebuilt afterwards. */
  router.patch(
    "/studios/:id/reviews/:reviewId",
    requireAuth,
    validateBody(reviewInputSchema),
    async (req, res, next) => {
      const id = publicStudioId(req, res);
      if (!id) return;
      const reviewId = req.params.reviewId;
      if (typeof reviewId !== "string" || !Types.ObjectId.isValid(reviewId)) {
        sendFailure(res, "NOT_FOUND", "Review not found");
        return;
      }
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      try {
        const review = await Review.findById(reviewId).lean();
        if (!review || review.studioId.toString() !== id) {
          sendFailure(res, "NOT_FOUND", "Review not found");
          return;
        }
        if (review.guestId.toString() !== user.id) {
          sendFailure(res, "FORBIDDEN", "You can only edit your own review");
          return;
        }
        const input = req.body as ReviewInput;
        const updated = await Review.findByIdAndUpdate(
          reviewId,
          {
            $set: {
              rating: input.rating,
              comment: input.comment ?? null,
            },
          },
          { returnDocument: "after", runValidators: true },
        );
        if (!updated) {
          sendFailure(res, "NOT_FOUND", "Review not found");
          return;
        }
        const aggregate = await recalculateStudioRating(id);
        sendSuccess(res, {
          review: toPublicReviewWire(updated.toObject() as ReviewDoc),
          studio: aggregate,
        });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Delete your own review; aggregates are rebuilt afterwards. */
  router.delete(
    "/studios/:id/reviews/:reviewId",
    requireAuth,
    async (req, res, next) => {
      const id = publicStudioId(req, res);
      if (!id) return;
      const reviewId = req.params.reviewId;
      if (typeof reviewId !== "string" || !Types.ObjectId.isValid(reviewId)) {
        sendFailure(res, "NOT_FOUND", "Review not found");
        return;
      }
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      try {
        const review = await Review.findById(reviewId).lean();
        if (!review || review.studioId.toString() !== id) {
          sendFailure(res, "NOT_FOUND", "Review not found");
          return;
        }
        if (review.guestId.toString() !== user.id) {
          sendFailure(res, "FORBIDDEN", "You can only delete your own review");
          return;
        }
        await Review.findByIdAndDelete(reviewId);
        const aggregate = await recalculateStudioRating(id);
        sendSuccess(res, { deleted: true, studio: aggregate });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /**
   * Availability convenience for the booking form: confirmed windows only.
   * The POST response remains authoritative (a window can be confirmed
   * between this check and the submit).
   */
  router.get(
    "/studios/:id/availability",
    validateQuery(studioAvailabilityQuerySchema),
    async (req, res, next) => {
      const id = publicStudioId(req, res);
      if (!id) return;
      const { date } = validatedQuery<StudioAvailabilityQuery>(res);
      try {
        const studio = await Studio.findById(id).select("_id isActive").lean();
        if (!studio || studio.isActive === false) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }
        sendSuccess(res, {
          date,
          operatingHours: STUDIO_OPERATING_HOURS,
          confirmed: await confirmedWindows(id, date),
        });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  router.post("/studios", requireAuth, validateBody(createStudioSchema), async (req, res, next) => {
    try {
      const input = req.body as CreateStudioInput;
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      const doc = await Studio.create({
        title: input.title,
        category: input.category,
        hourlyRate: input.hourlyRate,
        securityDeposit: input.securityDeposit,
        maxCapacity: input.maxCapacity,
        location: input.location,
        ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
        gallery: input.gallery,
        amenities: input.amenities,
        overview: input.overview,
        // Identity is always the verified session's user id — body fields are ignored.
        ownerId: new Types.ObjectId(user.id),
        ownerEmail: user.email,
        ownerName: user.name,
      } as unknown as StudioDoc);
      sendSuccess(res, toStudioWire(doc.toObject() as StudioDoc), { status: 201 });
    } catch (error: unknown) {
      next(error);
    }
  });

  router.patch(
    "/studios/:id",
    requireAuth,
    parseIdParam,
    requireOwnership(async (req) => {
      const id = req.params.id;
      if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return null;
      const studio = await Studio.findById(id).select("ownerId").lean();
      return studio ? studio.ownerId.toString() : null;
    }),
    validateBody(updateStudioSchema),
    async (req, res, next) => {
      try {
        const { id } = req.params;
        const input = req.body as UpdateStudioInput;
        if (typeof id !== "string" || !Types.ObjectId.isValid(id)) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }
        const doc = await Studio.findByIdAndUpdate(
          id,
          { $set: input },
          { returnDocument: "after", runValidators: true },
        );
        if (!doc) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }
        sendSuccess(res, toStudioWire(doc.toObject() as StudioDoc));
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /**
   * Delete policy (deliberate):
   *
   * - If the listing has future Pending or Confirmed bookings, it is **not
   *   hard-deleted**. It is marked inactive (`isActive: false`) so booking
   *   history and guest references stay valid, and it disappears from every
   *   public endpoint.
   * - Otherwise the document is hard-deleted.
   *
   * Owners can also hide/reactivate a listing directly with
   * `PATCH /api/studios/:id { isActive }`.
   */
  router.delete("/studios/:id", requireAuth, async (req, res, next) => {
    const id = publicStudioId(req, res);
    if (!id) return;
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    try {
      const studio = await Studio.findById(id).lean();
      if (!studio) {
        sendFailure(res, "NOT_FOUND", "Studio not found");
        return;
      }
      if (studio.ownerId.toString() !== user.id) {
        sendFailure(res, "FORBIDDEN", "You do not have permission to delete this studio");
        return;
      }

      const today = todayIso();
      const upcoming = await Booking.find()
        .where("studioId")
        .equals(id)
        .where("status")
        .in(["Pending", "Confirmed"])
        .select("bookingDate")
        .lean();
      const activeBookings = upcoming.filter((booking) => booking.bookingDate >= today).length;

      if (activeBookings > 0) {
        await Studio.findByIdAndUpdate(id, { $set: { isActive: false } });
        sendSuccess(res, {
          deleted: false,
          deactivated: true,
          activeBookings,
          message: `Listing hidden instead of deleted: ${activeBookings} upcoming booking(s) still reference it.`,
        });
        return;
      }

      await Studio.findByIdAndDelete(id);
      sendSuccess(res, {
        deleted: true,
        deactivated: false,
        activeBookings: 0,
        message: "Listing deleted.",
      });
    } catch (error: unknown) {
      next(error);
    }
  });

  return router;
}
