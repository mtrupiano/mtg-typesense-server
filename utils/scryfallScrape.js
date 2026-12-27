import axios from "axios";
import {createWriteStream} from "node:fs";
import {rm} from "node:fs/promises";
import {pipeline} from "node:stream/promises";
import {createGunzip} from "node:zlib";
import {randomUUID} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import doImport from "./importFileToTypesense.js";
import makeClient from "./typesenseClient.js";
import logger from "./logger.js";

// Scryfall asks API clients to send a User-Agent and an Accept header
const scryfall = axios.create({
  headers: {
    "User-Agent": "mtg-typesense-scrape/1.0",
    Accept: "application/json;q=0.9,*/*;q=0.8",
  },
});

// Limit for the Scryfall requests, including the whole file download. Without
// one, a stalled connection would hold the scrape lock until a restart.
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Downloads the Scryfall default-cards bulk file and upserts it into Typesense.
 * That file has one entry per printing, so the same card appears many times.
 * Call it through runScrape(), which adds run tracking and heartbeat pings.
 */
export default async function scrape(log = logger) {
  const typesenseClient = makeClient();

  // 1. check if cards collection exists in typesense, if not create it
  try {
    const data = await typesenseClient.collections("cards").retrieve();
    log.info({numDocuments: data.num_documents}, "cards collection found");
  } catch (e) {
    log.info("cards collection not found, attempting to create it");
    try {
      await createCardsCollection(typesenseClient);
      log.info("cards collection created");
    } catch (e) {
      log.error({err: e}, "error creating cards collection");
      throw e;
    }
  }

  // 2. fetch file download link from scryfall API. The URL is overridable so
  // tests can point it at a local fake.
  const bulkDataUrl =
    process.env.SCRYFALL_BULK_DATA_URL ??
    "https://api.scryfall.com/bulk-data/default-cards";
  // Unique name in the temp dir, so concurrent runs or tests never share a file
  const filePath = join(tmpdir(), `scryfall-default-cards-${randomUUID()}.jsonl`);

  const signal = AbortSignal.timeout(
    Number(process.env.SCRYFALL_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS
  );
  const {data} = await scryfall.get(bulkDataUrl, {signal});

  if (!data.jsonl_download_uri) {
    throw new Error("Scryfall bulk-data response had no jsonl_download_uri");
  }

  // 3. download the gzipped JSON Lines file, decompressing it as it streams
  // to disk. The file is served as application/gzip (not Content-Encoding),
  // so axios does not decompress it for us.
  const downloadStart = Date.now();
  log.info(
    {url: data.jsonl_download_uri, compressedBytes: data.compressed_size},
    "downloading scryfall bulk file"
  );
  try {
    const fileDownload = await scryfall.get(data.jsonl_download_uri, {
      responseType: "stream",
      decompress: false,
      signal,
    });
    await pipeline(
      fileDownload.data,
      createGunzip(),
      createWriteStream(filePath),
      {signal}
    );
    log.info({durationMs: Date.now() - downloadStart}, "download complete");
  } catch (e) {
    log.error({err: e}, "error downloading scryfall bulk file");
    await rm(filePath, {force: true});
    throw e;
  }

  // 4. import into typesense
  return doImport(typesenseClient, filePath, log);
}

function createCardsCollection(client) {
  return client.collections().create({
    name: "cards",
    fields: [
      {
        type: "string",
        name: "name",
        optional: true,
        infix: true,
      },
      {
        name: "type_line",
        type: "string",
        optional: true,
        infix: true,
      },
      {
        name: "oracle_text",
        type: "string",
        optional: true,
        infix: true,
      },
      // For filtering, sorting and faceting. Keep in sync with the PATCH command
      // in docs/frontend-setup.md, which adds these to an existing collection.
      // Shared by all printings of a card, so searches can group by it
      {name: "oracle_id", type: "string", optional: true, facet: true},
      {name: "layout", type: "string", optional: true, facet: true},
      {name: "cmc", type: "float", optional: true, facet: true},
      // An ISO date string: sorts correctly, but can't be filtered by range
      {name: "released_at", type: "string", optional: true, sort: true},
      {name: "edhrec_rank", type: "int32", optional: true},
      {name: "color_identity", type: "string[]", optional: true, facet: true},
      {name: "rarity", type: "string", optional: true, facet: true},
      {name: "set_name", type: "string", optional: true, facet: true},
    ],
  });
}
