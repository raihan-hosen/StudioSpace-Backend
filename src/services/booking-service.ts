import { randomUUID } from "node:crypto";

import mongoose, { Types } from "mongoose";

import {
  STUDIO_OPERATING_HOURS,
  type ApiErrorDetail,
  type CreateBookingInput,
} from "../shared";
import { Booking, Studio, type BookingDoc } from "../models";

/**
 * Booking creation with server-side conflict prevention.
 *
 * ## Concurrency strategy
 *
 * A plain "query for overlaps, then insert" has a race: two requests can both
 * see no conflict and both insert. MongoDB standalone (local dev) has no
 * multi-document transactions, so this service serializes the check+insert per
 * `studioId + bookingDate` with a short-lived lock document in `booking_locks`:
 *
 * 1. Atomically claim the lock (`findOneAndUpdate` with an expired-at filter and
 *    upsert). A concurrent claimant hits the unique `_id` and retries.
 * 2. Re-read overlapping **Confirmed** bookings inside the lock.
 * 3. Insert the Pending booking.
 * 4. Release the lock in `finally`.
 *
 * Prerequisites / failure behaviour:
 * - The lock works on standalone MongoDB, replica sets and Atlas. A
 *   transaction-based version would additionally require a replica set
 *   (Atlas provides one; a standalone `mongod` does not).
 * - Locks expire after 15s, so a crashed process cannot block bookings forever.
 * - Waiting is capped (~3s); after that the API answers 503 SERVICE_UNAVAILABLE
 *   instead of queueing forever.
 * - Any flow that moves a booking to Confirmed MUST take the same lock first,
 *   otherwise it could bypass this check.
 *
 * ## Product rules
 * - Only `Confirmed` bookings block a time window. `Pending` requests never
 *   block availability (a host may accept one later; confirmation re-checks).
 * - Overlap is half-open: `requestedStart < existingEnd && requestedEnd > existingStart`.
 *   Adjacent slots (10:00–12:00 and 12:00–14:00) do not overlap.
 * - Prices are always derived from the stored studio rate/deposit, never from
 *   the request body.
 */

export type BookingErrorCode = "NOT_FOUND" | "CONFLICT" | "VALIDATION" | "BUSY";

export class BookingError extends Error {
  readonly code: BookingErrorCode;
  readonly details?: ApiErrorDetail[];

  constructor(code: BookingErrorCode, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.name = "BookingError";
    this.code = code;
    this.details = details;
  }
}

export interface CreateBookingRequest {
  guest: { id: string; email: string; name: string };
  input: CreateBookingInput;
}

interface BookingLockDoc {
  _id: string;
  holder: string;
  expiresAt: Date;
}

const LOCK_TTL_MS = 15_000;
const LOCK_WAIT_MS = 3_000;
let lockIndexReady = false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function lockCollection() {
  const db = mongoose.connection.db;
  if (!db) throw new BookingError("BUSY", "Booking is temporarily unavailable.");
  const collection = db.collection<BookingLockDoc>("booking_locks");
  if (!lockIndexReady) {
    // TTL cleanup only; acquisition also treats expired locks as free.
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    lockIndexReady = true;
  }
  return collection;
}

/** Acquire the per-studio/date lock; resolves to an idempotent release function. */
async function acquireBookingLock(key: string, holder: string): Promise<() => Promise<void>> {
  const collection = await lockCollection();
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    const now = new Date();
    try {
      const claimed = await collection.findOneAndUpdate(
        { _id: key, expiresAt: { $lt: now } },
        { $set: { holder, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
        { upsert: true, returnDocument: "after" },
      );
      if (claimed) {
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          await collection.deleteOne({ _id: key, holder });
        };
      }
    } catch (error: unknown) {
      // An unexpired lock exists: upsert collided on the unique _id. Retry.
      if ((error as { code?: number }).code !== 11000) throw error;
    }

    if (Date.now() >= deadline) {
      throw new BookingError(
        "BUSY",
        "Another booking request is in progress for this studio and date. Please try again.",
      );
    }
    await delay(20 + Math.floor(Math.random() * 40));
  }
}

/**
 * Run `work` while holding the per-studio/date booking lock. Every state
 * transition that can create a confirmed overlap (create, confirm) MUST use it.
 */
export async function withBookingLock<T>(
  studioId: string,
  bookingDate: string,
  work: () => Promise<T>,
): Promise<T> {
  const release = await acquireBookingLock(
    `${studioId}:${bookingDate}`,
    `${process.pid}:${randomUUID()}`,
  );
  try {
    return await work();
  } finally {
    await release();
  }
}

