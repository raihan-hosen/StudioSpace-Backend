import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import express from "express";
import mongoose, { Types } from "mongoose";

import { createApp } from "./app.js";
import type { AuthBundle } from "./auth.js";
import { connectDatabase, databaseState, disconnectDatabase, isValidMongoUri } from "./config/db.js";
import { env } from "./config/env.js";
import { Booking, Review, Studio, Wishlist, type BookingDoc } from "./models/index.js";
import type { User as UserWire } from "./shared/index.js";

/**
 * Studio creation tests against a real MongoDB with a stubbed session.
 *
 * Skips automatically when no MongoDB is reachable. Verifies auth, owner
 * derivation from the session, spoofing rejection, image validation and the
 * upload endpoint's safe failures.
 */

const CLIENT_ORIGIN = "http://localhost:3000";
let ready = false;
let server: Server;
let baseUrl = "";
let currentSession: { user: UserWire; session: { id: string; expiresAt: Date } } | null = null;

const user: UserWire = {
  id: new Types.ObjectId().toString(),
  email: "creator@example.com",
  name: "Creator One",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function testDbUri(uri: string): string {
  const [head, query] = uri.split("?");
  const schemeEnd = head.indexOf("://") + 3;
  const pathStart = head.indexOf("/", schemeEnd);
  const base = pathStart === -1 ? head : head.slice(0, pathStart);
  return `${base}/StudioSpace_test_studio_create${query ? `?${query}` : ""}`;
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
    await Promise.all([Review.createIndexes(), Wishlist.createIndexes()]);

    const bundle = {
      auth: {
        api: {
          getSession: async () => currentSession,
        },
      },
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
    await Studio.deleteMany({});
    await Booking.deleteMany({});
    await Review.deleteMany({});
    await Wishlist.deleteMany({});
  }
});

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

function post(path: string, body: unknown): Promise<Response> {
  return request("POST", path, body);
}

function signInAs(who: UserWire): void {
  currentSession = { user: who, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };
}

const otherUser: UserWire = {
  id: new Types.ObjectId().toString(),
  email: "other@example.com",
  name: "Other Owner",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

async function createStudioAs(who: UserWire, overrides: Record<string, unknown> = {}) {
  signInAs(who);
  const response = await post("/api/studios", { ...validStudio, ...overrides });
  const body = (await response.json()) as { data?: { id: string } };
  assert.equal(response.status, 201);
  return body.data!.id;
}

const validStudio = {
  title: "Sunny Test Loft",
  category: "photography",
  hourlyRate: 75,
  securityDeposit: 150,
  maxCapacity: 12,
  location: { address: "1 Main St", city: "Austin", country: "US" },
  imageUrl: "https://cdn.example.com/studio.jpg",
  gallery: ["/images/gallery.jpg"],
  amenities: ["Wi-Fi", "Cyc wall"],
  overview: "A bright daylight studio with a cyc wall.",
};

test("creating a studio requires a session", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const response = await post("/api/studios", validStudio);
  assert.equal(response.status, 401);
});

test("a signed-in user creates a studio owned by their session identity", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  currentSession = { user, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };

  const response = await post("/api/studios", validStudio);
  const body = (await response.json()) as {
    data?: { id: string; title: string; ownerId: string; ownerEmail: string };
  };
  assert.equal(response.status, 201);
  assert.equal(body.data?.title, validStudio.title);
  assert.equal(body.data?.ownerId, user.id);
  assert.equal(body.data?.ownerEmail, user.email);

  const stored = await Studio.findById(body.data?.id).lean();
  assert.equal(stored?.ownerId.toString(), user.id);
  assert.equal(stored?.ownerEmail, user.email);
  assert.equal(stored?.ownerName, user.name);
  assert.equal(stored?.rating, 0);
  assert.equal(stored?.totalReviews, 0);
  assert.ok(stored?.createdAt instanceof Date);
});

test("client-supplied ownership fields are rejected", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  currentSession = { user, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };

  const response = await post("/api/studios", {
    ...validStudio,
    ownerId: new Types.ObjectId().toString(),
    ownerEmail: "attacker@example.com",
    ownerName: "Attacker",
  });
  assert.equal(response.status, 400);
  assert.equal(await Studio.countDocuments({}), 0);
});

