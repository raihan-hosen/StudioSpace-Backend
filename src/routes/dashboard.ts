import { Router } from "express";
import { Types } from "mongoose";

import type { AuthBundle } from "../auth.js";
import { createRequireAuth } from "../middleware/auth.js";
import { sendFailure, sendSuccess } from "../middleware/respond.js";
import { Booking, Studio } from "../models/index.js";
import type {
  DashboardActivity,
  DashboardBookingCounts,
  DashboardSummary,
} from "../shared/index.js";

/**
 * Authenticated dashboard aggregation.
 *
 * Every query is scoped to the verified session user id (`req.auth.user.id`),
 * never to a body/query parameter, so one account can never read another
 * account's counts or activity.
 */

function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Counters for one side of the marketplace: guest bookings or hosted ones. */
async function bookingCounts(
  field: "guestId" | "hostId",
  userId: string,
  today: string,
): Promise<DashboardBookingCounts> {
  const [row] = await Booking.aggregate<DashboardBookingCounts>([
    { $match: { [field]: new Types.ObjectId(userId) } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        pending: { $sum: { $cond: [{ $eq: ["$status", "Pending"] }, 1, 0] } },
        confirmed: { $sum: { $cond: [{ $eq: ["$status", "Confirmed"] }, 1, 0] } },
        upcoming: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $in: ["$status", ["Pending", "Confirmed"]] },
                  { $gte: ["$bookingDate", today] },
                ],
              },
              1,
              0,
            ],
          },
        },
        completed: { $sum: { $cond: [{ $eq: ["$status", "Completed"] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ["$status", "Cancelled"] }, 1, 0] } },
      },
    },
    { $project: { _id: 0 } },
  ]);

  return row ?? { total: 0, pending: 0, confirmed: 0, upcoming: 0, completed: 0, cancelled: 0 };
}

export function createDashboardRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

  router.get("/dashboard/summary", requireAuth, async (req, res, next) => {
    try {
      const user = req.auth?.user;
      if (!user) {
        sendFailure(res, "UNAUTHORIZED", "Authentication required");
        return;
      }

      const today = todayIso();
      const [studioTotal, asGuest, asHost, guestRecent, hostRecent, studioRecent] =
        await Promise.all([
          Studio.countDocuments().where("ownerId").equals(user.id),
          bookingCounts("guestId", user.id, today),
          bookingCounts("hostId", user.id, today),
          Booking.find()
            .where("guestId")
            .equals(user.id)
            .sort({ createdAt: -1 })
            .limit(5)
            .lean(),
          Booking.find()
            .where("hostId")
            .equals(user.id)
            .sort({ createdAt: -1 })
            .limit(5)
            .lean(),
          Studio.find()
            .where("ownerId")
            .equals(user.id)
            .sort({ createdAt: -1 })
            .limit(3)
            .lean(),
        ]);

      const activity: (DashboardActivity & { sortAt: number })[] = [];

      for (const booking of guestRecent) {
        activity.push({
          id: `guest-${booking._id.toString()}`,
          kind: "booking-requested",
          title: `Requested ${booking.studioTitle}`,
          description: `${booking.bookingDate} · ${booking.startTime}–${booking.endTime}`,
          createdAt: booking.createdAt.toISOString(),
          href: "/my-bookings",
          status: booking.status,
          sortAt: booking.createdAt.getTime(),
        });
      }
      for (const booking of hostRecent) {
        activity.push({
          id: `host-${booking._id.toString()}`,
          kind: "booking-received",
          title: `Request for ${booking.studioTitle}`,
          description: `From ${booking.guestName} · ${booking.bookingDate} · ${booking.startTime}–${booking.endTime}`,
          createdAt: booking.createdAt.toISOString(),
          href: "/my-bookings",
          status: booking.status,
          sortAt: booking.createdAt.getTime(),
        });
      }
      for (const studio of studioRecent) {
        activity.push({
          id: `studio-${studio._id.toString()}`,
          kind: "studio-listed",
          title: `Listed ${studio.title}`,
          description: `${studio.location.city}, ${studio.location.country} · $${studio.hourlyRate}/hr`,
          createdAt: studio.createdAt.toISOString(),
          href: "/my-listings",
          sortAt: studio.createdAt.getTime(),
        });
      }

      const recentActivity: DashboardActivity[] = activity
        .sort((a, b) => b.sortAt - a.sortAt)
        .slice(0, 8)
        .map(({ sortAt: _sortAt, ...item }) => item);

      const summary: DashboardSummary = {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
          createdAt: user.createdAt,
        },
        isHost: studioTotal > 0 || asHost.total > 0,
        studios: { total: studioTotal },
        bookings: { asGuest, asHost },
        recentActivity,
      };

      sendSuccess(res, summary);
    } catch (error: unknown) {
      next(error);
    }
  });

  return router;
}
