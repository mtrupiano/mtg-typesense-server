import {createReadStream} from "node:fs";
import {unlink} from "node:fs/promises";
import readline from "node:readline";
import reportHeapUsage from "./reportHeapUsage.js";
import logger from "./logger.js";

const BATCH_SIZE = 100;

/**
 * Upserts every card in the downloaded Scryfall file into Typesense, then
 * deletes the file. Resolves with the totals once the whole import is done.
 *
 * Each batch is sent as soon as it has been read. The production server has
 * under 1 GB of memory, so never hold the whole file (200 MB+) at once.
 */
export default async function doImport(typesenseClient, fileName, log = logger) {
  let totalSuccess = 0;
  let totalFail = 0;
  let parseFailCount = 0;
  let lineNumber = 0;
  let batchNumber = 0;

  const importBatch = async (cards) => {
    const importResult = await typesenseClient
      .collections("cards")
      .documents()
      // throwOnFail: false so one rejected document is counted below instead
      // of the client throwing and aborting the whole scrape
      .import(cards, {action: "upsert", throwOnFail: false});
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
    log.debug({batchNumber: batchNumber++, success, fail}, "batch imported");
  };

  const input = createReadStream(fileName);
  try {
    // The file is JSON Lines (one card object per line), so read it line by line
    const rl = readline.createInterface({input, crlfDelay: Infinity});
    let batch = [];
    for await (const line of rl) {
      lineNumber++;
      if (!line.trim()) continue;
      try {
        batch.push(JSON.parse(line));
      } catch (e) {
        parseFailCount++;
        log.warn({lineNumber, err: e}, "failed to parse line");
        continue;
      }
      if (batch.length === BATCH_SIZE) {
        await importBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) await importBatch(batch);

    log.info(
      {totalSuccess, totalFail, parseFailCount, heap: reportHeapUsage()},
      "document upsert complete"
    );
    return {totalSuccess, totalFail, parseFailCount};
  } catch (e) {
    log.error({err: e, fileName}, "error importing data");
    throw e;
  } finally {
    // Still open if a batch failed partway through the file
    input.destroy();
    try {
      await unlink(fileName);
      log.debug({fileName}, "deleted bulk file");
    } catch (err) {
      log.warn({err, fileName}, "could not delete bulk file");
    }
  }
}
