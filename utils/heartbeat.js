import logger from "./logger.js";

// Dead-man's-switch pings (e.g. Healthchecks.io). If HEALTHCHECK_PING_URL is
// unset these are no-ops. A ping failure is logged but never fails the scrape.
async function ping(suffix, body) {
  const base = process.env.HEALTHCHECK_PING_URL;
  if (!base) return;
  try {
    const res = await fetch(base.replace(/\/$/, "") + suffix, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logger.warn({status: res.status, suffix}, "heartbeat ping rejected");
    }
  } catch (err) {
    logger.warn({err, suffix}, "heartbeat ping failed");
  }
}

export const pingStart = () => ping("/start");
export const pingSuccess = (summary) => ping("", summary);
// Healthchecks.io keeps up to 100 KB of the request body
export const pingFail = (message) => ping("/fail", message.slice(0, 10_000));
