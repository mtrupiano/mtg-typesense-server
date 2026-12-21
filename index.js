import "dotenv/config";
import express from "express";
import cron from "node-cron";
import * as crypto from "node:crypto";

import logger from "./utils/logger.js";
import makeClient from "./utils/typesenseClient.js";
import runScrape, {
  describeError,
  getScrapeStatus,
  ScrapeAlreadyRunningError,
} from "./utils/runScrape.js";
import * as keyHashes from "./keyHashes.json" with {type: "json"};

const app = express();
const PORT = process.env.EXPRESS_PORT;

// Health checks should answer quickly, so no retries against Typesense
const healthClient = makeClient({numRetries: 0, connectionTimeoutSeconds: 2});

cron.schedule("0 12 * * 0", () =>
  runScrape("cron").catch((err) => {
    // runScrape already logged it; this only covers an overlapping run
    if (err instanceof ScrapeAlreadyRunningError) {
      logger.warn({runId: err.runId}, "skipped scheduled scrape, one is already running");
    }
  })
);

const server = app.listen(PORT, () => {
  logger.info({port: PORT}, "server listening");
});

app.get("/healthz", async (req, res) => {
  const {running, lastRun} = getScrapeStatus();
  let typesense;
  let cardsCount = null;
  try {
    const health = await healthClient.health.retrieve();
    typesense = health.ok ? "ok" : "unhealthy";
  } catch (err) {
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
  res.status(ok ? 200 : 503).json({
    ok,
    typesense,
    cardsCount,
    scrapeRunning: running,
    lastScrape: lastRun,
    uptimeSeconds: Math.round(process.uptime()),
  });
});

app.post("/run-scrape", async (req, res) => {
  const key = req.get("Authorization");
  const hash = key && crypto.createHash("sha256").update(key).digest("hex");
  if (!hash || !keyHashes.default[hash]) {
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

// `docker stop` sends SIGTERM; node as PID 1 ignores it unless handled, which
// otherwise means a 10s wait and then SIGKILL.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    const {running} = getScrapeStatus();
    if (running) {
      logger.warn({runId: running.runId}, "shutting down during a scrape; it will not finish");
    }
    logger.info({signal}, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
