import {createReadStream} from "node:fs";
import {unlink} from "node:fs/promises";
import readline from "node:readline";
import reportHeapUsage from "./reportHeapUsage.js";
import logger from "./logger.js";

const BATCH_SIZE = 100;

/**
 * Upserts every card in the downloaded Scryfall file into Typesense, then
 * deletes the file. Resolves with the totals once the whole import is done.
 */
export default async function doImport(typesenseClient, fileName, log = logger) {
  // The file is JSON Lines (one card object per line), so read it line by line
  const rl = readline.createInterface({
    input: createReadStream(fileName),
    crlfDelay: Infinity,
  });

  const cards = [];
  let parseFailCount = 0;
  let lineNumber = 0;
  for await (const line of rl) {
    lineNumber++;
    if (!line.trim()) continue;
    try {
      cards.push(JSON.parse(line));
    } catch (e) {
      parseFailCount++;
      log.warn({lineNumber, err: e}, "failed to parse line");
    }
  }

  log.info(
    {parsed: cards.length, parseFailCount, heap: reportHeapUsage()},
    "parsed bulk file"
  );

  let totalSuccess = 0;
  let totalFail = 0;
  try {
    for (let i = 0; i < cards.length; i += BATCH_SIZE) {
      const importResult = await typesenseClient
        .collections("cards")
        .documents()
        // throwOnFail: false so one rejected document is counted below instead
        // of the client throwing and aborting the whole scrape
        .import(cards.slice(i, i + BATCH_SIZE), {action: "upsert", throwOnFail: false});
      let success = 0;
      let fail = 0;
      for (const result of importResult) {
        if (result.success) {
          success++;
        } else {
          fail++;
          log.warn({error: result.error, document: result.document}, "document upsert failed");
        }
      }
      totalSuccess += success;
      totalFail += fail;
      log.debug({batchStart: i, success, fail}, "batch imported");
    }

    log.info(
      {totalSuccess, totalFail, parseFailCount, heap: reportHeapUsage()},
      "document upsert complete"
    );
    return {totalSuccess, totalFail, parseFailCount};
  } catch (e) {
    log.error({err: e, fileName}, "error importing data");
    throw e;
  } finally {
    try {
      await unlink(fileName);
      log.debug({fileName}, "deleted bulk file");
    } catch (err) {
      log.warn({err, fileName}, "could not delete bulk file");
    }
  }
}
