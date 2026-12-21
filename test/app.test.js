import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

import {createApp} from "../app.js";
import {ScrapeAlreadyRunningError} from "../utils/runScrape.js";

const KEY = "test-run-scrape-key";
const keyHashes = {[createHash("sha256").update(KEY).digest("hex")]: true};

const healthyClient = {
  health: {retrieve: async () => ({ok: true})},
  collections: () => ({retrieve: async () => ({num_documents: 42})}),
};
const unreachableClient = {
  health: {retrieve: async () => Promise.reject(new Error("ECONNREFUSED"))},
  collections: () => ({retrieve: async () => Promise.reject(new Error("unreachable"))}),
};

/** Starts the app on a random port for one test. */
async function serve(t, deps) {
  const app = createApp({keyHashes, healthClient: healthyClient, ...deps});
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

const post = (base, headers = {}) =>
  fetch(`${base}/run-scrape`, {method: "POST", headers});

test("GET /healthz is 200 with the card count when Typesense is up", async (t) => {
  const base = await serve(t);
  const res = await fetch(`${base}/healthz`);
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.typesense, "ok");
  assert.equal(body.cardsCount, 42);
});

test("GET /healthz is 503 when Typesense is unreachable", async (t) => {
  const base = await serve(t, {healthClient: unreachableClient});
  const res = await fetch(`${base}/healthz`);
  const body = await res.json();

  assert.equal(res.status, 503);
  assert.equal(body.ok, false);
  assert.equal(body.typesense, "unreachable");
});

test("POST /run-scrape without a key is 401 and does not scrape", async (t) => {
  let called = false;
  const base = await serve(t, {runScrape: async () => (called = true)});

  assert.equal((await post(base)).status, 401);
  assert.equal(called, false);
});

test("POST /run-scrape with a wrong key is 401", async (t) => {
  const base = await serve(t, {runScrape: async () => assert.fail("should not run")});
  assert.equal((await post(base, {Authorization: "wrong"})).status, 401);
});

test("POST /run-scrape with the key returns the run's results", async (t) => {
  const base = await serve(t, {
    runScrape: async () => ({runId: "r1", durationMs: 5, totalSuccess: 10, totalFail: 1}),
  });
  const res = await post(base, {Authorization: KEY});

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    message: "Scryfall scrape completed",
    runId: "r1",
    durationMs: 5,
    totalSuccess: 10,
    totalFail: 1,
  });
});

test("POST /run-scrape while a scrape is running is 409", async (t) => {
  const base = await serve(t, {
    runScrape: async () => Promise.reject(new ScrapeAlreadyRunningError("r0")),
  });
  const res = await post(base, {Authorization: KEY});

  assert.equal(res.status, 409);
  assert.equal((await res.json()).runId, "r0");
});

test("POST /run-scrape returns a readable 500 when the scrape fails", async (t) => {
  const base = await serve(t, {
    runScrape: async () => Promise.reject(new Error("Scryfall returned 503")),
  });
  const res = await post(base, {Authorization: KEY});

  assert.equal(res.status, 500);
  assert.equal(await res.text(), "Scryfall returned 503");
});
