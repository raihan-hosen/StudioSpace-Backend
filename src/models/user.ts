import type { User as UserWire } from "@studiospace/shared";
import { Schema, model, type ObjectId } from "mongoose";

/**
 * User accounts.
 *
 * **Authorization identity is `id`** (the `_id` hex). `email` exists for
 * login lookup, uniqueness and display only — ownership checks (`ownerId`,
 * `guestId`, `hostId`) must never compare against it, because emails can be
 * displayed, denormalized into other collections, or (in theory) change.
 *
 * Indexes (justified):
 * - unique `{ email: 1 }` — login lookup + the uniqueness invariant that
 *   prevents duplicate accounts. This is *the* email index the contract
 *   allows: it serves lookup, never authorization.
 */
export interface UserDoc {
  _id: ObjectId;
  /** Lowercased login address — display/lookup/unique only, never an authz key. */
  email: string;
  name: string;
  avatarUrl?: string | null;
  /** Maintained by Better Auth; StudioSpace has no email-verification workflow. */
  emailVerified?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email must be a valid address"],
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    avatarUrl: { type: String, trim: true },
    emailVerified: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "users" },
);

export const User = model<UserDoc>("User", userSchema, "users");

/** Map a stored user to the shared `User` wire shape. */
export function toUserWire(doc: UserDoc): UserWire {
  return {
    id: doc._id.toString(),
    email: doc.email,
    name: doc.name,
    ...(doc.avatarUrl ? { avatarUrl: doc.avatarUrl } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}
