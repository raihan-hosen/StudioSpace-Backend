import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  connectDatabase,
  databaseState,
  disconnectDatabase,
  isValidMongoUri,
  redactCredentials,
  redactUri,
} from "./db.js";
import { env } from "./env.js";

/**
 * Database lifecycle tests.
 *
 * These never require a running MongoDB: they cover the parts that must hold
 * in every environment — URI validation, credential redaction, the
 * non-blocking "no database" path, and production fail-fast. A live-connection
 * test is included but skipped automatically when no server is reachable.
 *
 * The credential-leak tests use a URI that *contains* credentials and assert
 * that neither logs nor thrown messages ever expose them.
 */

const ORIGINAL = { nodeEnv: env.nodeEnv, mongoUri: env.mongoUri };

after(() => {
  // Restore whatever the process started with.
  (env as { nodeEnv: string }).nodeEnv = ORIGINAL.nodeEnv;
  (env as { mongoUri: string }).mongoUri = ORIGINAL.mongoUri;
});

/** Capture console output produced by `fn`. */
function captureConsole(fn: () => void | Promise<void>): { lines: string[]; run: Promise<void> } {
  const lines: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  const record =
    (_level: "log" | "warn" | "error") =>
    (...args: unknown[]): void => {
      lines.push(args.map(String).join(" "));
    };
  console.log = record("log");
  console.warn = record("warn");
  console.error = record("error");
  const run = Promise.resolve(fn()).finally(() => {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  });
  return { lines, run };
}

test("redactUri strips credentials from a connection string", () => {
  assert.equal(
    redactUri("mongodb://alice:s3cr3t@db1.example.com:27017/studiospace"),
    "mongodb://***@db1.example.com:27017/studiospace",
  );
  assert.equal(
    redactUri("mongodb+srv://alice:s3cr3t@cluster.abc.mongodb.net/studiospace"),
    "mongodb+srv://***@cluster.abc.mongodb.net/studiospace",
  );
});

test("redactUri leaves credential-free URIs untouched", () => {
  const uri = "mongodb://127.0.0.1:27017/studiospace";
  assert.equal(redactUri(uri), uri);
});

test("redactCredentials scrubs a URI embedded in arbitrary text", () => {
  const message =
    'MongoServerError: failed to connect to host [db1:27017] user: alice — mongodb://alice:s3cr3t@db1:27017/x';
  const safe = redactCredentials(message);
  assert.ok(!safe.includes("s3cr3t"), `password leaked: ${safe}`);
  assert.ok(!safe.includes("alice"), `username leaked: ${safe}`);
  assert.ok(safe.includes("mongodb://***@"), safe);
});

test("isValidMongoUri accepts well-formed URIs and rejects junk", () => {
  assert.equal(isValidMongoUri("mongodb://127.0.0.1:27017/studiospace"), true);
  assert.equal(isValidMongoUri("mongodb://user:pass@host.example.com/db"), true);
  assert.equal(isValidMongoUri("mongodb+srv://cluster.abc.mongodb.net/db"), true);
  assert.equal(isValidMongoUri(""), false);
  assert.equal(isValidMongoUri("http://localhost:27017"), false);
  assert.equal(isValidMongoUri("mongodb://"), false);
  assert.equal(isValidMongoUri("not a uri"), false);
});

test("no MONGODB_URI: resolves, stays disconnected, and never logs a URI", async () => {
  (env as { mongoUri: string }).mongoUri = "";
  assert.equal(databaseState(), "disconnected");

  const { lines, run } = captureConsole(() => connectDatabase());
  await run;

  const output = lines.join("\n");
  assert.ok(output.includes("MONGODB_URI not set"), `unexpected output: ${output}`);
  assert.ok(!output.includes("mongodb://"), "no connection string should be logged");
  assert.equal(databaseState(), "disconnected");
});

test("malformed MONGODB_URI: warns and stays disconnected instead of throwing", async () => {
  (env as { mongoUri: string }).mongoUri = "postgres://nope";

  const { lines, run } = captureConsole(() => connectDatabase());
  await run;

  assert.ok(lines.join("\n").includes("malformed"), `unexpected output: ${lines.join("\n")}`);
  assert.equal(databaseState(), "disconnected");

  (env as { mongoUri: string }).mongoUri = ORIGINAL.mongoUri;
});

test("a failed connection never exposes credentials in logs or the thrown error", async () => {
  // Port 99999 is out of range, so the driver fails fast — but its message
  // can embed the connection string, which is exactly what we test for.
  const secret = "sup3r-secret-password";
  (env as { mongoUri: string }).mongoUri = `mongodb://app-user:${secret}@127.0.0.1:99999/studiospace`;

  const captured = captureConsole(async () => {
    await assert.rejects(
      () => connectDatabase(),
      (error: Error) => {
        assert.ok(
          !error.message.includes(secret),
          `password leaked into error message: ${error.message}`,
        );
        return true;
      },
      "connection to an unreachable/invalid target must reject",
    );
  });
  await captured.run;

  const output = captured.lines.join("\n");
  assert.ok(!output.includes(secret), `password leaked into logs: ${output}`);
  assert.equal(databaseState(), "disconnected");

  (env as { mongoUri: string }).mongoUri = ORIGINAL.mongoUri;
  await disconnectDatabase();
});

test("production refuses to start without MONGODB_URI", () => {
  (env as { nodeEnv: string }).nodeEnv = "production";
  (env as { mongoUri: string }).mongoUri = "";

  assert.throws(
    () => connectDatabase(),
    /MONGODB_URI is required in production/,
    "production must fail fast, not boot without a database",
  );

  (env as { nodeEnv: string }).nodeEnv = ORIGINAL.nodeEnv;
  (env as { mongoUri: string }).mongoUri = ORIGINAL.mongoUri;
});

test("production refuses to start with a malformed MONGODB_URI", () => {
  (env as { nodeEnv: string }).nodeEnv = "production";
  (env as { mongoUri: string }).mongoUri = "postgres://nope";

  assert.throws(() => connectDatabase(), /MONGODB_URI is malformed/);

  (env as { nodeEnv: string }).nodeEnv = ORIGINAL.nodeEnv;
  (env as { mongoUri: string }).mongoUri = ORIGINAL.mongoUri;
});

test("disconnectDatabase is safe when never connected", async () => {
  await disconnectDatabase();
  assert.equal(databaseState(), "disconnected");
});

test(
  "connects to a real MongoDB when one is configured",
  { skip: !process.env.MONGODB_URI ? "no MONGODB_URI in environment" : false },
  async () => {
    const { lines, run } = captureConsole(() => connectDatabase());
    await run;

    assert.equal(databaseState(), "connected");

    // Whatever we logged, the credentials in MONGODB_URI must not be in it.
    const output = lines.join("\n");
    const credentials = (process.env.MONGODB_URI ?? "").match(/\/\/([^@/]+)@/)?.[1];
    if (credentials) {
      assert.ok(!output.includes(credentials), `credentials leaked into logs: ${output}`);
    }
    assert.ok(output.includes("[db] connected"), output);

    await disconnectDatabase();
    assert.equal(databaseState(), "disconnected");
  },
);
