import type { ApiErrorDetail } from "@studiospace/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ZodType, ZodError } from "zod";

import { sendValidationError } from "./respond";

/**
 * Zod validation middleware.
 *
 * Parses the request with the canonical schema from `@studiospace/shared` and
 * either forwards the **parsed** value (defaults applied, strings trimmed,
 * query numbers coerced) or fails the request with a `VALIDATION_ERROR`
 * carrying one `details` entry per problem.
 *
 * - Body: parsed value replaces `req.body`, so handlers only ever see valid
 *   input typed by the schema.
 * - Query: Express 5 exposes `req.query` through a getter that cannot be
 *   assigned, so the parsed value is stored on `res.locals.query` and read
 *   back with {@link validatedQuery}.
 */
function issuesToDetails(error: ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

/** Validate `req.body`, replacing it with the parsed (typed) value. */
export function validateBody<S extends ZodType>(schema: S): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      sendValidationError(res, issuesToDetails(result.error));
      return;
    }
    req.body = result.data;
    next();
  };
}

/** Validate `req.query`; the parsed value lives on `res.locals.query`. */
export function validateQuery<S extends ZodType>(schema: S): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Reading req.query is fine in Express 5 — only assigning to it is not.
    const result = schema.safeParse(req.query);
    if (!result.success) {
      sendValidationError(res, issuesToDetails(result.error));
      return;
    }
    res.locals.query = result.data;
    next();
  };
}

/**
 * Read the value produced by {@link validateQuery} in a route handler:
 * `const q = validatedQuery<ListStudiosQuery>(res)`.
 */
export function validatedQuery<S>(res: Response): S {
  return res.locals.query as S;
}
