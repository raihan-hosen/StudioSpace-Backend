import type { NextFunction, Request, RequestHandler, Response } from "express";

import { sendFailure } from "./respond.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Same-origin CSRF guard for state-changing requests on our Express routes.
 *
 * The session cookie is `SameSite=Lax` by default (blocks cross-site POST),
 * but cross-site deployments use `SameSite=None; Secure`, where browser
 * automatic cookie attachment is not enough. For every unsafe method:
 *
 * - If `Origin` is present it must be one of the exact allowed origins.
 * - Otherwise a present `Sec-Fetch-Site` must be same-origin/same-site/none.
 * - Otherwise a present `Referer` must be from an allowed origin.
 * - If none of those browser headers exist the request is a non-browser client
 *   (curl/server), which a browser cannot CSRF — it is allowed through.
 *
 * Better Auth's own handler applies its own Origin / Fetch-Metadata checks to
 * the endpoints it serves; this middleware covers the Express facade routes.
 */
export function createCsrfProtection(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(
    allowedOrigins.map(originOf).filter((origin): origin is string => origin !== null),
  );

  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const origin = req.header("origin");
    if (origin !== undefined) {
      const normalized = originOf(origin);
      if (normalized === null || !allowed.has(normalized)) {
        sendFailure(res, "FORBIDDEN", "Cross-site request blocked");
        return;
      }
      next();
      return;
    }

    const fetchSite = req.header("sec-fetch-site");
    if (
      fetchSite !== undefined &&
      fetchSite !== "same-origin" &&
      fetchSite !== "same-site" &&
      fetchSite !== "none"
    ) {
      sendFailure(res, "FORBIDDEN", "Cross-site request blocked");
      return;
    }

    const referer = req.header("referer");
    if (referer !== undefined) {
      const normalized = originOf(referer);
      if (normalized === null || !allowed.has(normalized)) {
        sendFailure(res, "FORBIDDEN", "Cross-site request blocked");
        return;
      }
    }

    next();
  };
}
