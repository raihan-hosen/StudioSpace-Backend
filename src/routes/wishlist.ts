import { Router } from "express";
import { Types, type QueryFilter } from "mongoose";

import type { AuthBundle } from "../auth.js";
import { createRequireAuth } from "../middleware/auth.js";
import { sendFailure, sendSuccess } from "../middleware/respond.js";
import { validateBody } from "../middleware/validate.js";
import { Studio, Wishlist, toPublicStudioWire, type StudioDoc, type WishlistDoc } from "../models/index.js";
import {
  addToWishlistSchema,
  type AddToWishlistInput,
  type SavedStudio,
} from "../shared/index.js";

/** Serialize one saved entry with its (active) studio, or null if unavailable. */
async function toSavedStudio(entry: WishlistDoc): Promise<SavedStudio> {
  const studio = await Studio.findById(entry.studioId).lean();
  return {
    id: entry._id.toString(),
    studioId: entry.studioId.toString(),
    createdAt: entry.createdAt.toISOString(),
    studio:
      studio && studio.isActive !== false
        ? toPublicStudioWire(studio as unknown as StudioDoc)
        : null,
  };
}

/**
 * Private wishlist for the signed-in user. Every query is scoped to the session
 * user id, and the unique `(userId, studioId)` index backs duplicate prevention.
 */
export function createWishlistRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

  router.get("/wishlist", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    try {
      const entries = await Wishlist.find()
        .where("userId")
        .equals(user.id)
        .sort({ createdAt: -1, _id: -1 })
        .lean();
      sendSuccess(
        res,
        await Promise.all(entries.map((entry) => toSavedStudio(entry as unknown as WishlistDoc))),
      );
    } catch (error: unknown) {
      next(error);
    }
  });

  router.post(
    "/wishlist",
    requireAuth,
    validateBody(addToWishlistSchema),
    async (req, res, next) => {
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      const { studioId } = req.body as AddToWishlistInput;
      try {
        const studio = await Studio.findById(studioId).lean();
        if (!studio || studio.isActive === false) {
          sendFailure(res, "NOT_FOUND", "Studio not found");
          return;
        }

        let entry = await Wishlist.findOne()
          .where("userId")
          .equals(user.id)
          .where("studioId")
          .equals(studioId)
          .lean();
        if (!entry) {
          try {
            const created = await Wishlist.create({
              userId: user.id,
              studioId,
            } as unknown as WishlistDoc);
            entry = created.toObject();
          } catch (error: unknown) {
            // Concurrent save: the unique index rejected the second insert.
            if ((error as { code?: number }).code !== 11000) throw error;
            entry = await Wishlist.findOne()
              .where("userId")
              .equals(user.id)
              .where("studioId")
              .equals(studioId)
              .lean();
          }
        }
        if (!entry) {
          sendFailure(res, "CONFLICT", "Could not save this studio");
          return;
        }
        sendSuccess(res, await toSavedStudio(entry as unknown as WishlistDoc), { status: 201 });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  router.delete("/wishlist/:studioId", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    const { studioId } = req.params;
    if (typeof studioId !== "string" || !Types.ObjectId.isValid(studioId)) {
      sendFailure(res, "NOT_FOUND", "Studio not found");
      return;
    }
    try {
      const result = await Wishlist.deleteOne({
        userId: user.id,
        studioId,
      } as QueryFilter<WishlistDoc>);
      sendSuccess(res, { studioId, removed: result.deletedCount > 0 });
    } catch (error: unknown) {
      next(error);
    }
  });

  return router;
}
