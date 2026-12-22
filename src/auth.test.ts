import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, describe, test } from "node:test";

import { memoryAdapter, type MemoryDB } from "@better-auth/memory-adapter";
import express from "express";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";

import { createAuth, type AuthBundle, type CreateAuthOptions } from "./auth.js";
import { createApp } from "./app.js";
import { createRequireAuth, requireOwnership } from "./middleware/auth.js";

const TEST_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const CLIENT_ORIGIN = "http://localhost:3000";
const TEST_BASE_URL = "http://localhost:4000";

interface TestHarness {
  baseUrl: string;
  db: MemoryDB;
  bundle: AuthBundle;
  server: Server;
  close: () => Promise<void>;
}

async function listen(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Could not determine test server address");
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/** Full app backed by an isolated in-memory Better Auth database. */
async function createHarness(authOptions: CreateAuthOptions = {}): Promise<TestHarness> {
  const db: MemoryDB = { users: [], sessions: [], accounts: [], verifications: [] };
  const bundle = createAuth({
    database: memoryAdapter(db),
    secret: TEST_SECRET,
    baseURL: TEST_BASE_URL,
    clientUrl: CLIENT_ORIGIN,
    trustedOrigins: [CLIENT_ORIGIN],
    useSecureCookies: false,
    sameSite: "lax",
    google: null,
    disableRateLimit: true,
    ...authOptions,
  });
  const app = createApp({ auth: bundle, corsOrigins: [CLIENT_ORIGIN] });
  const { server, baseUrl } = await listen(app);
  return { baseUrl, db, bundle, server, close: () => closeServer(server) };
}

function cookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie();
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

function jsonHeaders(cookie?: string, origin: string | null = CLIENT_ORIGIN): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(origin ? { origin } : {}),
    ...(cookie ? { cookie } : {}),
  };
}

async function register(
  baseUrl: string,
  overrides: Record<string, unknown> = {},
): Promise<{ response: globalThis.Response; body: { data?: { user: Record<string, unknown> }; error?: { code: string; details?: unknown[] } }; cookie: string }> {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify({
      name: "Ada Lovelace",
      email: "ada@example.com",
      photoUrl: "https://cdn.example.com/ada.jpg",
      password: "Passw0rd",
      ...overrides,
    }),
  });
  const body = (await response.json()) as {
    data?: { user: Record<string, unknown> };
    error?: { code: string; details?: unknown[] };
  };
  return { response, body, cookie: cookieHeader(response) };
}

