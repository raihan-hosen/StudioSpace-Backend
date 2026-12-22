import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import mongoose, { Types } from "mongoose";

import { connectDatabase, databaseState, disconnectDatabase, isValidMongoUri } from "./config/db.js";
import { env } from "./config/env.js";
import { Booking, Studio, type BookingDoc, type StudioDoc } from "./models/index.js";
import {
  BookingError,
  createBooking,
  priceBooking,
  type CreateBookingRequest,
} from "./services/booking-service.js";

/**
 * Booking conflict-prevention tests against a real MongoDB.
 *
 * They use a dedicated `StudioSpace_test` database derived from MONGODB_URI and
 * skip automatically when no MongoDB is reachable, so `npm test` still works
 * without a database. Run locally with `mongod` up (or an Atlas URI).
 */

const DATE = "2030-01-15";
const OTHER_DATE = "2030-01-16";

let ready = false;

function testDbUri(uri: string): string {
  const [head, query] = uri.split("?");
  const schemeEnd = head.indexOf("://") + 3;
  const pathStart = head.indexOf("/", schemeEnd);
  const base = pathStart === -1 ? head : head.slice(0, pathStart);
  return `${base}/StudioSpace_test_bookings${query ? `?${query}` : ""}`;
}

const guest = {
  id: new Types.ObjectId().toString(),
  email: "guest@example.com",
  name: "Guest Tester",
};

before(async () => {
  if (!isValidMongoUri(env.mongoUri)) return;
  (env as { mongoUri: string }).mongoUri = testDbUri(env.mongoUri);
  try {
    await connectDatabase();
    ready = databaseState() === "connected";
    if (ready) await mongoose.connection.dropDatabase();
  } catch {
    ready = false;
  }
});

after(async () => {
  if (!ready) return;
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  if (!ready) return;
  await Booking.deleteMany({});
  await Studio.deleteMany({});
});

async function makeStudio(overrides: Partial<StudioDoc> = {}): Promise<StudioDoc> {
  const doc = await Studio.create({
    title: "Test Studio",
    category: "photography",
    hourlyRate: 100,
    securityDeposit: 250,
    maxCapacity: 20,
    location: { address: "1 Test St", city: "Austin", country: "US" },
    gallery: [],
    amenities: ["Cyc wall"],
    overview: "A test studio.",
    ownerId: new Types.ObjectId("000000000000000000000001"),
    ownerEmail: "owner@example.com",
    ownerName: "Owner",
    rating: 0,
    totalReviews: 0,
    ...overrides,
  } as unknown as StudioDoc);
  return doc.toObject() as StudioDoc;
}

type IdLike = string | { toString(): string };

async function seedBooking(
  studioId: IdLike,
  bookingDate: string,
  startTime: string,
  endTime: string,
  status: "Pending" | "Confirmed" = "Confirmed",
): Promise<void> {
  await Booking.create({
    studioId: new Types.ObjectId(studioId.toString()),
    studioTitle: "Test Studio",
    guestId: new Types.ObjectId(),
    guestEmail: "existing@example.com",
    guestName: "Existing Guest",
    hostId: new Types.ObjectId("000000000000000000000001"),
    bookingDate,
    startTime,
    endTime,
    totalHours: 1,
    hourlyRate: 100,
    securityDeposit: 250,
    totalAmount: 350,
    status,
  } as unknown as BookingDoc);
}

function request(
  studioId: IdLike,
  startTime: string,
  endTime: string,
  bookingDate = DATE,
): CreateBookingRequest {
  return {
    guest,
    input: { studioId: studioId.toString(), bookingDate, startTime, endTime },
  };
}

async function expectConflict(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof BookingError);
    assert.equal(error.code, "CONFLICT");
    return true;
  });
}

test("same-time collision is rejected", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "12:00");
  await expectConflict(createBooking(request(studio._id, "10:00", "12:00")));
});