function toMinutes(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return hours * 60 + minutes;
}

function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface BookingPriceBreakdown {
  totalHours: number;
  hourlySubtotal: number;
  securityDeposit: number;
  totalAmount: number;
}

/** Display/response breakdown; the same numbers are what gets persisted. */
export function priceBooking(
  hourlyRate: number,
  securityDeposit: number,
  startTime: string,
  endTime: string,
): BookingPriceBreakdown {
  const totalHours = (toMinutes(endTime) - toMinutes(startTime)) / 60;
  const hourlySubtotal = roundMoney(totalHours * hourlyRate);
  return {
    totalHours,
    hourlySubtotal,
    securityDeposit,
    totalAmount: roundMoney(hourlySubtotal + securityDeposit),
  };
}

/** Validate the requested window against today and operating hours. */
function validateWindow(bookingDate: string, startTime: string, endTime: string): void {
  if (bookingDate < todayIso()) {
    throw new BookingError("VALIDATION", "bookingDate cannot be in the past", [
      { path: "bookingDate", message: "bookingDate cannot be in the past" },
    ]);
  }

  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  if (end <= start) {
    throw new BookingError("VALIDATION", "endTime must be after startTime", [
      { path: "endTime", message: "endTime must be after startTime" },
    ]);
  }

  const open = toMinutes(STUDIO_OPERATING_HOURS.open);
  const close = toMinutes(STUDIO_OPERATING_HOURS.close);
  if (start < open || end > close) {
    const message = `Bookings must be within operating hours ${STUDIO_OPERATING_HOURS.open}–${STUDIO_OPERATING_HOURS.close}`;
    throw new BookingError("VALIDATION", message, [{ path: "startTime", message }]);
  }
}

/**
 * Create a Pending booking for the verified guest.
 *
 * @throws {BookingError} `NOT_FOUND`, `VALIDATION`, `CONFLICT` or `BUSY`.
 */
export async function createBooking({
  guest,
  input,
}: CreateBookingRequest): Promise<BookingDoc> {
  if (!Types.ObjectId.isValid(input.studioId)) {
    throw new BookingError("NOT_FOUND", "Studio not found");
  }

  const studio = await Studio.findById(input.studioId).lean();
  // Inactive listings are treated exactly like deleted ones for the public.
  if (!studio || studio.isActive === false) {
    throw new BookingError("NOT_FOUND", "Studio not found");
  }

  validateWindow(input.bookingDate, input.startTime, input.endTime);
  const price = priceBooking(
    studio.hourlyRate,
    studio.securityDeposit,
    input.startTime,
    input.endTime,
  );

  return withBookingLock(studio._id.toString(), input.bookingDate, async () => {
    const conflict = await Booking.findOne({
      studioId: studio._id,
      bookingDate: input.bookingDate,
      status: "Confirmed",
      startTime: { $lt: input.endTime },
      endTime: { $gt: input.startTime },
    })
      .select("startTime endTime")
      .lean();

    if (conflict) {
      throw new BookingError(
        "CONFLICT",
        `That time overlaps a confirmed booking (${conflict.startTime}–${conflict.endTime}). Please choose another window.`,
      );
    }

    const doc = await Booking.create({
      studioId: studio._id,
      studioTitle: studio.title,
      guestId: new Types.ObjectId(guest.id),
      guestEmail: guest.email,
      guestName: guest.name,
      hostId: studio.ownerId,
      bookingDate: input.bookingDate,
      startTime: input.startTime,
      endTime: input.endTime,
      totalHours: price.totalHours,
      hourlyRate: studio.hourlyRate,
      securityDeposit: studio.securityDeposit,
      totalAmount: price.totalAmount,
      status: "Pending",
    } as unknown as BookingDoc);
    return doc.toObject() as BookingDoc;
  });
}

/** Confirmed windows for the availability convenience endpoint. */
export async function confirmedWindows(
  studioId: string,
  bookingDate: string,
): Promise<{ startTime: string; endTime: string }[]> {
  const docs = await Booking.find()
    .where("studioId")
    .equals(studioId)
    .where("bookingDate")
    .equals(bookingDate)
    .where("status")
    .equals("Confirmed")
    .sort({ startTime: 1, _id: 1 })
    .select("startTime endTime")
    .lean();
  return docs.map((doc) => ({ startTime: doc.startTime, endTime: doc.endTime }));
}
