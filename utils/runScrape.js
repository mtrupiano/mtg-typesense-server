import {randomUUID} from "node:crypto";
import scrape from "./scryfallScrape.js";
import logger from "./logger.js";
import reportHeapUsage from "./reportHeapUsage.js";
import {pingStart, pingSuccess, pingFail} from "./heartbeat.js";

export class ScrapeAlreadyRunningError extends Error {
  constructor(runId) {
    super(`A scrape is already running (runId ${runId})`);
    this.runId = runId;
  }
}

/**
 * A readable one-line description. Network failures often arrive as an
 * AggregateError with an empty message (e.g. ECONNREFUSED on IPv4 and IPv6).
 */
export function describeError(err) {
  const parts = [];
  const visit = (e) => {
    if (!e) return;
    const message = /^Error:?\s*$/.test(e.message ?? "") ? "" : e.message;
    const text = [e.code, message].filter(Boolean).join(" ");
    if (text) parts.push(text);
    if (Array.isArray(e.errors)) e.errors.forEach(visit);
  };
  visit(err);
  return [...new Set(parts)].join("; ") || String(err);
}

let current = null; // {runId, trigger, startedAt}
let lastRun = null;

/** Snapshot for /healthz. */
export function getScrapeStatus() {
  return {running: current, lastRun};
}

/**
 * Runs one scrape with logging, timing and heartbeat pings. Only one scrape
 * runs at a time: a second call while one is in progress throws
 * ScrapeAlreadyRunningError (so cron and /run-scrape can't overlap).
 */
export default async function runScrape(trigger) {
  if (current) throw new ScrapeAlreadyRunningError(current.runId);

  const runId = randomUUID();
  const startedAt = new Date();
  current = {runId, trigger, startedAt: startedAt.toISOString()};
  const log = logger.child({runId, trigger});

  log.info("scrape started");
  await pingStart();

  try {
    const result = await scrape(log);
    const durationMs = Date.now() - startedAt.getTime();
    lastRun = {...current, ok: true, durationMs, ...result};
    log.info({durationMs, ...result, heap: reportHeapUsage()}, "scrape finished");
    await pingSuccess(
      `runId=${runId} upserted=${result.totalSuccess} failed=${result.totalFail} durationMs=${durationMs}`
    );
    return {runId, durationMs, ...result};
  } catch (err) {
    const durationMs = Date.now() - startedAt.getTime();
    const error = describeError(err);
    lastRun = {...current, ok: false, durationMs, error};
    log.error({err, error, durationMs}, "scrape failed");
    await pingFail(`runId=${runId}\n${error}\n\n${err.stack ?? ""}`);
    throw err;
  } finally {
    current = null;
  }
}