test("partial overlap is rejected in both directions", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "12:00");
  await expectConflict(createBooking(request(studio._id, "11:00", "13:00")));
  await expectConflict(createBooking(request(studio._id, "09:00", "11:00")));
});

test("contained overlap is rejected", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "14:00");
  await expectConflict(createBooking(request(studio._id, "11:00", "12:00")));
  await expectConflict(createBooking(request(studio._id, "09:00", "15:00")));
});

test("adjacent slots are allowed", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "12:00");

  const after = await createBooking(request(studio._id, "12:00", "14:00"));
  const before = await createBooking(request(studio._id, "08:00", "10:00"));
  assert.equal(after.status, "Pending");
  assert.equal(before.status, "Pending");
});

test("pending bookings do not block a slot", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "12:00", "Pending");
  const booking = await createBooking(request(studio._id, "10:00", "12:00"));
  assert.equal(booking.status, "Pending");
});

test("different date or studio does not conflict", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  const otherStudio = await makeStudio({ title: "Other Studio" });
  await seedBooking(studio._id, DATE, "10:00", "12:00");

  const otherDate = await createBooking(request(studio._id, "10:00", "12:00", OTHER_DATE));
  const otherSpace = await createBooking(request(otherStudio._id, "10:00", "12:00"));
  assert.equal(otherDate.status, "Pending");
  assert.equal(otherSpace.status, "Pending");
});

test("price is derived from the stored studio rate and deposit", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio({ hourlyRate: 80, securityDeposit: 100 });
  const booking = await createBooking(request(studio._id, "10:00", "12:30"));
  assert.equal(booking.totalHours, 2.5);
  assert.equal(booking.hourlyRate, 80);
  assert.equal(booking.securityDeposit, 100);
  assert.equal(booking.totalAmount, 300); // 2.5 * 80 + 100
  assert.deepEqual(priceBooking(80, 100, "10:00", "12:30"), {
    totalHours: 2.5,
    hourlySubtotal: 200,
    securityDeposit: 100,
    totalAmount: 300,
  });
});

test("past dates, reversed windows and closed hours are rejected", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();

  await assert.rejects(createBooking(request(studio._id, "10:00", "12:00", "2020-01-01")), {
    name: "BookingError",
  });
  await assert.rejects(createBooking(request(studio._id, "12:00", "10:00")), {
    name: "BookingError",
  });
  await assert.rejects(createBooking(request(studio._id, "07:00", "09:00")), {
    name: "BookingError",
  });
  await assert.rejects(createBooking(request(studio._id, "21:00", "23:00")), {
    name: "BookingError",
  });
});

test("concurrent requests against a confirmed slot all get 409", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();
  await seedBooking(studio._id, DATE, "10:00", "12:00");

  const attempts = await Promise.allSettled(
    Array.from({ length: 6 }, () => createBooking(request(studio._id, "10:30", "11:30"))),
  );
  assert.equal(attempts.filter((result) => result.status === "rejected").length, 6);
  for (const result of attempts) {
    if (result.status === "rejected") {
      assert.equal((result.reason as BookingError).code, "CONFLICT");
    }
  }
  assert.equal(await Booking.countDocuments({ status: "Confirmed" }), 1);
  assert.equal(await Booking.countDocuments({ status: "Pending" }), 0);
});

test("concurrent requests leave no lock behind", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio();

  const created = await Promise.all(
    Array.from({ length: 4 }, (_, index) =>
      createBooking(request(studio._id, `${String(8 + index * 2).padStart(2, "0")}:00`, `${String(10 + index * 2).padStart(2, "0")}:00`)),
    ),
  );
  assert.equal(created.length, 4);
  assert.ok(created.every((booking) => booking.status === "Pending"));

  const locks = await mongoose.connection
    .db!.collection<{ _id: string }>("mongo_locks")
    .countDocuments({ _id: { $regex: `^${studio._id.toString()}:` } });
  assert.equal(locks, 0);
});
