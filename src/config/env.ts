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

/** Typed, validated view of the environment. All values come from .env — no secrets in code. */
export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: readPort(),
  /** Empty string means "not configured" — the server still boots without a database. */
  mongoUri: process.env.MONGODB_URI?.trim() ?? "",
  corsOrigins: readList(process.env.CORS_ORIGINS, ["http://localhost:3000"]),
  jwtSecret: process.env.JWT_SECRET?.trim() ?? "",
  imageHostBaseUrl: process.env.IMAGE_HOST_BASE_URL?.trim() ?? "",
} as const;

export type Env = typeof env;
