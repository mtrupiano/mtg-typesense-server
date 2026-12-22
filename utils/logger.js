import pino from "pino";

/**
 * Logs only known-safe error fields. HTTP client errors also carry the whole
 * request, including the Typesense API key header, so never log every property.
 */
export function serializeError(err) {
  if (!(err instanceof Error)) return err;
  const {type, message, stack} = pino.stdSerializers.err(err);
  const safe = {type, message, stack};
  if (err.code !== undefined) safe.code = err.code;
  const status = err.httpStatus ?? err.response?.status;
  if (status !== undefined) safe.status = status;
  if (Array.isArray(err.errors)) safe.errors = err.errors.map(serializeError);
  return safe;
}

// JSON-lines logger. Set LOG_LEVEL=debug to see per-batch import logs.
const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: {service: "mtg-typesense-scrape"},
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: {err: serializeError},
  // "level":"warn" instead of "level":40, so logs are easy to filter with jq
  formatters: {level: (label) => ({level: label})},
});

export default logger;
