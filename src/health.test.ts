import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, test } from "node:test";

import { REQUEST_ID_HEADER } from "./shared/index.js";

import { createApp } from "./app.js";

let server: Server;
let baseUrl: string;

before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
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

test("GET /api/health returns 200 with a healthy payload", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    data: Record<string, unknown>;
    meta: { requestId: string };
  };
  assert.equal(body.data.status, "ok");
  assert.equal(body.data.service, "studiospace-api");
  assert.equal(typeof body.data.timestamp, "string");
  assert.equal(typeof body.data.uptimeSeconds, "number");
  assert.equal(typeof body.data.db, "string");
  assert.equal(typeof body.meta.requestId, "string");
});

test("every response carries X-Request-Id in the header and the envelope", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  const headerId = response.headers.get(REQUEST_ID_HEADER);
  assert.ok(headerId, "response must include an X-Request-Id header");

  const body = (await response.json()) as { meta: { requestId: string } };
  assert.equal(body.meta.requestId, headerId);
});

test("a well-formed client request id is echoed back", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { [REQUEST_ID_HEADER]: "client-abc.123" },
  });
  assert.equal(response.headers.get(REQUEST_ID_HEADER), "client-abc.123");
});

test("a hostile request id is replaced, not echoed", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { [REQUEST_ID_HEADER]: "bad id with spaces & <script>" },
  });
  const echoed = response.headers.get(REQUEST_ID_HEADER);
  assert.notEqual(echoed, "bad id with spaces & <script>");
  assert.ok(echoed, "a replacement id must still be issued");
  assert.match(echoed!, /^[0-9a-f-]{36}$/);
});

test("unknown API routes return a structured 404 envelope", async () => {
  const response = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(response.status, 404);

  const body = (await response.json()) as {
    error: { code: string; message: string };
    meta: { requestId: string };
  };
  assert.equal(body.error.code, "NOT_FOUND");
  assert.equal(typeof body.error.message, "string");
  assert.equal(body.meta.requestId, response.headers.get(REQUEST_ID_HEADER));
});