describe("auth: registration and password policy", () => {
  let harness: TestHarness;
  before(async () => {
    harness = await createHarness();
  });
  after(async () => {
    await harness.close();
  });

  test("registers a user, sets an HTTPOnly session cookie and returns no token", async () => {
    const { response, body, cookie } = await register(harness.baseUrl);
    assert.equal(response.status, 201);
    assert.equal(body.data?.user.email, "ada@example.com");
    assert.equal(body.data?.user.name, "Ada Lovelace");
    assert.equal(body.data?.user.avatarUrl, "https://cdn.example.com/ada.jpg");
    assert.equal("password" in (body.data?.user ?? {}), false);
    assert.equal("token" in (body.data ?? {}), false, "raw session token must stay out of JSON");

    const setCookie = response.headers.getSetCookie().join("\n");
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\//i);
    assert.match(cookie, /better-auth\.session_token=/);
    assert.doesNotMatch(setCookie, /Secure/i, "dev/test (http) cookies are not Secure");

    // Raw user row follows the existing Mongoose shape (avatarUrl, no image).
    const row = harness.db.users[0] as Record<string, unknown>;
    assert.equal(row.avatarUrl, "https://cdn.example.com/ada.jpg");
    assert.equal("image" in row, false);
    assert.equal("password" in row, false);
  });

  test("rejects weak passwords (missing uppercase, lowercase or length) with 400", async () => {
    for (const password of ["lowercase1", "UPPERCASE1", "Abc12", "abcdef"]) {
      const { response, body } = await register(harness.baseUrl, {
        email: `weak-${password}@example.com`,
        password,
      });
      assert.equal(response.status, 400, `expected 400 for ${password}`);
      assert.equal(body.error?.code, "VALIDATION_ERROR");
      const paths = (body.error?.details ?? []).map((d) => (d as { path: string }).path);
      assert.ok(paths.includes("password"), `expected password detail for ${password}`);
    }
  });

  test("rejects duplicate emails with 409 CONFLICT", async () => {
    const { response, body } = await register(harness.baseUrl);
    assert.equal(response.status, 409);
    assert.equal(body.error?.code, "CONFLICT");
  });

  test("enforces the password policy on Better Auth's native sign-up endpoint too", async () => {
    const response = await fetch(`${harness.baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ name: "Weak", email: "native-weak@example.com", password: "alllowercase" }),
    });
    assert.equal(response.status, 400);
  });
});

describe("auth: login, session, logout", () => {
  let harness: TestHarness;
  before(async () => {
    harness = await createHarness();
    await register(harness.baseUrl, { email: "login@example.com" });
  });
  after(async () => {
    await harness.close();
  });

  test("rejects invalid credentials with 401 and no session cookie", async () => {
    for (const payload of [
      { email: "login@example.com", password: "WrongPass1" },
      { email: "nobody@example.com", password: "Passw0rd" },
    ]) {
      const response = await fetch(`${harness.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: jsonHeaders(undefined, null),
        body: JSON.stringify(payload),
      });
      const body = (await response.json()) as { error?: { code: string; message: string } };
      assert.equal(response.status, 401);
      assert.equal(body.error?.code, "UNAUTHORIZED");
      assert.equal(body.error?.message, "Invalid email or password");
      assert.equal(response.headers.getSetCookie().length, 0);
    }
  });

  test("logs in with valid credentials and authenticates /api/auth/me", async () => {
    const login = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: jsonHeaders(undefined, null),
      body: JSON.stringify({ email: "LOGIN@example.com", password: "Passw0rd" }),
    });
    assert.equal(login.status, 200);
    const loginBody = (await login.json()) as { data: { user: Record<string, unknown> } };
    assert.equal(loginBody.data.user.email, "login@example.com");
    const cookie = cookieHeader(login);
    assert.match(login.headers.getSetCookie().join("\n"), /HttpOnly/i);

    const me = await fetch(`${harness.baseUrl}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const meBody = (await me.json()) as { data: { user: Record<string, unknown> } };
    assert.equal(meBody.data.user.email, "login@example.com");
    assert.equal(meBody.data.user.id, loginBody.data.user.id);
  });

  test("rejects missing, tampered and expired session cookies with 401", async () => {
    const missing = await fetch(`${harness.baseUrl}/api/auth/me`);
    assert.equal(missing.status, 401);
    assert.equal(((await missing.json()) as { error: { code: string } }).error.code, "UNAUTHORIZED");

    const tampered = await fetch(`${harness.baseUrl}/api/auth/me`, {
      headers: { cookie: "better-auth.session_token=not-a-real-token.invalidsignature" },
    });
    assert.equal(tampered.status, 401);

    // Create a fresh session, then force it past its expiry in the store.
    const login = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: jsonHeaders(undefined, null),
      body: JSON.stringify({ email: "login@example.com", password: "Passw0rd" }),
    });
    const cookie = cookieHeader(login);
    const sessions = harness.db.sessions as Record<string, unknown>[];
    const before = await fetch(`${harness.baseUrl}/api/auth/me`, { headers: { cookie } });
    assert.equal(before.status, 200);
    for (const session of sessions) session.expiresAt = new Date(Date.now() - 60_000);
    const expired = await fetch(`${harness.baseUrl}/api/auth/me`, { headers: { cookie } });
    assert.equal(expired.status, 401);
    assert.equal(((await expired.json()) as { error: { code: string } }).error.code, "UNAUTHORIZED");
  });

  test("logout clears the cookie and invalidates the session", async () => {
    const login = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: jsonHeaders(undefined, null),
      body: JSON.stringify({ email: "login@example.com", password: "Passw0rd" }),
    });
    const cookie = cookieHeader(login);

    const logout = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: jsonHeaders(cookie),
    });
    assert.equal(logout.status, 200);
    const logoutBody = (await logout.json()) as { data: { success: boolean } };
    assert.equal(logoutBody.data.success, true);
    const cleared = logout.headers.getSetCookie().join("\n");
    assert.match(cleared, /better-auth\.session_token=;/);
    assert.match(cleared, /Max-Age=0/i);

    const after = await fetch(`${harness.baseUrl}/api/auth/me`, { headers: { cookie } });
    assert.equal(after.status, 401);

    // Logging out again without a cookie is idempotent.
    const again = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: jsonHeaders(),
    });
    assert.equal(again.status, 200);
  });
});

describe("auth: authorization, CSRF, CORS and production cookies", () => {
  let harness: TestHarness;
  before(async () => {
    harness = await createHarness();
  });
  after(async () => {
    await harness.close();
  });

  test("unauthenticated API mutations return 401 before any handler runs", async () => {
    for (const [method, path] of [
      ["POST", "/api/studios"],
      ["PATCH", "/api/studios/abc"],
      ["DELETE", "/api/wishlist/abc"],
    ] as const) {
      const response = await fetch(`${harness.baseUrl}${path}`, {
        method,
        headers: jsonHeaders(undefined, CLIENT_ORIGIN),
        body: JSON.stringify({}),
      });
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.equal(((await response.json()) as { error: { code: string } }).error.code, "UNAUTHORIZED");
    }
  });

  test("authenticated but non-owner action returns 403", async () => {
    const { body, cookie } = await register(harness.baseUrl, { email: "owner@example.com" });
    const userId = String(body.data?.user.id);

    const mini = express();
    mini.use(express.json());
    mini.patch(
      "/api/owned/:id",
      createRequireAuth(harness.bundle),
      requireOwnership(() => "someone-elses-id"),
      (_req: ExpressRequest, res: ExpressResponse) => {
        res.json({ data: { ok: true } });
      },
    );
    mini.patch(
      "/api/owned-by-me/:id",
      createRequireAuth(harness.bundle),
      requireOwnership(() => userId),
      (_req: ExpressRequest, res: ExpressResponse) => {
        res.json({ data: { ok: true } });
      },
    );
    mini.patch(
      "/api/missing/:id",
      createRequireAuth(harness.bundle),
      requireOwnership(() => null),
      (_req: ExpressRequest, res: ExpressResponse) => {
        res.json({ data: { ok: true } });
      },
    );
    mini.use((_req: ExpressRequest, res: ExpressResponse) => res.status(404).json({ error: { code: "NOT_FOUND" } }));
    const { server, baseUrl } = await listen(mini);
    try {
      const forbidden = await fetch(`${baseUrl}/api/owned/1`, {
        method: "PATCH",
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ ownerId: userId }),
      });
      assert.equal(forbidden.status, 403);
      assert.equal(((await forbidden.json()) as { error: { code: string } }).error.code, "FORBIDDEN");

      const missing = await fetch(`${baseUrl}/api/missing/1`, {
        method: "PATCH",
        headers: jsonHeaders(cookie),
        body: "{}",
      });
      assert.equal(missing.status, 404);

      const own = await fetch(`${baseUrl}/api/owned-by-me/1`, {
        method: "PATCH",
        headers: jsonHeaders(cookie),
        body: "{}",
      });
      assert.equal(own.status, 200);
    } finally {
      await closeServer(server);
    }
  });

  test("cross-site mutation with a valid cookie is blocked (CSRF)", async () => {
    const { cookie } = await register(harness.baseUrl, { email: "csrf@example.com" });

    const blocked = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: jsonHeaders(cookie, "https://evil.example"),
    });
    assert.equal(blocked.status, 403);
    assert.equal(((await blocked.json()) as { error: { code: string } }).error.code, "FORBIDDEN");
    // Session is still alive.
    const me = await fetch(`${harness.baseUrl}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);

    const blockedByFetchSite = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { cookie, "sec-fetch-site": "cross-site" },
    });
    assert.equal(blockedByFetchSite.status, 403);

    const allowed = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: jsonHeaders(cookie, CLIENT_ORIGIN),
    });
    assert.equal(allowed.status, 200);
  });

  test("CORS echoes only exact allowed origins with credentials", async () => {
    const preflight = await fetch(`${harness.baseUrl}/api/auth/login`, {
      method: "OPTIONS",
      headers: {
        origin: CLIENT_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    assert.equal(preflight.headers.get("access-control-allow-origin"), CLIENT_ORIGIN);
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");

    const disallowed = await fetch(`${harness.baseUrl}/api/health`, {
      headers: { origin: "https://evil.example" },
    });
    assert.equal(disallowed.headers.get("access-control-allow-origin"), null);
  });

  test("production cookies are Secure and use the __Secure- prefix", async () => {
    const secure = await createHarness({ useSecureCookies: true, sameSite: "none" });
    try {
      const { response, cookie } = await register(secure.baseUrl, {
        email: "secure@example.com",
      });
      assert.equal(response.status, 201);
      const setCookie = response.headers.getSetCookie().join("\n");
      assert.match(setCookie, /;\s*Secure/i);
      assert.match(setCookie, /SameSite=None/i);
      assert.match(cookie, /^__Secure-better-auth\.session_token=/);
    } finally {
      await secure.close();
    }
  });
});

describe("auth: Google OAuth entry and callback errors", () => {
  test("redirects to the login error state when Google is not configured", async () => {
    const harness = await createHarness({ google: null });
    try {
      const response = await fetch(
        `${harness.baseUrl}/api/auth/google?redirect=${encodeURIComponent("/account?tab=bookings")}`,
        { redirect: "manual" },
      );
      assert.equal(response.status, 302);
      const location = new URL(response.headers.get("location") ?? "");
      assert.equal(location.origin + location.pathname, `${CLIENT_ORIGIN}/login`);
      assert.equal(location.searchParams.get("error"), "google_not_configured");
      assert.equal(location.searchParams.get("redirect"), "/account?tab=bookings");
    } finally {
      await harness.close();
    }
  });

  test("provider status endpoint reports Google availability", async () => {
    const harness = await createHarness({ google: null });
    try {
      const response = await fetch(`${harness.baseUrl}/api/auth/providers`);
      const body = (await response.json()) as { data: { emailPassword: boolean; google: boolean } };
      assert.equal(body.data.emailPassword, true);
      assert.equal(body.data.google, false);
    } finally {
      await harness.close();
    }
  });

  test("starts Google OAuth with state cookie when credentials are configured", async () => {
    const harness = await createHarness({
      google: { clientId: "test-google-client-id", clientSecret: "test-google-client-secret" },
    });
    try {
      const providers = await fetch(`${harness.baseUrl}/api/auth/providers`);
      const providerBody = (await providers.json()) as { data: { google: boolean } };
      assert.equal(providerBody.data.google, true);

      const response = await fetch(
        `${harness.baseUrl}/api/auth/google?redirect=${encodeURIComponent("https://evil.example/steal")}`,
        { redirect: "manual" },
      );
      assert.equal(response.status, 302);
      const location = response.headers.get("location") ?? "";
      assert.ok(location.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
      assert.match(location, /client_id=test-google-client-id/);
      assert.doesNotMatch(location, /client_secret/);
      assert.match(location, /redirect_uri=http%3A%2F%2Flocalhost%3A4000%2Fapi%2Fauth%2Fcallback%2Fgoogle/);

      const setCookies = response.headers.getSetCookie().join("\n");
      assert.match(setCookies, /better-auth\.state=/);
      assert.match(setCookies, /HttpOnly/i);
    } finally {
      await harness.close();
    }
  });

  test("Google callback with an invalid state redirects to the client error state", async () => {
    const harness = await createHarness({
      google: { clientId: "test-google-client-id", clientSecret: "test-google-client-secret" },
    });
    try {
      const response = await fetch(
        `${harness.baseUrl}/api/auth/callback/google?code=fake-code&state=bad-state`,
        { redirect: "manual", headers: { origin: CLIENT_ORIGIN } },
      );
      assert.equal(response.status, 302);
      const location = response.headers.get("location") ?? "";
      assert.ok(
        location.startsWith(`${CLIENT_ORIGIN}/login`),
        `expected redirect to client login, got ${location}`,
      );
      assert.ok(location.includes("error="), `expected error query, got ${location}`);
    } finally {
      await harness.close();
    }
  });
});
