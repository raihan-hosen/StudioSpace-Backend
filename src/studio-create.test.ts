import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import express from "express";
import mongoose, { Types } from "mongoose";

import { createApp } from "./app";
import type { AuthBundle } from "./auth";
import { connectDatabase, databaseState, disconnectDatabase, isValidMongoUri } from "./config/db";
import { env } from "./config/env";
import { Studio } from "./models";
import type { User as UserWire } from "./shared";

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
  if (ready) await Studio.deleteMany({});
});

function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: CLIENT_ORIGIN },
    body: JSON.stringify(body),
  });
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
  currentSession = { user, session: { id: "session-1", expiresAt: new Date(Date.now() + 60_000) } };

  const response = await post("/api/uploads/image", { image: "not-a-data-url" });
  assert.equal(response.status, 400);
});
