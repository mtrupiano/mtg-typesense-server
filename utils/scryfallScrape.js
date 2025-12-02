import axios from "axios";
import {createWriteStream} from "node:fs";
import doImport from "./importFileToTypesense.js";
import makeClient from "./typesenseClient.js";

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
    } catch (e) {
      console.log("Error downloading file");
      throw e;
    }
  }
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
