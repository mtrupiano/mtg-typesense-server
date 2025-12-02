import typesense from "typesense";
import express from "express";
import cron from "node-cron";
import * as dotenv from "dotenv";
import * as crypto from "node:crypto";

import scrape from "./utils/scryfallScrape.js";
import makeClient from "./utils/typesenseClient.js";
import doImport from "./utils/importFileToTypesense.js";
import * as keyHashes from "./keyHashes.json" with {type: "json"};

dotenv.config();
const app = express();
const PORT = process.env.EXPRESS_PORT;

cron.schedule("0 12 * * 0", scrape);

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

app.post("/run-scrape", async (req, res) => {
  const key = req.get("Authorization");
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  if (!keyHashes.default[hash]) {
    return res.status(401).send("Invalid credentials");
  }
  try {
    await scrape();
    res.send("Scryfall scrape completed");
  } catch (e) {
    console.log(e);
    res.status(500).send(e);
  }
});
