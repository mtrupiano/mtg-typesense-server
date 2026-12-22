import express from "express";
import * as crypto from "node:crypto";

import logger from "./utils/logger.js";
import defaultRunScrape, {
  describeError,
  getScrapeStatus,
  ScrapeAlreadyRunningError,
} from "./utils/runScrape.js";

/**
 * Builds the Express app. Kept separate from index.js (which starts the
 * server and the cron job) so the routes can be tested in isolation.
 *
 * @param {object} deps
 * @param {Record<string, boolean>} deps.keyHashes SHA-256 hashes of valid /run-scrape keys
 * @param {object} deps.healthClient Typesense client used by /healthz
 * @param {Function} [deps.runScrape] injectable for tests
 */
export function createApp({keyHashes, healthClient, runScrape = defaultRunScrape}) {
  const app = express();

  app.get("/healthz", async (req, res) => {
    const {running, lastRun} = getScrapeStatus();
    let typesense;
    let cardsCount = null;
    try {
      const health = await healthClient.health.retrieve();
      typesense = health.ok ? "ok" : "unhealthy";
    } catch {
      typesense = "unreachable";
    }
    if (typesense === "ok") {
      try {
        const collection = await healthClient.collections("cards").retrieve();
        cardsCount = collection.num_documents;
      } catch {
        // Collection not created yet: still healthy, the next scrape creates it
      }
    }
    const ok = typesense === "ok";
    // This endpoint is unauthenticated: the error text can contain internal
    // addresses, so it stays in the logs
    const lastScrape = lastRun && {...lastRun};
    if (lastScrape) delete lastScrape.error;
    res.status(ok ? 200 : 503).json({
      ok,
      typesense,
      cardsCount,
      scrapeRunning: running,
      lastScrape,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.post("/run-scrape", async (req, res) => {
    const key = req.get("Authorization");
    const hash = key && crypto.createHash("sha256").update(key).digest("hex");
    if (!hash || !keyHashes[hash]) {
      logger.warn({ip: req.ip}, "rejected /run-scrape: invalid credentials");
      return res.status(401).send("Invalid credentials");
    }
    try {
      const result = await runScrape("http");
      res.json({message: "Scryfall scrape completed", ...result});
    } catch (err) {
      if (err instanceof ScrapeAlreadyRunningError) {
        return res.status(409).json({message: err.message, runId: err.runId});
      }
      // runScrape already logged the failure
      res.status(500).send(describeError(err));
    }
  });

  return app;
}
