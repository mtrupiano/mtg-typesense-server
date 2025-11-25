import {createReadStream} from "node:fs";
import readline from "node:readline";

export default function doImport(typesenseClient, fileName) {
  // Use a file read stream and the readline interface to read the file line by line
  // Assumes the scryfall cards json data file is an array of json objects each separated by a newline
  // AND the square bracket characters are each on their own line
  const readStream = createReadStream(fileName);
  const rl = readline.createInterface({
    input: readStream,
    crlfDelay: Infinity,
  });

  const cards = [];

  let parseFailCount = 0;
  rl.on("line", (line) => {
    try {
      if (line.charAt(line.length - 1) === ",") {
        cards.push(JSON.parse(line.slice(0, line.length - 1)));
      } else {
        cards.push(JSON.parse(line));
      }
    } catch (e) {
      // Expect to fail 2 lines from the file, the opening and closing square brackets
      parseFailCount++;
    }
  });

  rl.on("close", async () => {
    console.log(`Failed to parse ${parseFailCount} lines from ${fileName}`);
    try {
      const importResult = await typesenseClient
        .collections("cards")
        .documents()
        .import(cards, {action: "upsert", batch_size: 100});
    } catch (e) {
      console.error(`error importing data from  ${fileName}`);
      throw e;
    }
  });
}
