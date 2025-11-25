import typesense from "typesense";
import axios from "axios";
import {createWriteStream} from "node:fs";
import express from "express";
import cron from "node-cron";
import * as dotenv from "dotenv";

import makeClient from "./utils/typesenseClient.js";
import doImport from "./utils/importFileToTypesense.js";

dotenv.config();
const app = express();
const PORT = 3000;

cron.schedule("*/5 * * * *", async () => {
  console.log("Begin scrape job");

  // 1. check if cards collection exists in typesense, if not create it
  const typesenseClient = makeClient();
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
  const filePath = "./cards.json";

  const {data} = await axios.get(
    "https://api.scryfall.com/bulk-data/oracle-cards"
  );

  // 3. download file
  if (data.download_uri) {
    console.log("Attempting bulk scryfall download");
    try {
      const writeStream = createWriteStream(filePath);
      const fileDownload = await axios.get(data.download_uri, {
        responseType: "stream",
      });
      fileDownload.data.pipe(writeStream);
      writeStream.on("finish", () => {
        console.log("Scryfall file download complete");
        // 4. import into typesense
        doImport(typesenseClient, filePath);
      });
      // doImport(typesenseClient, filePath);
    } catch (e) {
      console.log("Error downloading file");
      throw e;
    }
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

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
