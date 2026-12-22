/**
 * Contract tests: every payload the API must reject, and the happy paths it
 * must accept. These run against the shared schemas directly, so a regression
 * in validation is caught here rather than at the HTTP boundary.
 *
 * Run with: `npm test --workspace server`
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createReviewSchema as addReviewSchema,
  createBookingSchema,
  createStudioSchema,
  listStudiosQuerySchema,
  loginSchema,
  registerSchema,
  safeRedirectPath,
  updateBookingStatusSchema,
  updateStudioSchema,
} from "./schemas.js";
import { canTransition, STUDIO_CATEGORIES } from "./enums.js";

/** A minimal valid studio payload; override one field at a time to break it. */
const validStudio = {
  title: "Sunny Lofts Photo Studio",
  category: "photography",
  hourlyRate: 45,
  securityDeposit: 200,
  maxCapacity: 12,
  location: { address: "1 Main St", city: "Austin", country: "US" },
  overview: "A bright daylight studio with north-facing windows.",
};

/** A minimal valid booking payload. */
const validBooking = {
  studioId: "a1b2c3d4e5f6a1b2c3d4e5f6",
  bookingDate: "2026-12-25",
  startTime: "10:00",
  endTime: "12:00",
};

type Parseable = {
  safeParse: (
    v: unknown,
  ) =>
    | { success: true; data: unknown }
    | { success: false; error: { issues: Array<{ path: readonly unknown[]; message: string }> } };
};

function expectReject(payload: unknown, schema: Parseable, expectedPath?: string): void {
  const result = schema.safeParse(payload);
  assert.equal(result.success, false, `expected rejection, got ${JSON.stringify(payload)}`);
  if (expectedPath !== undefined) {
    assert.ok(result.success === false, "unreachable: narrowing above");
    const flat = result.error.issues.map((i) => i.path.join("."));
    assert.ok(
      flat.includes(expectedPath),
      `expected an issue on path "${expectedPath}", got [${flat.join(", ")}]`,
    );
  }
}

describe("createStudioSchema", () => {
  it("accepts a valid payload", () => {
    const result = createStudioSchema.safeParse(validStudio);
    assert.equal(result.success, true);
  });

  it("applies defaults for gallery and amenities", () => {
    const parsed = createStudioSchema.parse(validStudio);
    assert.deepEqual(parsed.gallery, []);
    assert.deepEqual(parsed.amenities, []);
  });

  it("rejects an unsupported category", () => {
    expectReject({ ...validStudio, category: "pottery" }, createStudioSchema, "category");
  });

  it("rejects an empty/whitespace title", () => {
    expectReject({ ...validStudio, title: "   " }, createStudioSchema, "title");
    expectReject({ ...validStudio, title: "" }, createStudioSchema, "title");
  });

  it("rejects a title shorter than 3 characters", () => {
    expectReject({ ...validStudio, title: "ab" }, createStudioSchema, "title");
  });

  it("rejects an empty overview", () => {
    expectReject({ ...validStudio, overview: "" }, createStudioSchema, "overview");
  });

  it("rejects negative and non-positive hourlyRate", () => {
    expectReject({ ...validStudio, hourlyRate: -5 }, createStudioSchema, "hourlyRate");
    expectReject({ ...validStudio, hourlyRate: 0 }, createStudioSchema, "hourlyRate");
  });

  it("rejects NaN and Infinity hourlyRate", () => {
    expectReject({ ...validStudio, hourlyRate: NaN }, createStudioSchema, "hourlyRate");
    expectReject({ ...validStudio, hourlyRate: Infinity }, createStudioSchema, "hourlyRate");
  });

  it("rejects a string hourlyRate (no coercion in JSON bodies)", () => {
    expectReject({ ...validStudio, hourlyRate: "45" }, createStudioSchema, "hourlyRate");
  });

  it("rejects a negative securityDeposit", () => {
    expectReject({ ...validStudio, securityDeposit: -1 }, createStudioSchema, "securityDeposit");
  });

  it("rejects non-integer or out-of-range maxCapacity", () => {
    expectReject({ ...validStudio, maxCapacity: 2.5 }, createStudioSchema, "maxCapacity");
    expectReject({ ...validStudio, maxCapacity: 0 }, createStudioSchema, "maxCapacity");
  });

  it("rejects unknown keys", () => {
    expectReject({ ...validStudio, ownerEmail: "evil@example.com" }, createStudioSchema);
  });

  it("rejects a malformed location", () => {
    expectReject(
      { ...validStudio, location: { address: "1 Main St", city: "Austin", country: "USA" } },
      createStudioSchema,
      "location.country",
    );
    expectReject(
      { ...validStudio, location: { address: " ", city: "Austin", country: "US" } },
      createStudioSchema,
      "location.address",
    );
  });
});

