/**
 * The canonical StudioSpace data contract, vendored into the server so it
 * deploys without a shared workspace package.
 *
 * Client and server each keep an identical copy: enum values, entity shapes,
 * validators and the API envelope stay in sync across the two repositories.
 *
 * | Module        | Contents                                                     |
 * | ------------- | ------------------------------------------------------------ |
 * | `enums`       | Categories, booking statuses + transition rules, error codes  |
 * | `entities`    | Wire types: User, Studio, Booking, Review, Wishlist           |
 * | `schemas`     | Zod validators for every accepted input and list query        |
 * | `api`         | Success/failure envelopes, pagination, request-id constants   |
 *
 * See `docs/API.md` for the HTTP-level contract.
 */

export * from "./enums.js";
export * from "./entities.js";
export * from "./schemas.js";
export * from "./api.js";
