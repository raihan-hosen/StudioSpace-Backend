import { Router } from "express";
import { Types, type QueryFilter } from "mongoose";

import type { AuthBundle } from "../auth.js";
import { createRequireAuth } from "../middleware/auth.js";
import { sendFailure, sendSuccess, sendValidationError } from "../middleware/respond.js";
import { validateBody, validateQuery, validatedQuery } from "../middleware/validate.js";
import { Booking, toBookingWire, type BookingDoc } from "../models/index.js";
import { BookingError, createBooking, withBookingLock } from "../services/booking-service.js";
import {
  bookingListQuerySchema,
  createBookingSchema,
  type BookingListQuery,
  type CreateBookingInput,
} from "../shared/index.js";

/**
 * Booking lifecycle.
 *
 * Policy (documented once, enforced here):
 * - Guests may cancel **Pending** bookings they made. Confirmed bookings are a
 *   host decision in this flow, and Completed/Cancelled are terminal.
 * - Hosts (studio owners) may **confirm** or **reject** Pending requests for
 *   their studios. Rejection is stored as `Cancelled` with `cancelledBy: "host"`
 *   (there is no separate Rejected status).
 * - Every transition is an atomic conditional update on the expected status,
 *   so a guest cancel and a host confirm cannot both win.
 * - Confirmation takes the same per-studio/date lock as creation and re-checks
 *   overlap, so two Pending requests cannot be confirmed into one slot.
 */

function bookingId(req: { params: Record<string, string | string[]> }, res: Parameters<typeof sendFailure>[0]): string | null {
  const id = req.params.id;
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) {
    sendFailure(res, "NOT_FOUND", "Booking not found");
    return null;
  }
  return id;
}

function sendBookingError(res: Parameters<typeof sendFailure>[0], error: unknown): boolean {
  if (!(error instanceof BookingError)) return false;
  switch (error.code) {
    case "NOT_FOUND":
      sendFailure(res, "NOT_FOUND", error.message);
      return true;
    case "CONFLICT":
      sendFailure(res, "CONFLICT", error.message);
      return true;
    case "VALIDATION":
      sendValidationError(res, error.details ?? [{ path: "", message: error.message }], error.message);
      return true;
    case "BUSY":
      sendFailure(res, "SERVICE_UNAVAILABLE", error.message);
      return true;
  }
}