describe("updateStudioSchema", () => {
  it("accepts a partial payload", () => {
    const result = updateStudioSchema.safeParse({ title: "Renamed Studio" });
    assert.equal(result.success, true);
  });

  it("rejects an empty object", () => {
    expectReject({}, updateStudioSchema);
  });

  it("does not inject defaults for omitted fields", () => {
    const parsed = updateStudioSchema.parse({ title: "Renamed Studio" });
    assert.deepEqual(Object.keys(parsed), ["title"]);
    assert.ok(!("hourlyRate" in parsed), "hourlyRate must be absent, not defaulted");
    assert.ok(!("gallery" in parsed), "gallery must be absent, not defaulted");
  });

  it("still enforces field rules on provided fields", () => {
    expectReject({ hourlyRate: -1 }, updateStudioSchema, "hourlyRate");
    expectReject({ title: "  " }, updateStudioSchema, "title");
    expectReject({ category: "jazz" }, updateStudioSchema, "category");
  });

  it("rejects unknown keys", () => {
    expectReject({ rating: 5 }, updateStudioSchema);
  });
});

describe("createBookingSchema", () => {
  it("accepts a valid payload", () => {
    assert.equal(createBookingSchema.safeParse(validBooking).success, true);
  });

  it("rejects a reversed time range", () => {
    expectReject(
      { ...validBooking, startTime: "14:00", endTime: "12:00" },
      createBookingSchema,
      "endTime",
    );
  });

  it("rejects a zero-length time range", () => {
    expectReject(
      { ...validBooking, endTime: "10:00" },
      createBookingSchema,
      "endTime",
    );
  });

  it("rejects malformed times", () => {
    expectReject({ ...validBooking, startTime: "25:00" }, createBookingSchema, "startTime");
    expectReject({ ...validBooking, startTime: "9:00" }, createBookingSchema, "startTime");
    expectReject({ ...validBooking, endTime: "10:00:00" }, createBookingSchema, "endTime");
  });

  it("rejects malformed or impossible dates", () => {
    expectReject({ ...validBooking, bookingDate: "25/12/2026" }, createBookingSchema, "bookingDate");
    expectReject({ ...validBooking, bookingDate: "2026-02-31" }, createBookingSchema, "bookingDate");
    expectReject({ ...validBooking, bookingDate: "2026-12-25T10:00:00Z" }, createBookingSchema, "bookingDate");
  });

  it("rejects an empty studioId", () => {
    expectReject({ ...validBooking, studioId: "  " }, createBookingSchema, "studioId");
  });

  it("rejects unknown keys (rate tampering)", () => {
    expectReject({ ...validBooking, hourlyRate: 1 }, createBookingSchema);
    expectReject({ ...validBooking, status: "Confirmed" }, createBookingSchema);
  });
});

describe("updateBookingStatusSchema", () => {
  it("accepts a known status", () => {
    assert.equal(updateBookingStatusSchema.safeParse({ status: "Confirmed" }).success, true);
  });

  it("rejects unsupported statuses", () => {
    expectReject({ status: "Refunded" }, updateBookingStatusSchema, "status");
    expectReject({ status: "pending" }, updateBookingStatusSchema, "status");
    expectReject({ status: "Pending " }, updateBookingStatusSchema, "status");
  });

  it("rejects unknown keys", () => {
    expectReject({ status: "Confirmed", totalAmount: 1 }, updateBookingStatusSchema);
  });
});

describe("addReviewSchema", () => {
  it("accepts a valid payload", () => {
    assert.equal(addReviewSchema.safeParse({ studioId: "abc123", rating: 5 }).success, true);
  });

  it("accepts a valid payload with comment", () => {
    assert.equal(
      addReviewSchema.safeParse({ studioId: "abc123", rating: 4, comment: "Great light." }).success,
      true,
    );
  });

  it("rejects out-of-range or non-integer ratings", () => {
    expectReject({ studioId: "abc123", rating: 6 }, addReviewSchema, "rating");
    expectReject({ studioId: "abc123", rating: 0 }, addReviewSchema, "rating");
    expectReject({ studioId: "abc123", rating: 4.5 }, addReviewSchema, "rating");
  });

  it("rejects a whitespace-only comment", () => {
    expectReject({ studioId: "abc123", rating: 4, comment: "   " }, addReviewSchema, "comment");
  });
});

