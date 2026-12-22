import {
  APIError,
  betterAuth,
  type Auth,
  type BetterAuthOptions,
  type User as BetterAuthUser,
} from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import type { User as UserWire } from "./shared/index.js";
import { passwordSchema } from "./shared/index.js";
import mongoose from "mongoose";
import type { Db } from "mongodb";

import { env } from "./config/env.js";

/**
 * Better Auth is the single source of truth for authentication.
 *
 * - Email/password registration + login (no email verification, no reset flow).
 * - Google OAuth when `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are set;
 *   provider secrets never leave this process.
 * - Sessions are Better Auth's signed, database-backed, HTTPOnly cookies.
 *   We intentionally do NOT mint a second JWT: the Better Auth session cookie
 *   already satisfies the "HTTPOnly auth cookie" requirement and is revocable
 *   server-side (ARCHITECTURE.md §2, docs/AUTH.md).
 * - Users live in the existing `users` collection (Mongoose model `User`),
 *   with Better Auth's `image` field mapped to `avatarUrl`.
 */

/** The session/IP/user-agent/expiry object Better Auth attaches to every session. */
export interface AuthUserSource {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Map a Better Auth user onto the shared wire `User` shape (never expose password hashes). */
export function toAuthUserWire(user: AuthUserSource | BetterAuthUser): UserWire {
  const image = "image" in user && typeof user.image === "string" ? user.image : undefined;
  const createdAt = user.createdAt instanceof Date ? user.createdAt.toISOString() : String(user.createdAt);
  const updatedAt = user.updatedAt instanceof Date ? user.updatedAt.toISOString() : String(user.updatedAt);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    ...(image ? { avatarUrl: image } : {}),
    createdAt,
    updatedAt,
  };
}

/**
 * MongoDB's client only exists after `connectDatabase()` resolves, while the
 * auth instance is built at app-creation time (and the API boots even when the
 * DB is down). This proxy resolves `db.collection(...)` lazily on each auth
 * call, so construction never touches the connection.
 */
