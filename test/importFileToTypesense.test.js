import {test} from "node:test";
import assert from "node:assert/strict";
import {appendFile, mkdtemp, writeFile, access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

import doImport from "../utils/importFileToTypesense.js";
import {makeCards} from "./helpers.js";

/** In-memory stand-in for the Typesense client's import call. */
function fakeClient({failIds = []} = {}) {
  const batches = [];
  return {
    batches,
    collections: () => ({
      documents: () => ({
        import: async (docs) => {
          batches.push(docs);
          return docs.map((d) =>
            failIds.includes(d.id) ? {success: false, error: "bad"} : {success: true}
          );
        },
      }),
    }),
  };
}

async function writeJsonl(contents) {
  const dir = await mkdtemp(join(tmpdir(), "import-test-"));
  const file = join(dir, "cards.jsonl");
  await writeFile(file, contents);
  return file;
}

const exists = (file) => access(file).then(() => true, () => false);

test("imports every JSONL line in batches of 100 and deletes the file", async () => {
  const cards = makeCards(250);
  const file = await writeJsonl(cards.map((c) => JSON.stringify(c)).join("\n") + "\n");
  const client = fakeClient();

  const result = await doImport(client, file);

  assert.deepEqual(result, {totalSuccess: 250, totalFail: 0, parseFailCount: 0});
  assert.deepEqual(client.batches.map((b) => b.length), [100, 100, 50]);
  assert.equal(client.batches[0][0].name, "Test Card 0");
  assert.equal(await exists(file), false, "bulk file should be deleted");
});

test("imports while reading, without loading the whole file first", async () => {
  const line = (card) => JSON.stringify({...card, padding: "x".repeat(2000)}) + "\n";
  const file = await writeJsonl(makeCards(5000).map(line).join(""));
  const client = fakeClient();

  // Add a card to the end of the file during the first batch. It's only seen
  // if most of the file is still unread at that point.
  const {collections} = client;
  let appended = false;
  client.collections = () => ({
    documents: () => ({
      import: async (docs) => {
        if (!appended) {
          appended = true;
          await appendFile(file, line({id: "late-card"}));
        }
        return collections().documents().import(docs);
      },
    }),
  });

  const result = await doImport(client, file);

  assert.equal(result.totalSuccess, 5001);
  assert.equal(client.batches.at(-1).at(-1).id, "late-card");
});

test("skips blank lines and counts unparseable ones without failing", async () => {
  const [a, b] = makeCards(2).map((c) => JSON.stringify(c));
  const file = await writeJsonl(`${a}\n\n{not json\n${b}\r\n`);

  const result = await doImport(fakeClient(), file);

  assert.deepEqual(result, {totalSuccess: 2, totalFail: 0, parseFailCount: 1});
});

test("counts documents Typesense rejects", async () => {
  const cards = makeCards(5);
  const file = await writeJsonl(cards.map((c) => JSON.stringify(c)).join("\n"));

  const result = await doImport(fakeClient({failIds: ["card-1", "card-3"]}), file);

  assert.equal(result.totalSuccess, 3);
  assert.equal(result.totalFail, 2);
});

test("still deletes the file when the import throws", async () => {
  const file = await writeJsonl(JSON.stringify(makeCards(1)[0]));
  const broken = {
    collections: () => ({
      documents: () => ({import: async () => Promise.reject(new Error("typesense down"))}),
    }),
  };

  await assert.rejects(doImport(broken, file), /typesense down/);
  assert.equal(await exists(file), false);
});

test("rejects when the file does not exist", async () => {
  await assert.rejects(doImport(fakeClient(), "/nonexistent/cards.jsonl"), {code: "ENOENT"});
});
