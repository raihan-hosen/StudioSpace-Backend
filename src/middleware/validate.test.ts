import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, test } from "node:test";

import {
  createBookingSchema,
  createStudioSchema,
  listStudiosQuerySchema,
  type ListStudiosQuery,
} from "../shared/index.js";
import express, { type Request, type Response } from "express";

import { errorHandler } from "../app.js";
import { sendSuccess } from "./respond.js";
import { requestId } from "./requestId.js";
import { validateBody, validateQuery, validatedQuery } from "./validate.js";

let server: Server;
let baseUrl: string;

/** Minimal app exercising the middleware exactly as a real route would. */
function buildApp(): express.Express {
  const app = express();
  app.use(requestId);
  app.use(express.json({ limit: "1mb" }));

  app.post(
    "/api/studios",
    validateBody(createStudioSchema),
    (req: Request, res: Response) => {
      sendSuccess(res, req.body, { status: 201 });
    },
  );

  app.post(
    "/api/bookings",
    validateBody(createBookingSchema),
    (req: Request, res: Response) => {
      sendSuccess(res, req.body, { status: 201 });
    },
  );

  app.get("/api/studios", validateQuery(listStudiosQuerySchema), (_req, res) => {
    sendSuccess(res, validatedQuery<ListStudiosQuery>(res));
  });

  // Same central handler as the real app, so malformed bodies are exercised
  // against production behavior rather than a test-only stand-in.
  app.use(errorHandler);

  return app;
}

before(async () => {
  await new Promise<void>((resolve) => {
    server = buildApp().listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Could not determine test server address");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

interface ErrorBody {
  error: { code: string; message: string; details?: Array<{ path: string; message: string }> };
  meta: { requestId: string };
}

interface SuccessBody<T> {
  data: T;
  meta: { requestId: string; pagination?: Record<string, number> };
}

const validStudio = {
  title: "Sunny Lofts Photo Studio",
  category: "photography",
  hourlyRate: 45,
  securityDeposit: 200,
  maxCapacity: 12,
  location: { address: "1 Main St", city: "Austin", country: "US" },
  overview: "A bright daylight studio.",
};

async function postJson(path: string, payload: unknown): Promise<{ status: number; body: ErrorBody | SuccessBody<unknown> }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as never };
}

test("valid body passes through and receives the parsed value", async () => {
  const { status, body } = await postJson("/api/studios", validStudio);
  assert.equal(status, 201);
  const success = body as SuccessBody<Record<string, unknown>>;
  assert.deepEqual(success.data.gallery, [], "schema defaults must be applied");
  assert.equal(success.data.title, validStudio.title);
  assert.equal(typeof success.meta.requestId, "string");
});

test("invalid body is rejected with VALIDATION_ERROR and field details", async () => {
  const { status, body } = await postJson("/api/studios", {
    ...validStudio,
    category: "pottery",
    hourlyRate: -5,
  });
  assert.equal(status, 400);

  const failure = body as ErrorBody;
  assert.equal(failure.error.code, "VALIDATION_ERROR");
  assert.ok(Array.isArray(failure.error.details), "details must be present");

  const paths = failure.error.details!.map((d) => d.path);
  assert.ok(paths.includes("category"), `expected category in [${paths.join(", ")}]`);
  assert.ok(paths.includes("hourlyRate"), `expected hourlyRate in [${paths.join(", ")}]`);
  for (const detail of failure.error.details!) {
    assert.equal(typeof detail.message, "string");
    assert.ok(detail.message.length > 0);
  }
  assert.equal(typeof failure.meta.requestId, "string");
});

test("whitespace-only strings are rejected, not stored", async () => {
  const { status, body } = await postJson("/api/studios", { ...validStudio, title: "   " });
  assert.equal(status, 400);
  const failure = body as ErrorBody;
  assert.ok(failure.error.details!.some((d) => d.path === "title"));
});

test("unknown keys are rejected", async () => {
  const { status } = await postJson("/api/studios", { ...validStudio, ownerEmail: "evil@x.com" });
  assert.equal(status, 400);
});

test("reversed booking time range is rejected on endTime", async () => {
  const { status, body } = await postJson("/api/bookings", {
    studioId: "a1b2c3d4e5f6a1b2c3d4e5f6",
    bookingDate: "2026-12-25",
    startTime: "14:00",
    endTime: "12:00",
  });
  assert.equal(status, 400);
  const failure = body as ErrorBody;
  assert.equal(failure.error.code, "VALIDATION_ERROR");
  assert.ok(failure.error.details!.some((d) => d.path === "endTime"));
});

test("malformed JSON is a 400 BAD_REQUEST, not a 500", async () => {
  const response = await fetch(`${baseUrl}/api/studios`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{ not json",
  });
  assert.equal(response.status, 400);
  const body = (await response.json()) as ErrorBody;
  assert.equal(body.error.code, "BAD_REQUEST");
});

test("valid query string is coerced and defaulted", async () => {
  const response = await fetch(`${baseUrl}/api/studios?category=photography&page=2&limit=50`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as SuccessBody<ListStudiosQuery>;
  assert.equal(body.data.page, 2);
  assert.equal(body.data.limit, 50);
  assert.equal(body.data.category, "photography");
});

test("empty query uses pagination defaults", async () => {
  const response = await fetch(`${baseUrl}/api/studios`);
  const body = (await response.json()) as SuccessBody<ListStudiosQuery>;
  assert.equal(body.data.page, 1);
  assert.equal(body.data.limit, 20);
});

test("junk query values are rejected with details", async () => {
  const response = await fetch(`${baseUrl}/api/studios?page=abc&limit=9999`);
  assert.equal(response.status, 400);
  const body = (await response.json()) as ErrorBody;
  assert.equal(body.error.code, "VALIDATION_ERROR");
  const paths = body.error.details!.map((d) => d.path);
  assert.ok(paths.includes("page"), `expected page in [${paths.join(", ")}]`);
  assert.ok(paths.includes("limit"), `expected limit in [${paths.join(", ")}]`);
});
