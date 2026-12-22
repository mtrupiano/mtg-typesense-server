import {test} from "node:test";
import assert from "node:assert/strict";
import pino from "pino";

import {serializeError} from "../utils/logger.js";
import makeClient from "../utils/typesenseClient.js";

test("logged Typesense errors do not contain the API key", async () => {
  process.env.TYPESENSE_URL = "127.0.0.1";
  process.env.TYPESENSE_PORT = "1"; // nothing listens here
  process.env.TYPESENSE_API_KEY = "canary-secret";
  const client = makeClient({numRetries: 0, logLevel: "silent"});
  const err = await client.collections("cards").retrieve().catch((e) => e);
  assert.ok(err instanceof Error);

  let output = "";
  const log = pino({serializers: {err: serializeError}}, {write: (s) => (output += s)});
  log.child({runId: "r1"}).error({err}, "scrape failed");

  assert.doesNotMatch(output, /canary-secret/);
  assert.equal(JSON.parse(output).err.code, "ECONNREFUSED");
});

test("nested errors are reduced to safe fields too", () => {
  const inner = Object.assign(new Error("inner"), {config: {headers: {key: "canary-secret"}}});
  const result = serializeError(new AggregateError([inner], "outer"));

  assert.doesNotMatch(JSON.stringify(result), /canary-secret/);
  assert.equal(result.errors[0].message, "inner");
});
