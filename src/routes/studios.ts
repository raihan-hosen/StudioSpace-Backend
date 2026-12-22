import {
  createStudioSchema,
  idParamSchema,
  updateStudioSchema,
  type CreateStudioInput,
  type UpdateStudioInput,
} from "@studiospace/shared";
import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";

import type { AuthBundle } from "../auth";
import { createRequireAuth, requireOwnership } from "../middleware/auth";
import { sendFailure, sendSuccess, sendValidationError } from "../middleware/respond";
import { validateBody } from "../middleware/validate";
import { Studio, toStudioWire, type StudioDoc } from "../models";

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

  return router;
}
