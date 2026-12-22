import {
  BOOKING_STATUSES,
  type Booking as BookingWire,
  type BookingStatus,
} from "../shared/index.js";
import { Schema, model, type ObjectId } from "mongoose";

/**
 * Bookings.
 *
 * Identity rules mirror the rest of the contract: `guestId`/`hostId` are the
 * authorization keys; `guestEmail`/`guestName` are denormalized display data
 * only. `hourlyRate`, `securityDeposit` and `totalAmount` are **snapshots**
 * taken when the booking is created, so later edits to the studio's pricing
 * never rewrite history.
 *
 * Storage notes:
 * - `bookingDate` is a `YYYY-MM-DD` string, not a `Date`. ISO-8601 date
 *   strings compare and sort correctly as strings, so range filters
 *   (`$gte: "2026-12-01"`) work while the stored value is byte-identical to
 *   the wire value — no timezone conversion to get wrong.
 * - `startTime`/`endTime` are `HH:mm` 24-hour strings, same reasoning.
 *
 * Indexes (justified — each maps to a documented query):
 * - `{ studioId: 1, bookingDate: 1, status: 1 }` — the availability check
 *   ("does a non-cancelled booking already exist for this studio/date?") and
 *   `GET /api/bookings?studioId=…&status=…`. The column order matches the
 *   equality-first filter shape.
 */
export interface BookingDoc {
  _id: ObjectId;
  studioId: ObjectId;
  /** Denormalized for list views. */
  studioTitle: string;
  /** Stable guest identity — authorization key. */
  guestId: ObjectId;
  guestEmail: string;
  guestName: string;
  /** Stable host (studio owner) identity — authorization key. */
  hostId: ObjectId;
  /** `YYYY-MM-DD`. */
  bookingDate: string;
  /** `HH:mm`, 24-hour. */
  startTime: string;
  /** `HH:mm`, 24-hour; always > `startTime`. */
  endTime: string;
  totalHours: number;
  hourlyRate: number;
  securityDeposit: number;
  totalAmount: number;
  status: BookingStatus;
  confirmedAt?: Date | null;
  cancelledAt?: Date | null;
  cancelledBy?: "guest" | "host" | null;
  createdAt: Date;
  updatedAt: Date;
}

const bookingSchema = new Schema<BookingDoc>(
  {
    studioId: { type: Schema.Types.ObjectId, required: true, ref: "Studio" },
    studioTitle: { type: String, required: true, trim: true },
    guestId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    guestEmail: { type: String, required: true, trim: true, lowercase: true },
    guestName: { type: String, required: true, trim: true },
    hostId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    bookingDate: {
      type: String,
      required: true,
      match: [/^\d{4}-\d{2}-\d{2}$/, "bookingDate must be YYYY-MM-DD"],
    },
    startTime: {
      type: String,
      required: true,
      match: [/^([01]\d|2[0-3]):[0-5]\d$/, "startTime must be HH:mm"],
    },
    endTime: {
      type: String,
      required: true,
      match: [/^([01]\d|2[0-3]):[0-5]\d$/, "endTime must be HH:mm"],
    },
    totalHours: { type: Number, required: true, min: 0 },
    hourlyRate: { type: Number, required: true, min: 0 },
    securityDeposit: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    status: { type: String, required: true, enum: [...BOOKING_STATUSES], default: "Pending" },
    confirmedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String, enum: ["guest", "host"], default: null },
  },
  { timestamps: true, collection: "bookings" },
);

bookingSchema.index({ studioId: 1, bookingDate: 1, status: 1 });

export const Booking = model<BookingDoc>("Booking", bookingSchema, "bookings");

/** Map a stored booking to the shared `Booking` wire shape. */
export function toBookingWire(doc: BookingDoc): BookingWire {
  return {
    id: doc._id.toString(),
    studioId: doc.studioId.toString(),
    studioTitle: doc.studioTitle,
    guestId: doc.guestId.toString(),
    guestEmail: doc.guestEmail,
    guestName: doc.guestName,
    hostId: doc.hostId.toString(),
    bookingDate: doc.bookingDate,
    startTime: doc.startTime,
    endTime: doc.endTime,
    totalHours: doc.totalHours,
    hourlyRate: doc.hourlyRate,
    securityDeposit: doc.securityDeposit,
    totalAmount: doc.totalAmount,
    status: doc.status,
    ...(doc.confirmedAt ? { confirmedAt: doc.confirmedAt.toISOString() } : {}),
    ...(doc.cancelledAt ? { cancelledAt: doc.cancelledAt.toISOString() } : {}),
    ...(doc.cancelledBy ? { cancelledBy: doc.cancelledBy } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}
