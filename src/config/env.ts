import dotenv from "dotenv";

// Loads server/.env (if present) into process.env. Real values never leave the machine.
dotenv.config();

function readPort(): number {
  const raw = process.env.PORT;
  if (!raw) return 4000;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid PORT value: "${raw}"`);
  }
  return parsed;
}

function readList(raw: string | undefined, fallback: string[]): string[] {
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Normalise an origin (strip trailing slash) so CORS/cookie comparisons are exact. */
function normalizeOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

type CookieSameSite = "lax" | "strict" | "none";

function readSameSite(raw: string | undefined): CookieSameSite {
  const value = (raw ?? "lax").trim().toLowerCase();
  if (value === "lax" || value === "strict" || value === "none") return value;
  throw new Error(`Invalid COOKIE_SAME_SITE value: "${raw}" (expected lax, strict or none)`);
}

function readBoolean(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes"].includes(value)) return true;
  if (["0", "false", "no"].includes(value)) return false;
  throw new Error(`Invalid boolean value: "${raw}"`);
}

const nodeEnv = process.env.NODE_ENV ?? "development";
const isProduction = nodeEnv === "production";
const port = readPort();
const corsOrigins = readList(process.env.CORS_ORIGINS, ["http://localhost:3000"]).map(
  normalizeOrigin,
);

/**
 * The Better Auth secret is never committed. `JWT_SECRET` is accepted as a
 * legacy alias so existing deployments keep booting; the assignment's JWT
 * cookie is not used (Better Auth's own signed, DB-backed session cookie is).
 */
function readAuthSecret(): string {
  const configured =
    process.env.BETTER_AUTH_SECRET?.trim() || process.env.JWT_SECRET?.trim() || "";
  if (configured) return configured;
  if (isProduction) {
    // Fail lazily: a missing secret must not take down every route (health,
    // public browse). Auth initialization reports it as a 503 instead.
    console.error(
      "[env] BETTER_AUTH_SECRET is required in production — authentication will be unavailable",
    );
    return "";
  }
  // Development/test-only fallback (>= 32 chars so Better Auth accepts it).
  return "studiospace-development-only-secret-change-me-0000";
}

const cookieSameSite = readSameSite(process.env.COOKIE_SAME_SITE);
const configuredSecure = readBoolean(process.env.COOKIE_SECURE) ?? isProduction;
// Vercel always serves HTTPS. SameSite=None is meaningless (and browsers drop
// the cookie) without Secure, so enforce it there instead of failing to boot.
const forceSecureOnVercel =
  cookieSameSite === "none" && !configuredSecure && Boolean(process.env.VERCEL);
const cookieSecure = forceSecureOnVercel ? true : configuredSecure;
if (cookieSameSite === "none" && !cookieSecure) {
  throw new Error("COOKIE_SAME_SITE=none requires Secure cookies (COOKIE_SECURE=true)");
}
if (forceSecureOnVercel) {
  console.warn(
    "[env] COOKIE_SAME_SITE=none on Vercel: using Secure cookies (set COOKIE_SECURE=true to silence this).",
  );
}

/** Typed, validated view of the environment. All values come from .env — no secrets in code. */
export const env = {
  nodeEnv,
  isProduction,
  port,
  /** Empty string means "not configured" — the server still boots without a database. */
  mongoUri: process.env.MONGODB_URI?.trim() ?? "",
  corsOrigins,
  /** Preferred `BETTER_AUTH_SECRET`; `JWT_SECRET` is a backwards-compatible alias. */
  authSecret: readAuthSecret(),
  /** Public origin of this Express API (used by Better Auth for OAuth callbacks). */
  betterAuthUrl: normalizeOrigin(
    process.env.BETTER_AUTH_URL?.trim() || `http://localhost:${port}`,
  ),
  /** Browser-facing origin of the Next.js app (post-login / OAuth redirects). */
  clientUrl: normalizeOrigin(
    process.env.CLIENT_URL?.trim() || corsOrigins[0] || "http://localhost:3000",
  ),
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
  cookieSameSite,
  cookieSecure,
  /** Optional parent-domain cookie (e.g. `.example.com`) for API + client subdomains. */
  cookieDomain: process.env.COOKIE_DOMAIN?.trim() ?? "",
  imageHostBaseUrl: process.env.IMAGE_HOST_BASE_URL?.trim() ?? "",
  /**
   * imgbb API key for studio image uploads. Server-side only: the browser
   * posts to our /api/uploads/image, never to the provider.
   */
  imgbbApiKey: process.env.IMGBB_API_KEY?.trim() ?? "",
} as const;

export type Env = typeof env;
