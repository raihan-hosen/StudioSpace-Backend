import {
  STUDIO_CATEGORIES,
  type PublicStudio,
  type Studio as StudioWire,
  type StudioCategory,
} from "../shared/index.js";
import { Schema, model, type ObjectId } from "mongoose";

/**
 * Studio listings.
 *
 * The shared `` entity type is the wire contract; this
 * file is the storage shape. `id`/`ownerId` are ObjectIds on disk and opaque
 * strings on the wire (see {@link toStudioWire}).
 *
 * Indexes (justified — each maps to a documented query):
 * - `{ ownerId: 1 }` — "my studios" / owner dashboard and the ownership check
 *   that pre-authorizes edits.
 * - `{ category: 1 }` — `GET /api/studios?category=…` filter.
 * - `{ "location.city": 1 }` — `GET /api/studios?city=…` filter.
 * - text index on `{ title, overview }` — `GET /api/studios?q=…` free-text
 *   search. One text index per collection, so keep it to these two fields.
 *
 * `rating`/`totalReviews` are denormalized aggregates maintained by the
 * review flow, never written by clients.
 */
export interface StudioLocationDoc {
  address: string;
  city: string;
  country: string;
  postalCode?: string | null;
  coordinates?: { lat: number; lng: number } | null;
}

export interface StudioDoc {
  _id: ObjectId;
  title: string;
  category: StudioCategory;
  hourlyRate: number;
  securityDeposit: number;
  maxCapacity: number;
  location: StudioLocationDoc;
  imageUrl?: string | null;
  gallery: string[];
  amenities: string[];
  overview: string;
  /** Stable ownership key — authorization compares this, never `ownerEmail`. */
  ownerId: ObjectId;
  /** Denormalized for display/list views only. */
  ownerEmail: string;
  ownerName: string;
  rating: number;
  totalReviews: number;
  /** Public visibility; false keeps it only in the owner's management view. */
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const coordinatesSchema = new Schema<{ lat: number; lng: number }>(
  {
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
  },
  { _id: false },
);

const locationSchema = new Schema<StudioLocationDoc>(
  {
    address: { type: String, required: true, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    country: { type: String, required: true, trim: true, uppercase: true, minlength: 2, maxlength: 2 },
    postalCode: { type: String, trim: true, maxlength: 20 },
    coordinates: { type: coordinatesSchema, _id: false },
  },
  { _id: false },
);

const studioSchema = new Schema<StudioDoc>(
  {
    title: { type: String, required: true, trim: true, minlength: 3, maxlength: 120 },
    category: { type: String, required: true, enum: [...STUDIO_CATEGORIES] },
    hourlyRate: { type: Number, required: true, min: 0 },
    securityDeposit: { type: Number, required: true, min: 0 },
    maxCapacity: { type: Number, required: true, min: 1 },
    location: { type: locationSchema, required: true },
    imageUrl: { type: String, trim: true, maxlength: 500 },
    gallery: { type: [String], default: [] },
    amenities: { type: [String], default: [] },
    overview: { type: String, required: true, trim: true, maxlength: 5000 },
    ownerId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    ownerEmail: { type: String, required: true, trim: true, lowercase: true },
    ownerName: { type: String, required: true, trim: true },
    rating: { type: Number, default: 0, min: 0, max: 5 },
    totalReviews: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, collection: "studios" },
);

studioSchema.index({ ownerId: 1 });
studioSchema.index({ category: 1 });
// Discovery filters/sorts (GET /api/studios).
studioSchema.index({ category: 1, createdAt: -1 });
studioSchema.index({ hourlyRate: 1, _id: 1 });
studioSchema.index({ maxCapacity: 1 });
studioSchema.index({ rating: -1, totalReviews: -1 });
// Featured listings: newest first, `_id` breaks ties so the order is stable.
studioSchema.index({ createdAt: -1, _id: -1 });
// Public browse filters out inactive listings.
studioSchema.index({ isActive: 1, createdAt: -1 });
studioSchema.index({ "location.city": 1 });
studioSchema.index(
  { title: "text", overview: "text" },
  { name: "studio_search_text", weights: { title: 5, overview: 1 } },
);

export const Studio = model<StudioDoc>("Studio", studioSchema, "studios");

/** Map a stored studio to the shared `Studio` wire shape. */
export function toStudioWire(doc: StudioDoc): StudioWire {
  const { location } = doc;
  return {
    id: doc._id.toString(),
    title: doc.title,
    category: doc.category,
    hourlyRate: doc.hourlyRate,
    securityDeposit: doc.securityDeposit,
    maxCapacity: doc.maxCapacity,
    location: {
      address: location.address,
      city: location.city,
      country: location.country,
      ...(location.postalCode ? { postalCode: location.postalCode } : {}),
      ...(location.coordinates
        ? { coordinates: { lat: location.coordinates.lat, lng: location.coordinates.lng } }
        : {}),
    },
    ...(doc.imageUrl ? { imageUrl: doc.imageUrl } : {}),
    gallery: doc.gallery ?? [],
    amenities: doc.amenities ?? [],
    overview: doc.overview,
    ownerId: doc.ownerId.toString(),
    ownerEmail: doc.ownerEmail,
    ownerName: doc.ownerName,
    rating: doc.rating,
    totalReviews: doc.totalReviews,
    isActive: doc.isActive !== false,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/**
 * Public listing shape for unauthenticated browse endpoints: everything the
 * marketplace UI needs, with owner identity/contact fields stripped.
 */
export function toPublicStudioWire(doc: StudioDoc): PublicStudio {
  const {
    ownerId: _ownerId,
    ownerEmail: _ownerEmail,
    ownerName: _ownerName,
    ...publicFields
  } = toStudioWire(doc);
  return publicFields;
}
