import http from "node:http";
import {gzipSync} from "node:zlib";

/** Starts an HTTP server on a random port. Resolves {port, close}. */
function listen(handler) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handler(req, res, body));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({
        port: server.address().port,
        close: () => new Promise((r) => server.close(r)),
      })
    );
  });
}

const json = (res, status, obj) => {
  res.writeHead(status, {"content-type": "application/json"});
  res.end(JSON.stringify(obj));
};

/** A handful of card objects shaped like Scryfall's. */
export function makeCards(n) {
  return Array.from({length: n}, (_, i) => ({
    object: "card",
    id: `card-${i}`,
    name: `Test Card ${i}`,
    type_line: "Creature — Test",
    oracle_text: `Ability ${i}`,
  }));
}

/**
 * Minimal fake of the Typesense endpoints the app uses.
 * @param {{failIds?: string[], collectionExists?: boolean}} [opts]
 */
export async function startFakeTypesense({failIds = [], collectionExists = false} = {}) {
  const state = {collectionExists, documents: new Map(), importRequests: 0, importConnectionHeaders: []};
  const server = await listen((req, res, body) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/health") return json(res, 200, {ok: true});
    if (req.method === "GET" && url.pathname === "/collections/cards") {
      return state.collectionExists
        ? json(res, 200, {name: "cards", num_documents: state.documents.size})
        : json(res, 404, {message: "Not Found"});
    }
    if (req.method === "POST" && url.pathname === "/collections") {
      state.collectionExists = true;
      return json(res, 201, JSON.parse(body));
    }
    if (url.pathname === "/collections/cards/documents/import") {
      state.importRequests++;
      state.importConnectionHeaders.push(req.headers.connection);
      const results = body
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const doc = JSON.parse(line);
          if (failIds.includes(doc.id)) {
            return {success: false, error: "Bad document", document: line};
          }
          state.documents.set(doc.id, doc);
          return {success: true};
        });
      res.writeHead(200, {"content-type": "text/plain"});
      return res.end(results.map((r) => JSON.stringify(r)).join("\n"));
    }
    json(res, 500, {message: `fake typesense: unexpected ${req.method} ${req.url}`});
  });
  return {...server, state};
}

/**
 * Fake Scryfall: the bulk-data metadata endpoint plus a gzipped JSONL file,
 * served as application/gzip like the real one.
 */
export async function startFakeScryfall(cards) {
  const gz = gzipSync(cards.map((c) => JSON.stringify(c)).join("\n") + "\n");
  let port;
  const server = await listen((req, res) => {
    if (req.url === "/bulk-data/default-cards") {
      return json(res, 200, {
        object: "bulk_data",
        type: "default_cards",
        jsonl_download_uri: `http://127.0.0.1:${port}/default-cards.jsonl.gz`,
        compressed_size: gz.length,
      });
    }
    if (req.url === "/default-cards.jsonl.gz") {
      res.writeHead(200, {"content-type": "application/gzip", "content-length": gz.length});
      return res.end(gz);
    }
    json(res, 404, {});
  });
  port = server.port;
  return {...server, bulkDataUrl: `http://127.0.0.1:${port}/bulk-data/default-cards`};
}

/** Fake Healthchecks.io: records every ping as {path, body}. */
export async function startFakeHeartbeat() {
  const pings = [];
  const server = await listen((req, res, body) => {
    pings.push({path: req.url, body});
    res.end("OK");
  });
  return {...server, pings, url: `http://127.0.0.1:${server.port}/ping/test-check`};
}