export function createBookingsRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

  /** Shared list handler; identity always comes from the session. */
  async function listBookings(
    field: "guestId" | "hostId",
    userId: string,
    query: BookingListQuery,
  ): Promise<{ docs: BookingDoc[]; total: number }> {
    const find = () => {
      const base = Booking.find().where(field).equals(userId);
      return query.status ? base.where("status").equals(query.status) : base;
    };
    const count = () => {
      const base = Booking.countDocuments().where(field).equals(userId);
      return query.status ? base.where("status").equals(query.status) : base;
    };
    const [docs, total] = await Promise.all([
      find()
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean(),
      count(),
    ]);
    return { docs: docs as unknown as BookingDoc[], total };
  }

  router.post("/bookings", requireAuth, validateBody(createBookingSchema), async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }

    try {
      const booking = await createBooking({
        guest: { id: user.id, email: user.email, name: user.name },
        input: req.body as CreateBookingInput,
      });
      sendSuccess(res, toBookingWire(booking), { status: 201 });
    } catch (error: unknown) {
      if (!sendBookingError(res, error)) next(error);
    }
  });

  /** Bookings made by the current guest. */
  router.get(
    "/bookings/my",
    requireAuth,
    validateQuery(bookingListQuerySchema),
    async (req, res, next) => {
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      try {
        const query = validatedQuery<BookingListQuery>(res);
        const { docs, total } = await listBookings("guestId", user.id, query);
        sendSuccess(res, docs.map((doc) => toBookingWire(doc)), {
          pagination: { query: { page: query.page, limit: query.limit }, total },
        });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Bookings received on studios owned by the current host. */
  router.get(
    "/host/bookings",
    requireAuth,
    validateQuery(bookingListQuerySchema),
    async (req, res, next) => {
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }
      try {
        const query = validatedQuery<BookingListQuery>(res);
        const { docs, total } = await listBookings("hostId", user.id, query);
        sendSuccess(res, docs.map((doc) => toBookingWire(doc)), {
          pagination: { query: { page: query.page, limit: query.limit }, total },
        });
      } catch (error: unknown) {
        next(error);
      }
    },
  );

  /** Guest cancels their own Pending booking. */
  router.patch("/bookings/:id/cancel", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    const id = bookingId(req, res);
    if (!id) return;

    try {
      const booking = await Booking.findById(id).lean();
      if (!booking) {
        sendFailure(res, "NOT_FOUND", "Booking not found");
        return;
      }
      if (booking.guestId.toString() !== user.id) {
        sendFailure(res, "FORBIDDEN", "You can only cancel your own bookings");
        return;
      }
      if (booking.status !== "Pending") {
        sendFailure(
          res,
          "CONFLICT",
          `Only Pending bookings can be cancelled by a guest (current status: ${booking.status}).`,
        );
        return;
      }

      const updated = await Booking.findOneAndUpdate(
        { _id: id, guestId: user.id, status: "Pending" } as QueryFilter<BookingDoc>,
        { $set: { status: "Cancelled", cancelledAt: new Date(), cancelledBy: "guest" } },
        { returnDocument: "after" },
      );
      if (!updated) {
        sendFailure(res, "CONFLICT", "This booking changed before your request completed. Reload and try again.");
        return;
      }
      sendSuccess(res, toBookingWire(updated.toObject() as BookingDoc));
    } catch (error: unknown) {
      next(error);
    }
  });

  /** Host confirms a Pending request after an atomic overlap re-check. */
  router.patch("/bookings/:id/confirm", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    const id = bookingId(req, res);
    if (!id) return;

    try {
      const booking = await Booking.findById(id).lean();
      if (!booking) {
        sendFailure(res, "NOT_FOUND", "Booking not found");
        return;
      }
      if (booking.hostId.toString() !== user.id) {
        sendFailure(res, "FORBIDDEN", "Only the studio owner can confirm this booking");
        return;
      }
      if (booking.status !== "Pending") {
        sendFailure(res, "CONFLICT", `Only Pending bookings can be confirmed (current status: ${booking.status}).`);
        return;
      }

      const updated = await withBookingLock(
        booking.studioId.toString(),
        booking.bookingDate,
        async () => {
          const current = await Booking.findById(id).lean();
          if (!current) throw new BookingError("NOT_FOUND", "Booking not found");
          if (current.status !== "Pending") {
            throw new BookingError("CONFLICT", `Only Pending bookings can be confirmed (current status: ${current.status}).`);
          }

          const [overlap] = await Booking.aggregate<{ startTime: string; endTime: string }>([
            {
              $match: {
                studioId: current.studioId,
                bookingDate: current.bookingDate,
                status: "Confirmed",
                _id: { $ne: current._id },
                startTime: { $lt: current.endTime },
                endTime: { $gt: current.startTime },
              },
            },
            { $limit: 1 },
            { $project: { startTime: 1, endTime: 1 } },
          ]);
          if (overlap) {
            throw new BookingError(
              "CONFLICT",
              `Another confirmed booking already covers that time (${overlap.startTime}–${overlap.endTime}).`,
            );
          }

          const doc = await Booking.findOneAndUpdate(
            { _id: id, status: "Pending" } as QueryFilter<BookingDoc>,
            { $set: { status: "Confirmed", confirmedAt: new Date() } },
            { returnDocument: "after" },
          );
          if (!doc) {
            throw new BookingError("CONFLICT", "This booking changed before your request completed. Reload and try again.");
          }
          return doc;
        },
      );

      sendSuccess(res, toBookingWire(updated.toObject() as BookingDoc));
    } catch (error: unknown) {
      if (!sendBookingError(res, error)) next(error);
    }
  });

  /** Host rejects a Pending request (stored as Cancelled, attributed to the host). */
  router.patch("/bookings/:id/reject", requireAuth, async (req, res, next) => {
    const user = req.auth?.user;
    if (!user) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    const id = bookingId(req, res);
    if (!id) return;

    try {
      const booking = await Booking.findById(id).lean();
      if (!booking) {
        sendFailure(res, "NOT_FOUND", "Booking not found");
        return;
      }
      if (booking.hostId.toString() !== user.id) {
        sendFailure(res, "FORBIDDEN", "Only the studio owner can reject this booking");
        return;
      }
      if (booking.status !== "Pending") {
        sendFailure(res, "CONFLICT", `Only Pending bookings can be rejected (current status: ${booking.status}).`);
        return;
      }

      const updated = await Booking.findOneAndUpdate(
        { _id: id, hostId: user.id, status: "Pending" } as QueryFilter<BookingDoc>,
        { $set: { status: "Cancelled", cancelledAt: new Date(), cancelledBy: "host" } },
        { returnDocument: "after" },
      );
      if (!updated) {
        sendFailure(res, "CONFLICT", "This booking changed before your request completed. Reload and try again.");
        return;
      }
      sendSuccess(res, toBookingWire(updated.toObject() as BookingDoc));
    } catch (error: unknown) {
      next(error);
    }
  });

  return router;
}