function lazyMongoDb(): Db {
  return new Proxy({} as Db, {
    get(_target, property) {
      const db = mongoose.connection.db;
      if (!db) {
        // Tagged so the central error handler answers 503 instead of 500 when
        // Better Auth is touched while MongoDB is unreachable.
        throw Object.assign(new Error("Database is not connected"), {
          statusCode: 503,
          code: "SERVICE_UNAVAILABLE",
        });
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const value = (db as any)[property];
      if (typeof value === "function") return value.bind(db);
      if (property === "collection") return (name: string) => db.collection(name);
      return value;
    },
  });
}

export interface GoogleCredentials {
  clientId: string;
  clientSecret: string;
}

export interface CreateAuthOptions {
  /** Override the database adapter (tests use the in-memory Better Auth adapter). */
  database?: BetterAuthOptions["database"];
  secret?: string;
  baseURL?: string;
  clientUrl?: string;
  trustedOrigins?: string[];
  /** `undefined` = use env, `null` = force disabled, object = force enabled. */
  google?: GoogleCredentials | null;
  useSecureCookies?: boolean;
  sameSite?: "lax" | "strict" | "none";
  cookieDomain?: string;
  /** Use MongoDB ObjectIds for new ids (true for the real Mongo adapter). */
  useMongoObjectIds?: boolean;
  /** Session lifetime in seconds (defaults to Better Auth's 7 days). */
  sessionExpiresIn?: number;
  /** Disable Better Auth's built-in rate limiter (tests). */
  disableRateLimit?: boolean;
}

export interface AuthBundle {
  auth: Auth;
  googleEnabled: boolean;
  clientUrl: string;
  /** True when backed by the production MongoDB adapter (used for 503 mapping). */
  usesMongoDatabase: boolean;
}

/** Whether both Google OAuth credentials are present in the environment. */
export function isGoogleConfigured(): boolean {
  return Boolean(env.googleClientId && env.googleClientSecret);
}

function resolveGoogle(
  override: CreateAuthOptions["google"],
): GoogleCredentials | null {
  if (override === null) return null;
  if (override) return override;
  if (isGoogleConfigured()) {
    return { clientId: env.googleClientId, clientSecret: env.googleClientSecret };
  }
  return null;
}

/** Build a Better Auth instance. Exported so tests can inject an in-memory adapter. */
export function createAuth(options: CreateAuthOptions = {}): AuthBundle {
  const clientUrl = (options.clientUrl ?? env.clientUrl).replace(/\/+$/, "");
  const baseURL = (options.baseURL ?? env.betterAuthUrl).replace(/\/+$/, "");
  const trustedOrigins = options.trustedOrigins ?? env.corsOrigins;
  const google = resolveGoogle(options.google);
  const useSecureCookies = options.useSecureCookies ?? env.cookieSecure;
  const sameSite = options.sameSite ?? env.cookieSameSite;
  const cookieDomain = options.cookieDomain ?? env.cookieDomain;
  const useMongoAdapter = options.database === undefined;
  const useMongoObjectIds = options.useMongoObjectIds ?? useMongoAdapter;
  const secret = options.secret ?? env.authSecret;
  if (!secret) {
    throw new Error(
      "BETTER_AUTH_SECRET is required in production — set it in the deployment environment",
    );
  }

  const authOptions: BetterAuthOptions = {
    secret,
    baseURL,
    basePath: "/api/auth",
    trustedOrigins,
    database:
      options.database ??
      mongodbAdapter(lazyMongoDb(), {
        // Standalone MongoDB (no replica set) cannot run multi-document
        // transactions; Better Auth falls back to sequential writes.
        transaction: false,
      }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      maxPasswordLength: 128,
      // Assignment explicitly excludes email verification + password reset.
      requireEmailVerification: false,
    },
    ...(google
      ? {
          socialProviders: {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
            },
          },
        }
      : {}),
    user: {
      modelName: "users",
      fields: {
        // Existing Mongoose User model stores the profile photo as `avatarUrl`.
        image: "avatarUrl",
      },
    },
    session: {
      modelName: "sessions",
      ...(options.sessionExpiresIn !== undefined ? { expiresIn: options.sessionExpiresIn } : {}),
    },
    account: { modelName: "accounts" },
    verification: { modelName: "verifications" },
    advanced: {
      useSecureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: useSecureCookies,
        sameSite,
        path: "/",
        ...(cookieDomain
          ? {
              domain: cookieDomain,
            }
          : {}),
      },
      ...(cookieDomain
        ? { crossSubDomainCookies: { enabled: true, domain: cookieDomain } }
        : {}),
      // MongoDB ObjectIds keep Better Auth users compatible with every other
      // Mongoose model (`ownerId`, `guestId`, `hostId` are ObjectId refs).
      database: useMongoObjectIds ? { generateId: false } : undefined,
    },
    hooks: {
      before: async (ctx) => {
        // Defence in depth: the Express facade validates with the shared Zod
        // schema, and Better Auth's own /sign-up/email endpoint enforces the
        // same uppercase/lowercase/min-6 rule here.
        const input = ctx as unknown as {
          path?: string;
          body?: { password?: unknown };
        };
        if (input.path !== "/sign-up/email") return;
        const body = input.body;
        if (typeof body?.password !== "string") return;
        const result = passwordSchema.safeParse(body.password);
        if (result.success) return;
        throw new APIError("BAD_REQUEST", {
          code: "INVALID_PASSWORD",
          message:
            "Password must be at least 6 characters and include uppercase and lowercase letters",
        });
      },
    },
    onAPIError: {
      // OAuth callback failures (e.g. state mismatch, access denied) land on
      // the client login page with `?error=<code>` so the UI can explain them.
      errorURL: `${clientUrl}/login`,
    },
    ...(options.disableRateLimit ? { rateLimit: { enabled: false } } : {}),
    telemetry: { enabled: false },
    logger: { level: "error" },
  };

  const auth: Auth = betterAuth(authOptions);

  return { auth, googleEnabled: google !== null, clientUrl, usesMongoDatabase: useMongoAdapter };
}

let defaultBundle: AuthBundle | null = null;

/** Process-wide auth bundle (lazy so importing the app never opens a DB connection). */
export function getAuthBundle(): AuthBundle {
  if (!defaultBundle) defaultBundle = createAuth();
  return defaultBundle;
}
