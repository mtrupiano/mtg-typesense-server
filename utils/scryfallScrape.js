import axios from "axios";
import {createWriteStream} from "node:fs";
import {pipeline} from "node:stream/promises";
import {createGunzip} from "node:zlib";
import doImport from "./importFileToTypesense.js";
import makeClient from "./typesenseClient.js";

// Scryfall asks API clients to send a User-Agent and an Accept header
const scryfall = axios.create({
  headers: {
    "User-Agent": "mtg-typesense-scrape/1.0",
    Accept: "application/json;q=0.9,*/*;q=0.8",
  },
});

export default async function scrape() {
  console.log("Begin scrape job");

  const typesenseClient = makeClient();

  // 1. check if cards collection exists in typesense, if not create it
  try {
    const data = await typesenseClient.collections("cards").retrieve();
    console.log(`cards collection found with ${data.num_documents} documents`);
  } catch (e) {
    console.log("cards collection not found, attempt to create...");
    try {
      await createCardsCollection(typesenseClient);
      console.log("cards collection created");
    } catch (e) {
      console.error("error creating cards collection");
      throw e;
    }
  }

  // 2. fetch file download link from scryfall API
  const filePath = "./cards.jsonl";

  const {data} = await scryfall.get(
    "https://api.scryfall.com/bulk-data/oracle-cards"
  );

  if (!data.jsonl_download_uri) {
    throw new Error("Scryfall bulk-data response had no jsonl_download_uri");
  }

  // 3. download the gzipped JSON Lines file, decompressing it as it streams
  // to disk. The file is served as application/gzip (not Content-Encoding),
  // so axios does not decompress it for us.
  console.log(
    `Attempting bulk scryfall download (${data.compressed_size ?? "?"} bytes compressed)`
  );
  try {
    const fileDownload = await scryfall.get(data.jsonl_download_uri, {
      responseType: "stream",
      decompress: false,
    });
    await pipeline(
      fileDownload.data,
      createGunzip(),
      createWriteStream(filePath)
    );
    console.log("Scryfall file download complete");
  } catch (e) {
    console.log("Error downloading file");
    throw e;
  }

  // 4. import into typesense
  return doImport(typesenseClient, filePath);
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
    ],
  });
}