describe("listStudiosQuerySchema", () => {
  it("applies pagination defaults", () => {
    const parsed = listStudiosQuerySchema.parse({});
    assert.equal(parsed.page, 1);
    assert.equal(parsed.limit, 20);
  });

  it("coerces numeric strings from the query string", () => {
    const parsed = listStudiosQuerySchema.parse({ page: "3", limit: "50" });
    assert.equal(parsed.page, 3);
    assert.equal(parsed.limit, 50);
  });

  it("rejects junk page/limit values", () => {
    expectReject({ page: "abc" }, listStudiosQuerySchema, "page");
    expectReject({ page: "0" }, listStudiosQuerySchema, "page");
    expectReject({ limit: "-1" }, listStudiosQuerySchema, "limit");
    expectReject({ limit: "1000" }, listStudiosQuerySchema, "limit");
  });

  it("rejects unsupported category filters", () => {
    expectReject({ category: "jazz" }, listStudiosQuerySchema, "category");
  });

  it("accepts and coerces discovery filters", () => {
    const parsed = listStudiosQuerySchema.parse({
      q: "  northlight  ",
      category: "photography",
      minRate: "50",
      maxRate: "120",
      minCapacity: "10",
      location: "Brooklyn",
      sort: "rate-asc",
      page: "2",
      limit: "12",
    });
    assert.equal(parsed.q, "northlight");
    assert.equal(parsed.minRate, 50);
    assert.equal(parsed.maxRate, 120);
    assert.equal(parsed.minCapacity, 10);
    assert.equal(parsed.sort, "rate-asc");
  });

  it("defaults sort and treats empty numeric filters as absent", () => {
    const parsed = listStudiosQuerySchema.parse({ minRate: "", maxRate: "", sort: undefined });
    assert.equal(parsed.sort, "newest");
    assert.equal(parsed.minRate, undefined);
    assert.equal(parsed.maxRate, undefined);
  });

  it("rejects invalid discovery filters", () => {
    expectReject({ sort: "cheapest" }, listStudiosQuerySchema, "sort");
    expectReject({ minRate: "-1" }, listStudiosQuerySchema, "minRate");
    expectReject({ minCapacity: "0" }, listStudiosQuerySchema, "minCapacity");
    expectReject(
      { minRate: "100", maxRate: "50" },
      listStudiosQuerySchema,
      "maxRate",
    );
  });
});

describe("auth schemas", () => {
  const validRegister = {
    name: "Ada Lovelace",
    email: "Ada@Example.com",
    photoUrl: "https://cdn.example.com/ada.jpg",
    password: "Passw0rd",
  };

  it("accepts a valid registration and normalises email/optional photo", () => {
    const parsed = registerSchema.parse(validRegister);
    assert.equal(parsed.email, "ada@example.com");
    assert.equal(parsed.photoUrl, "https://cdn.example.com/ada.jpg");
    assert.equal(registerSchema.parse({ ...validRegister, photoUrl: "" }).photoUrl, undefined);
    assert.equal(registerSchema.parse({ ...validRegister, photoUrl: undefined }).photoUrl, undefined);
  });

  it("enforces uppercase, lowercase and minimum length on passwords", () => {
    expectReject({ ...validRegister, password: "lowercase1" }, registerSchema, "password");
    expectReject({ ...validRegister, password: "UPPERCASE1" }, registerSchema, "password");
    expectReject({ ...validRegister, password: "Abc12" }, registerSchema, "password");
    expectReject({ ...validRegister, password: "abcdef" }, registerSchema, "password");
    assert.equal(registerSchema.safeParse({ ...validRegister, password: "Abcdef" }).success, true);
  });

  it("rejects invalid photo URLs and unknown registration keys", () => {
    expectReject({ ...validRegister, photoUrl: "javascript:alert(1)" }, registerSchema, "photoUrl");
    expectReject({ ...validRegister, role: "admin" }, registerSchema);
  });

  it("validates login without applying the registration password policy", () => {
    assert.equal(loginSchema.safeParse({ email: "ada@example.com", password: "abcdef" }).success, true);
    expectReject({ email: "not-an-email", password: "x" }, loginSchema, "email");
    expectReject({ email: "ada@example.com", password: "" }, loginSchema, "password");
    expectReject({ email: "ada@example.com", password: "x", rememberMe: true }, loginSchema);
  });

  it("sanitises post-login redirect destinations", () => {
    assert.equal(safeRedirectPath("/account"), "/account");
    assert.equal(safeRedirectPath("/studios/abc?saved=1"), "/studios/abc?saved=1");
    assert.equal(safeRedirectPath(undefined), "/account");
    assert.equal(safeRedirectPath("https://evil.example/account"), "/account");
    assert.equal(safeRedirectPath("//evil.example/account"), "/account");
    assert.equal(safeRedirectPath("/\\evil.example"), "/account");
    assert.equal(safeRedirectPath("javascript:alert(1)"), "/account");
  });
});

describe("shared enums", () => {
  it("exposes exactly the six canonical categories", () => {
    assert.deepEqual([...STUDIO_CATEGORIES], [
      "photography",
      "film",
      "audio",
      "post-production",
      "rehearsal",
      "event",
    ]);
  });

  it("allows only legal booking transitions", () => {
    assert.equal(canTransition("Pending", "Confirmed"), true);
    assert.equal(canTransition("Pending", "Cancelled"), true);
    assert.equal(canTransition("Confirmed", "Completed"), true);
    assert.equal(canTransition("Completed", "Pending"), false);
    assert.equal(canTransition("Completed", "Cancelled"), false);
    assert.equal(canTransition("Cancelled", "Confirmed"), false);
  });
});
