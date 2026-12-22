import type { User as UserWire } from "../shared/index.js";
import { fromNodeHeaders } from "better-auth/node";
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { toAuthUserWire, type AuthBundle } from "../auth.js";
import { databaseState } from "../config/db.js";
import { sendFailure } from "./respond.js";

/** Verified identity attached to `req.auth` by {@link createRequireAuth}. */
export interface AuthContext {
  user: UserWire;
  session: {
    id: string;
    expiresAt: string;
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set only by auth middleware from a server-verified Better Auth session. */
      auth?: AuthContext;
    }
  }
}

/**
 * Resolve the authenticated user from the request's Better Auth session cookie.
 * Returns `null` for missing, tampered or expired cookies — the caller never
 * supplies identity (no `userId`/`email` body or header is trusted).
 */
export async function resolveSession(
  bundle: AuthBundle,
  req: Request,
): Promise<AuthContext | null> {
  try {
    const session = await bundle.auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session) return null;
    return {
      user: toAuthUserWire(session.user),
      session: {
        id: session.session.id,
        expiresAt:
          session.session.expiresAt instanceof Date
            ? session.session.expiresAt.toISOString()
            : String(session.session.expiresAt),
      },
    };
  } catch (error) {
    // A disconnected production database is an availability problem, not an
    // auth failure (the rest of the app maps DB outages to 503 as well).
    if (bundle.usesMongoDatabase && databaseState() !== "connected") {
      throw Object.assign(new Error("Authentication store is unavailable"), {
        statusCode: 503,
        code: "SERVICE_UNAVAILABLE",
        cause: error,
      });
    }
    // Malformed cookie / driver error: treat as unauthenticated rather than 500.
    return null;
  }
}

/**
 * Auth middleware for protected routes. Responds `401 UNAUTHORIZED` when no
 * valid session cookie is present, otherwise attaches the verified identity to
 * `req.auth` and continues.
 */
export function createRequireAuth(bundle: AuthBundle): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    resolveSession(bundle, req)
      .then((context) => {
        if (!context) {
          sendFailure(res, "UNAUTHORIZED", "Authentication required");
          return;
        }
        req.auth = context;
        next();
      })
      .catch((error: unknown) => {
        const statusCode = (error as { statusCode?: number }).statusCode;
        if (statusCode === 503) {
          sendFailure(
            res,
            "SERVICE_UNAVAILABLE",
            "Authentication is temporarily unavailable — database offline",
          );
          return;
        }
        next(error);
      });
  };
}

/**
 * Ownership authorization for a single resource. Must run after
 * {@link createRequireAuth}.
 *
 * - `resolveOwnerId` returns the stored owner's id, or `null`/`undefined` when
 *   the resource does not exist (→ `404 NOT_FOUND`).
 * - A mismatch between the stored owner id and the verified session user id
 *   is `403 FORBIDDEN` — authenticated, but not allowed.
 */
export function requireOwnership(
  resolveOwnerId: (
    req: Request,
  ) => string | null | undefined | Promise<string | null | undefined>,
  options: { notFoundMessage?: string } = {},
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      sendFailure(res, "UNAUTHORIZED", "Authentication required");
      return;
    }
    const userId = req.auth.user.id;

    Promise.resolve()
      .then(() => resolveOwnerId(req))
      .then((ownerId) => {
        if (!ownerId) {
          sendFailure(
            res,
            "NOT_FOUND",
            options.notFoundMessage ?? "The requested resource does not exist",
          );
          return;
        }
        if (ownerId !== userId) {
          sendFailure(res, "FORBIDDEN", "You do not have permission to modify this resource");
          return;
        }
        next();
      })
      .catch(next);
  };
}
