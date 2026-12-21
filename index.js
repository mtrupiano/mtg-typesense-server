import "dotenv/config";
import cron from "node-cron";

import {createApp} from "./app.js";
import logger from "./utils/logger.js";
import makeClient from "./utils/typesenseClient.js";
import runScrape, {
  getScrapeStatus,
  ScrapeAlreadyRunningError,
} from "./utils/runScrape.js";
import keyHashes from "./keyHashes.json" with {type: "json"};

const PORT = process.env.EXPRESS_PORT;

// Health checks should answer quickly, so no retries against Typesense
const healthClient = makeClient({numRetries: 0, connectionTimeoutSeconds: 2});

const app = createApp({keyHashes, healthClient});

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
