import { Router } from "express";

import type { AuthBundle } from "../auth";
import { createRequireAuth } from "../middleware/auth";
import { sendFailure, sendSuccess, sendValidationError } from "../middleware/respond";
import { validateBody } from "../middleware/validate";
import { toBookingWire } from "../models";
import { BookingError, createBooking } from "../services/booking-service";
import { createBookingSchema, type CreateBookingInput } from "../shared";

/**
 * Booking endpoints.
 *
 * `POST /api/bookings` accepts only the booking intent (studio/date/window).
 * Guest identity comes from the verified session and every price field is
 * derived server-side by {@link createBooking}.
 */
export function createBookingsRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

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
      if (error instanceof BookingError) {
        switch (error.code) {
          case "NOT_FOUND":
            sendFailure(res, "NOT_FOUND", error.message);
            return;
          case "CONFLICT":
            sendFailure(res, "CONFLICT", error.message);
            return;
          case "VALIDATION":
            sendValidationError(
              res,
              error.details ?? [{ path: "", message: error.message }],
              error.message,
            );
            return;
          case "BUSY":
            sendFailure(res, "SERVICE_UNAVAILABLE", error.message);
            return;
        }
      }
      next(error);
    }
  });

  return router;
}
