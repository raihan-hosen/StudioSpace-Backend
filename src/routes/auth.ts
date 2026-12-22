import { loginSchema, registerSchema, safeRedirectPath } from "../shared/index.js";
import { fromNodeHeaders } from "better-auth/node";
import { Router, type Response } from "express";

import { toAuthUserWire, type AuthBundle } from "../auth.js";
import { createCsrfProtection } from "../middleware/csrf.js";
import { createRequireAuth } from "../middleware/auth.js";
import { sendFailure, sendSuccess, sendValidationError } from "../middleware/respond.js";
import { validateBody } from "../middleware/validate.js";

interface BetterAuthErrorLike {
  statusCode?: number;
  status?: string;
  body?: { code?: string; message?: string };
  message?: string;
}

/** Copy Better Auth's Set-Cookie headers (session / OAuth state) onto the Express response. */
function forwardSetCookies(headers: Headers | undefined, res: Response): void {
  if (!headers || typeof headers.getSetCookie !== "function") return;
  for (const cookie of headers.getSetCookie()) {
    res.append("Set-Cookie", cookie);
  }
}

function asAuthError(error: unknown): BetterAuthErrorLike {
  return typeof error === "object" && error !== null ? (error as BetterAuthErrorLike) : {};
}

function loginErrorUrl(clientUrl: string, errorCode: string, redirect: string): string {
  const url = new URL("/login", clientUrl);
  url.searchParams.set("error", errorCode);
  url.searchParams.set("redirect", redirect);
  return url.toString();
}

/**
 * Base URL for Better Auth's OAuth error redirect. It must NOT already carry an
 * `error` param: Better Auth appends the real provider error (e.g.
 * `access_denied`, `redirect_uri_mismatch`, `state_not_found`), and a duplicate
 * would make the login page read the wrong (first) value.
 */
function loginCallbackErrorUrl(clientUrl: string, redirect: string): string {
  const url = new URL("/login", clientUrl);
  url.searchParams.set("redirect", redirect);
  return url.toString();
}

/**
 * Auth endpoints. Registration / login / logout are thin facades over Better
 * Auth (`auth.api.*`) so responses use the standard `{ data, meta }` envelope
 * and validation uses the shared Zod schemas. Better Auth's own endpoints
 * (`/api/auth/callback/google`, `/api/auth/get-session`, …) remain mounted.
 */
export function createAuthRouter(bundle: AuthBundle, allowedOrigins: readonly string[]): Router {
  const router = Router();
  const csrf = createCsrfProtection(allowedOrigins);
  const requireAuth = createRequireAuth(bundle);

  /** Public auth configuration the client needs to render the Google button. */
  router.get("/providers", (_req, res) => {
    sendSuccess(res, {
      emailPassword: true,
      google: bundle.googleEnabled,
    });
  });

  router.post("/register", csrf, validateBody(registerSchema), async (req, res) => {
    const { name, email, photoUrl, password } = req.body as {
      name: string;
      email: string;
      photoUrl?: string;
      password: string;
    };

    try {
      const result = await bundle.auth.api.signUpEmail({
        body: {
          name,
          email,
          password,
          ...(photoUrl ? { image: photoUrl } : {}),
        },
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      forwardSetCookies(result.headers, res);
      // Never return the raw session token — it lives only in the HTTPOnly cookie.
      sendSuccess(res, { user: toAuthUserWire(result.response.user) }, { status: 201 });
    } catch (error: unknown) {
      const authError = asAuthError(error);
      const code = authError.body?.code;
      if (code === "USER_ALREADY_EXISTS" || authError.statusCode === 422 || authError.statusCode === 409) {
        sendFailure(res, "CONFLICT", "An account with this email already exists");
        return;
      }
      if (code === "INVALID_PASSWORD" || code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG") {
        sendValidationError(res, [
          {
            path: "password",
            message:
              authError.body?.message ??
              "Password must be at least 6 characters and include uppercase and lowercase letters",
          },
        ]);
        return;
      }
      if (bundle.usesMongoDatabase) {
        sendFailure(res, "SERVICE_UNAVAILABLE", "Authentication is temporarily unavailable");
        return;
      }
      console.error("[auth] registration failed:", authError.message ?? "unknown error");
      sendFailure(res, "INTERNAL_ERROR", "Internal server error");
    }
  });

  router.post("/login", csrf, validateBody(loginSchema), async (req, res) => {
    const { email, password } = req.body as { email: string; password: string };

    try {
      const result = await bundle.auth.api.signInEmail({
        body: { email, password },
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      forwardSetCookies(result.headers, res);
      sendSuccess(res, { user: toAuthUserWire(result.response.user) });
    } catch (error: unknown) {
      const authError = asAuthError(error);
      const status = authError.statusCode;
      // Do not reveal whether the email exists; all credential failures are 401.
      if (status === 401 || status === 403 || authError.body?.code === "INVALID_EMAIL_OR_PASSWORD") {
        sendFailure(res, "UNAUTHORIZED", "Invalid email or password");
        return;
      }
      if (bundle.usesMongoDatabase) {
        sendFailure(res, "SERVICE_UNAVAILABLE", "Authentication is temporarily unavailable");
        return;
      }
      console.error("[auth] login failed:", authError.message ?? "unknown error");
      sendFailure(res, "INTERNAL_ERROR", "Internal server error");
    }
  });

  router.get("/me", requireAuth, (req, res) => {
    // req.auth was derived from the verified server-side session, never the body.
    sendSuccess(res, { user: req.auth?.user });
  });

  router.post("/logout", csrf, async (req, res) => {
    try {
      const result = await bundle.auth.api.signOut({
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      forwardSetCookies(result.headers, res);
      sendSuccess(res, { success: true });
    } catch (error: unknown) {
      const authError = asAuthError(error);
      console.error("[auth] logout failed:", authError.message ?? "unknown error");
      sendFailure(res, "INTERNAL_ERROR", "Internal server error");
    }
  });

  /**
   * Starts Google OAuth with a top-level redirect. `redirect` is sanitised to
   * a same-origin path and carried through Better Auth as `callbackURL`; state
   * and PKCE cookies are set HTTPOnly by Better Auth.
   */
  router.get("/google", async (req, res) => {
    const rawRedirect = typeof req.query.redirect === "string" ? req.query.redirect : undefined;
    const redirect = safeRedirectPath(rawRedirect);

    if (!bundle.googleEnabled) {
      res.redirect(302, loginErrorUrl(bundle.clientUrl, "google_not_configured", redirect));
      return;
    }

    try {
      const result = await bundle.auth.api.signInSocial({
        body: {
          provider: "google",
          callbackURL: `${bundle.clientUrl}${redirect}`,
          errorCallbackURL: loginCallbackErrorUrl(bundle.clientUrl, redirect),
        },
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      if (!result.response?.url) {
        res.redirect(302, loginErrorUrl(bundle.clientUrl, "google", redirect));
        return;
      }
      forwardSetCookies(result.headers, res);
      res.redirect(302, result.response.url);
    } catch (error: unknown) {
      const authError = asAuthError(error);
      console.error("[auth] google sign-in failed:", authError.message ?? "unknown error");
      const code =
        (error as { code?: unknown } | null)?.code === "SERVICE_UNAVAILABLE"
          ? "google_unavailable"
          : "google";
      res.redirect(302, loginErrorUrl(bundle.clientUrl, code, redirect));
    }
  });

  return router;
}
