import pino from "pino";

// JSON-lines logger. Set LOG_LEVEL=debug to see per-batch import logs.
const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: {service: "mtg-typesense-scrape"},
  timestamp: pino.stdTimeFunctions.isoTime,
  // "level":"warn" instead of "level":40, so logs are easy to filter with jq
  formatters: {level: (label) => ({level: label})},
});

export default logger;