test("unsafe image references are rejected", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  currentSession = { user, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };

  const response = await post("/api/studios", {
    ...validStudio,
    imageUrl: "javascript:alert(1)",
  });
  assert.equal(response.status, 400);
});

test("upload endpoint rejects malformed images without calling the provider", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  signInAs(user);

  const response = await post("/api/uploads/image", { image: "not-a-data-url" });
  assert.equal(response.status, 400);
});

test("GET /api/studios/mine only returns the session user's listings", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  await createStudioAs(user, { title: "Owned By Creator" });
  await createStudioAs(otherUser, { title: "Owned By Other" });

  signInAs(user);
  const response = await request("GET", "/api/studios/mine");
  const body = (await response.json()) as { data?: { title: string }[] };
  assert.equal(response.status, 200);
  assert.deepEqual(body.data?.map((studio) => studio.title), ["Owned By Creator"]);
});

test("owner management GET/PATCH enforce ownership and 404s", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const id = await createStudioAs(user);

  signInAs(user);
  const manage = await request("GET", `/api/studios/${id}/manage`);
  assert.equal(manage.status, 200);

  const missing = await request("GET", "/api/studios/000000000000000000000000/manage");
  assert.equal(missing.status, 404);

  signInAs(otherUser);
  assert.equal((await request("GET", `/api/studios/${id}/manage`)).status, 403);
  assert.equal(
    (await request("PATCH", `/api/studios/${id}`, { title: "Hijacked Title" })).status,
    403,
  );

  signInAs(user);
  const updated = await request("PATCH", `/api/studios/${id}`, { title: "Updated Title" });
  const body = (await updated.json()) as { data?: { title: string } };
  assert.equal(updated.status, 200);
  assert.equal(body.data?.title, "Updated Title");
  assert.equal(
    (await request("PATCH", "/api/studios/000000000000000000000000", { title: "Nope" })).status,
    404,
  );
});

test("reviews require a completed booking, are unique, and keep aggregates exact", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const id = await createStudioAs(user);

  signInAs(user);
  const blocked = await post(`/api/studios/${id}/reviews`, { rating: 5 });
  assert.equal(blocked.status, 403);

  await Booking.create({
    studioId: new Types.ObjectId(id),
    studioTitle: validStudio.title,
    guestId: new Types.ObjectId(user.id),
    guestEmail: user.email,
    guestName: user.name,
    hostId: new Types.ObjectId(otherUser.id),
    bookingDate: "2030-01-15",
    startTime: "10:00",
    endTime: "12:00",
    totalHours: 2,
    hourlyRate: 75,
    securityDeposit: 150,
    totalAmount: 300,
    status: "Completed",
  } as unknown as BookingDoc);

  const eligibility = await request("GET", `/api/studios/${id}/review-eligibility`);
  assert.equal(((await eligibility.json()) as { data?: { eligible: boolean } }).data?.eligible, true);

  const first = await post(`/api/studios/${id}/reviews`, { rating: 5, comment: "Lovely light." });
  assert.equal(first.status, 201);
  assert.equal((await post(`/api/studios/${id}/reviews`, { rating: 4 })).status, 409);

  let stored = await Studio.findById(id).lean();
  assert.equal(stored?.rating, 5);
  assert.equal(stored?.totalReviews, 1);

  // A second eligible reviewer moves the average.
  signInAs(otherUser);
  await Booking.create({
    studioId: new Types.ObjectId(id),
    studioTitle: validStudio.title,
    guestId: new Types.ObjectId(otherUser.id),
    guestEmail: otherUser.email,
    guestName: otherUser.name,
    hostId: new Types.ObjectId(user.id),
    bookingDate: "2030-01-16",
    startTime: "10:00",
    endTime: "12:00",
    totalHours: 2,
    hourlyRate: 75,
    securityDeposit: 150,
    totalAmount: 300,
    status: "Completed",
  } as unknown as BookingDoc);
  const second = await post(`/api/studios/${id}/reviews`, { rating: 3 });
  const secondBody = (await second.json()) as { data?: { review?: { id: string } } };
  assert.equal(second.status, 201);

  stored = await Studio.findById(id).lean();
  assert.equal(stored?.rating, 4);
  assert.equal(stored?.totalReviews, 2);

  // Deleting a review rebuilds the aggregate too.
  const removed = await request(
    "DELETE",
    `/api/studios/${id}/reviews/${secondBody.data?.review?.id}`,
  );
  assert.equal(removed.status, 200);
  stored = await Studio.findById(id).lean();
  assert.equal(stored?.rating, 5);
  assert.equal(stored?.totalReviews, 1);
});

