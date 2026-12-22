import { Router } from "express";

import type { AuthBundle } from "../auth.js";
import { env } from "../config/env.js";
import { createRequireAuth } from "../middleware/auth.js";
import { sendFailure, sendSuccess } from "../middleware/respond.js";
import { validateBody } from "../middleware/validate.js";
import { uploadImageSchema, type UploadImageInput } from "../shared/index.js";

/** 5 MB of decoded image data; larger payloads are rejected before any provider call. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_DATA_URL = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;

/**
 * Image uploads for listings.
 *
 * The browser sends a base64 data URL to this authenticated endpoint; the
 * server validates type/size and forwards it to imgbb with `IMGBB_API_KEY`.
 * The key never leaves the server. Only the resulting URL is stored in Mongo.
 */
export function createUploadsRouter(bundle: AuthBundle): Router {
  const router = Router();
  const requireAuth = createRequireAuth(bundle);

  router.post("/uploads/image", requireAuth, validateBody(uploadImageSchema), async (req, res, next) => {
    const { image, name } = req.body as UploadImageInput;
    const match = ALLOWED_DATA_URL.exec(image);
    if (!match) {
      sendFailure(
        res,
        "VALIDATION_ERROR",
        "image must be a base64 data URL of type image/png, image/jpeg, image/webp or image/gif",
      );
      return;
    }

    const base64 = match[2].replace(/\s/g, "");
    if (Buffer.from(base64, "base64").length > MAX_IMAGE_BYTES) {
      sendFailure(res, "PAYLOAD_TOO_LARGE", "Image must be 5 MB or smaller");
      return;
    }

    if (!env.imgbbApiKey) {
      sendFailure(
        res,
        "SERVICE_UNAVAILABLE",
        "Image uploads are not configured. Paste an image URL instead, or set IMGBB_API_KEY on the server.",
      );
      return;
    }

    try {
      const form = new FormData();
      form.append("image", base64);
      if (name) form.append("name", name);

      const providerResponse = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(env.imgbbApiKey)}`,
        { method: "POST", body: form, signal: AbortSignal.timeout(20_000) },
      );
      if (!providerResponse.ok) {
        sendFailure(res, "SERVICE_UNAVAILABLE", "The image provider rejected the upload. Please try again.");
        return;
      }

      const payload = (await providerResponse.json()) as {
        data?: { url?: string; display_url?: string };
      };
      const url = payload.data?.display_url ?? payload.data?.url;
      if (!url) {
        sendFailure(res, "SERVICE_UNAVAILABLE", "The image provider returned no URL. Please try again.");
        return;
      }
      sendSuccess(res, { url }, { status: 201 });
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "TimeoutError") {
        sendFailure(res, "SERVICE_UNAVAILABLE", "The image provider timed out. Please try again.");
        return;
      }
      next(error);
    }
  });

  return router;
}
