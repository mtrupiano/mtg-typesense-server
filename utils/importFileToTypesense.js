import {createReadStream} from "node:fs";
import {unlink} from "node:fs/promises";
import readline from "node:readline";
import reportHeapUsage from "./reportHeapUsage.js";

/**
 * Upserts every card in the downloaded Scryfall file into Typesense, then
 * deletes the file. Resolves with the totals once the whole import is done.
 */
export default async function doImport(typesenseClient, fileName) {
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
      console.log(`Failed to parse line ${lineNumber}: ${e.message}`);
    }
  }

  console.log(
    `Parsed ${cards.length} cards, failed to parse ${parseFailCount} lines`
  );
  reportHeapUsage();

  let totalSuccess = 0;
  let totalFail = 0;
  try {
    for (let i = 0; i < cards.length; i += 100) {
      const importResult = await typesenseClient
        .collections("cards")
        .documents()
        .import(cards.slice(i, i + 100), {action: "upsert"});
      let success = 0;
      let fail = 0;
      for (const result of importResult) {
        if (result.success) {
          success++;
        } else {
          fail++;
        }
      }
      totalSuccess += success;
      totalFail += fail;
      console.log({success, fail});
    }
    reportHeapUsage();

    console.log(`Document upsert: ${totalSuccess} success, ${totalFail} fail`);
    return {totalSuccess, totalFail};
  } catch (e) {
    console.error(`error importing data from ${fileName}`);
    throw e;
  } finally {
    try {
      await unlink(fileName);
      console.log(`Successfully deleted ${fileName}`);
    } catch (err) {
      if (err.code === "ENOENT") {
        console.log("File not found");
      } else {
        console.log(err);
        console.log(`Couldn't delete ${fileName}`);
      }
    }
  }
}
