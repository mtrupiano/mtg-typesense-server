import {test, before, after, beforeEach} from "node:test";
import assert from "node:assert/strict";

import runScrape, {
  describeError,
  getScrapeStatus,
  ScrapeAlreadyRunningError,
} from "../utils/runScrape.js";
import {
  makeCards,
  startFakeHeartbeat,
  startFakeScryfall,
  startFakeTypesense,
} from "./helpers.js";

// Full pipeline against local fakes: Scryfall metadata → gzipped JSONL
// download → gunzip → parse → Typesense import, plus heartbeat pings.

const CARD_COUNT = 230;
let scryfall;
let heartbeat;

before(async () => {
  scryfall = await startFakeScryfall(makeCards(CARD_COUNT));
  heartbeat = await startFakeHeartbeat();
  process.env.SCRYFALL_BULK_DATA_URL = scryfall.bulkDataUrl;
  process.env.HEALTHCHECK_PING_URL = heartbeat.url;
  process.env.TYPESENSE_URL = "127.0.0.1";
  process.env.TYPESENSE_API_KEY = "test-key";
});

after(async () => {
  await scryfall.close();
  await heartbeat.close();
});

beforeEach(() => {
  heartbeat.pings.length = 0;
});

test("creates the collection, imports all cards and pings start + success", async (t) => {
  const typesense = await startFakeTypesense();
  t.after(() => typesense.close());
  process.env.TYPESENSE_PORT = String(typesense.port);

  const result = await runScrape("test");

  assert.equal(result.totalSuccess, CARD_COUNT);
  assert.equal(result.totalFail, 0);
  assert.equal(typesense.state.collectionExists, true);
  assert.equal(typesense.state.documents.size, CARD_COUNT);
  assert.equal(typesense.state.documents.get("card-7").name, "Test Card 7");

  assert.deepEqual(heartbeat.pings.map((p) => p.path), [
    "/ping/test-check/start",
    "/ping/test-check",
  ]);
  assert.match(heartbeat.pings[1].body, new RegExp(`upserted=${CARD_COUNT} failed=0`));

  const {running, lastRun} = getScrapeStatus();
  assert.equal(running, null);
  assert.equal(lastRun.ok, true);
  assert.equal(lastRun.runId, result.runId);
});

test("reports documents Typesense rejects without failing the run", async (t) => {
  const typesense = await startFakeTypesense({
    collectionExists: true,
    failIds: ["card-3", "card-150"],
  });
  t.after(() => typesense.close());
  process.env.TYPESENSE_PORT = String(typesense.port);

  const result = await runScrape("test");

  assert.equal(result.totalSuccess, CARD_COUNT - 2);
  assert.equal(result.totalFail, 2);
  assert.equal(heartbeat.pings.at(-1).path, "/ping/test-check");
});

test("refuses to start a second scrape while one is running", async (t) => {
  const typesense = await startFakeTypesense();
  t.after(() => typesense.close());
  process.env.TYPESENSE_PORT = String(typesense.port);

  const first = runScrape("test");
  await assert.rejects(runScrape("test"), ScrapeAlreadyRunningError);
  await first;
});

test("on failure: rejects, records the error and pings /fail", async (t) => {
  // Start and immediately stop a fake to get a port nothing listens on
  const typesense = await startFakeTypesense();
  await typesense.close();
  process.env.TYPESENSE_PORT = String(typesense.port);
  t.after(() => {});

  await assert.rejects(runScrape("test"));

  const {lastRun} = getScrapeStatus();
  assert.equal(lastRun.ok, false);
  assert.match(lastRun.error, /ECONNREFUSED/);
  assert.deepEqual(heartbeat.pings.map((p) => p.path), [
    "/ping/test-check/start",
    "/ping/test-check/fail",
  ]);
  assert.match(heartbeat.pings[1].body, /ECONNREFUSED/);
});

test("describeError unpacks empty AggregateErrors", () => {
  const inner = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8108"), {
    code: "ECONNREFUSED",
  });
  const agg = Object.assign(new AggregateError([inner], ""), {code: "ECONNREFUSED"});

  assert.equal(
    describeError(agg),
    "ECONNREFUSED; ECONNREFUSED connect ECONNREFUSED 127.0.0.1:8108"
  );
  assert.equal(describeError(new Error("plain")), "plain");
});