test("wishlist is private, idempotent and ownership-scoped", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const id = await createStudioAs(user);

  signInAs(user);
  const first = await post("/api/wishlist", { studioId: id });
  const firstBody = (await first.json()) as { data?: { id: string; studio?: { title: string } } };
  assert.equal(first.status, 201);
  assert.equal(firstBody.data?.studio?.title, validStudio.title);

  const duplicate = await post("/api/wishlist", { studioId: id });
  const duplicateBody = (await duplicate.json()) as { data?: { id: string } };
  assert.equal(duplicateBody.data?.id, firstBody.data?.id);
  assert.equal(await Wishlist.countDocuments({}), 1);

  const mine = (await (await request("GET", "/api/wishlist")).json()) as { data?: unknown[] };
  assert.equal(mine.data?.length, 1);

  signInAs(otherUser);
  const theirs = (await (await request("GET", "/api/wishlist")).json()) as { data?: unknown[] };
  assert.equal(theirs.data?.length, 0);
  const foreignDelete = await request("DELETE", `/api/wishlist/${id}`);
  assert.equal(((await foreignDelete.json()) as { data?: { removed: boolean } }).data?.removed, false);
  assert.equal(await Wishlist.countDocuments({}), 1);

  signInAs(user);
  const ownDelete = await request("DELETE", `/api/wishlist/${id}`);
  assert.equal(((await ownDelete.json()) as { data?: { removed: boolean } }).data?.removed, true);
  assert.equal(await Wishlist.countDocuments({}), 0);
});

test("delete policy: booked listings are deactivated, unbooked ones are removed", async (t) => {
  if (!ready) return t.skip("MongoDB unavailable");
  const bookedId = await createStudioAs(user, { title: "Booked Listing" });
  await Booking.create({
    studioId: new Types.ObjectId(bookedId),
    studioTitle: "Booked Listing",
    guestId: new Types.ObjectId(),
    guestEmail: "guest@example.com",
    guestName: "Guest",
    hostId: new Types.ObjectId(user.id),
    bookingDate: "2030-01-15",
    startTime: "10:00",
    endTime: "12:00",
    totalHours: 2,
    hourlyRate: 75,
    securityDeposit: 150,
    totalAmount: 300,
    status: "Confirmed",
  } as unknown as BookingDoc);

  signInAs(otherUser);
  assert.equal((await request("DELETE", `/api/studios/${bookedId}`)).status, 403);

  signInAs(user);
  const deactivated = await request("DELETE", `/api/studios/${bookedId}`);
  const deactivatedBody = (await deactivated.json()) as {
    data?: { deleted: boolean; deactivated: boolean; activeBookings: number };
  };
  assert.equal(deactivated.status, 200);
  assert.equal(deactivatedBody.data?.deleted, false);
  assert.equal(deactivatedBody.data?.deactivated, true);
  assert.equal(deactivatedBody.data?.activeBookings, 1);

  // Inactive listings vanish from public endpoints but remain owner-manageable.
  assert.equal((await request("GET", `/api/studios/${bookedId}`)).status, 404);
  const explore = await request("GET", `/api/studios?q=${encodeURIComponent("Booked Listing")}`);
  const exploreBody = (await explore.json()) as { data?: unknown[] };
  assert.equal(exploreBody.data?.length, 0);
  assert.equal((await request("GET", `/api/studios/${bookedId}/manage`)).status, 200);

  // Once the booking is gone, the same listing can be hard-deleted.
  await Booking.deleteMany({});
  const removed = await request("DELETE", `/api/studios/${bookedId}`);
  const removedBody = (await removed.json()) as { data?: { deleted: boolean } };
  assert.equal(removedBody.data?.deleted, true);
  assert.equal(await Studio.findById(bookedId), null);

  const unbookedId = await createStudioAs(user, { title: "Unbooked Listing" });
  const direct = await request("DELETE", `/api/studios/${unbookedId}`);
  assert.equal(((await direct.json()) as { data?: { deleted: boolean } }).data?.deleted, true);
});
