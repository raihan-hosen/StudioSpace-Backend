import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import express from "express";
import mongoose, { Types } from "mongoose";

import { createApp } from "./app.js";
import type { AuthBundle } from "./auth.js";
import { connectDatabase, databaseState, disconnectDatabase, isValidMongoUri } from "./config/db.js";
import { env } from "./config/env.js";
import { Booking, Studio, type BookingDoc, type StudioDoc } from "./models/index.js";
import type { User as UserWire } from "./shared/index.js";

/**
 * Booking lifecycle tests (guest cancel, host confirm/reject, atomic overlap)
 * against a real MongoDB with a stubbed session. Skips without a database.
 */

const CLIENT_ORIGIN = "http://localhost:3000";
const DATE = "2030-02-10";

let ready = false;
let server: Server;
let baseUrl = "";
let currentSession: { user: UserWire; session: { id: string; expiresAt: Date } } | null = null;

function makeUser(name: string, email: string): UserWire {
  return {
    id: new Types.ObjectId().toString(),
    name,
    email,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const guest = makeUser("Guest User", "guest@example.com");
const host = makeUser("Host User", "host@example.com");
const other = makeUser("Other User", "other@example.com");

function testDbUri(uri: string): string {
  const [head, query] = uri.split("?");
  const schemeEnd = head.indexOf("://") + 3;
  const pathStart = head.indexOf("/", schemeEnd);
  const base = pathStart === -1 ? head : head.slice(0, pathStart);
  return `${base}/StudioSpace_test_lifecycle${query ? `?${query}` : ""}`;
}

async function listen(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  const instance = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address = instance.address();
  if (address === null || typeof address === "string") throw new Error("No test address");
  return { server: instance, baseUrl: `http://127.0.0.1:${address.port}` };
}

before(async () => {
  if (!isValidMongoUri(env.mongoUri)) return;
  (env as { mongoUri: string }).mongoUri = testDbUri(env.mongoUri);
  try {
    await connectDatabase();
    ready = databaseState() === "connected";
    if (!ready) return;
    await mongoose.connection.dropDatabase();

    const bundle = {
      auth: { api: { getSession: async () => currentSession } },
      googleEnabled: false,
      clientUrl: CLIENT_ORIGIN,
      usesMongoDatabase: true,
    } as unknown as AuthBundle;

    const started = await listen(createApp({ auth: bundle, corsOrigins: [CLIENT_ORIGIN] }));
    server = started.server;
    baseUrl = started.baseUrl;
  } catch {
    ready = false;
  }
});

after(async () => {
  if (!ready) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await mongoose.connection.dropDatabase();
  await disconnectDatabase();
});

beforeEach(async () => {
  currentSession = null;
  if (ready) {
    await Booking.deleteMany({});
    await Studio.deleteMany({});
  }
});

function signInAs(who: UserWire): void {
  currentSession = { user: who, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };
}

function request(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      origin: CLIENT_ORIGIN,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function makeStudio(owner: UserWire, title = "Lifecycle Studio"): Promise<StudioDoc> {
  const doc = await Studio.create({
    title,
    category: "photography",
    hourlyRate: 100,
    securityDeposit: 200,
    maxCapacity: 10,
    location: { address: "1 Main St", city: "Austin", country: "US" },
    gallery: [],
    amenities: [],
    overview: "A test studio.",
    ownerId: new Types.ObjectId(owner.id),
    ownerEmail: owner.email,
    ownerName: owner.name,
    rating: 0,
    totalReviews: 0,
    isActive: true,
  } as unknown as StudioDoc);
  return doc.toObject() as StudioDoc;
}

async function makeBooking(
  studio: StudioDoc,
  guestUser: UserWire,
  startTime = "10:00",
  endTime = "12:00",
  status: "Pending" | "Confirmed" = "Pending",
): Promise<BookingDoc> {
  const doc = await Booking.create({
    studioId: studio._id,
    studioTitle: studio.title,
    guestId: new Types.ObjectId(guestUser.id),
    guestEmail: guestUser.email,
    guestName: guestUser.name,
    hostId: studio.ownerId,
    bookingDate: DATE,
    startTime,
    endTime,
    totalHours: 2,
    hourlyRate: 100,
    securityDeposit: 200,
    totalAmount: 400,
    status,
  } as unknown as BookingDoc);
  return doc.toObject() as BookingDoc;
}

test("guest and host booking lists are scoped to the session user", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const hostStudio = await makeStudio(host);
  const otherStudio = await makeStudio(other, "Other Studio");
  const mine = await makeBooking(hostStudio, guest);
  await makeBooking(otherStudio, other);

  signInAs(guest);
  const guestList = (await (await request("GET", "/api/bookings/my")).json()) as {
    data?: { id: string }[];
  };
  assert.deepEqual(guestList.data?.map((booking) => booking.id), [mine._id.toString()]);

  signInAs(host);
  const hostList = (await (await request("GET", "/api/host/bookings")).json()) as {
    data?: { id: string }[];
  };
  assert.deepEqual(hostList.data?.map((booking) => booking.id), [mine._id.toString()]);

  signInAs(guest);
  const notHost = (await (await request("GET", "/api/host/bookings")).json()) as {
    data?: unknown[];
  };
  assert.equal(notHost.data?.length, 0);
});

test("guest can cancel only their own Pending booking", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio(host);
  const pending = await makeBooking(studio, guest);
  const confirmed = await makeBooking(studio, guest, "14:00", "16:00", "Confirmed");

  signInAs(host);
  assert.equal((await request("PATCH", `/api/bookings/${pending._id}/cancel`)).status, 403);

  signInAs(guest);
  const cancelled = await request("PATCH", `/api/bookings/${pending._id}/cancel`);
  const body = (await cancelled.json()) as {
    data?: { status: string; cancelledBy: string; cancelledAt?: string };
  };
  assert.equal(cancelled.status, 200);
  assert.equal(body.data?.status, "Cancelled");
  assert.equal(body.data?.cancelledBy, "guest");
  assert.ok(body.data?.cancelledAt);

  assert.equal((await request("PATCH", `/api/bookings/${confirmed._id}/cancel`)).status, 409);
});

test("host confirm/reject is owner-only and records audit timestamps", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio(host);
  const toConfirm = await makeBooking(studio, guest);
  const toReject = await makeBooking(studio, guest, "14:00", "16:00");

  signInAs(guest);
  assert.equal((await request("PATCH", `/api/bookings/${toConfirm._id}/confirm`)).status, 403);

  signInAs(other);
  assert.equal((await request("PATCH", `/api/bookings/${toConfirm._id}/confirm`)).status, 403);
  assert.equal((await request("PATCH", `/api/bookings/${toConfirm._id}/reject`)).status, 403);

  signInAs(host);
  const confirmed = await request("PATCH", `/api/bookings/${toConfirm._id}/confirm`);
  const confirmedBody = (await confirmed.json()) as {
    data?: { status: string; confirmedAt?: string };
  };
  assert.equal(confirmed.status, 200);
  assert.equal(confirmedBody.data?.status, "Confirmed");
  assert.ok(confirmedBody.data?.confirmedAt);

  const rejected = await request("PATCH", `/api/bookings/${toReject._id}/reject`);
  const rejectedBody = (await rejected.json()) as {
    data?: { status: string; cancelledBy: string; cancelledAt?: string };
  };
  assert.equal(rejected.status, 200);
  assert.equal(rejectedBody.data?.status, "Cancelled");
  assert.equal(rejectedBody.data?.cancelledBy, "host");
  assert.ok(rejectedBody.data?.cancelledAt);
});

test("concurrent confirmations cannot create overlapping confirmed bookings", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio(host);
  const first = await makeBooking(studio, guest, "10:00", "12:00");
  const second = await makeBooking(studio, guest, "11:00", "13:00");

  signInAs(host);
  const responses = await Promise.all([
    request("PATCH", `/api/bookings/${first._id}/confirm`),
    request("PATCH", `/api/bookings/${second._id}/confirm`),
  ]);
  const statuses = responses.map((response) => response.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(await Booking.countDocuments({ status: "Confirmed" }), 1);
});

test("terminal and non-pending statuses cannot be confirmed or rejected again", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const studio = await makeStudio(host);
  const confirmed = await makeBooking(studio, guest, "10:00", "12:00", "Confirmed");

  signInAs(host);
  assert.equal((await request("PATCH", `/api/bookings/${confirmed._id}/confirm`)).status, 409);
  assert.equal((await request("PATCH", `/api/bookings/${confirmed._id}/reject`)).status, 409);
});
