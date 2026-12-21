import typesense from "typesense";

/** @param {object} [overrides] extra Typesense client options, e.g. numRetries */
export default function makeClient(overrides = {}) {
  return new typesense.Client({
    nodes: [
      {
        host: process.env.TYPESENSE_URL,
        port: "8108",
        protocol: "http",
      },
    ],
    apiKey: process.env.TYPESENSE_API_KEY,
    connectionTimeoutSeconds: 3,
    logLevel: "warn",
    ...overrides,
  });
}
