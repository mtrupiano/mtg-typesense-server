# mtg-typesense-scrape

Keeps a [Typesense](https://typesense.org) search index of Magic: The Gathering
cards up to date. A small Node service downloads Scryfall's
[default-cards bulk file](https://scryfall.com/docs/api/bulk-data) once a week
and upserts every card into a `cards` collection. That file has one entry per
printing, about 120,000 in all, so group searches by `oracle_id` to show each
card once.

## How it works

```
cron (Sundays 12:00 UTC) ──┐
                           ├─> runScrape ─> scryfallScrape ─> importFileToTypesense ─> Typesense
POST /run-scrape ──────────┘       │
                                   └─> Healthchecks.io pings (start / success / fail)
```

1. Create the `cards` collection if it doesn't exist.
2. Ask Scryfall for the current bulk file's URL, then download and decompress
   it to a temp file.
3. Upsert the cards in batches of 100, then delete the temp file. Cards that
   Typesense rejects are counted and logged; they don't stop the run.

Only one scrape runs at a time. Cards are never deleted from the index, only
added or updated.

The collection declares `name`, `type_line` and `oracle_text` as searchable
fields, all with infix search enabled. It also indexes `oracle_id`, `layout`,
`cmc`, `released_at`, `edhrec_rank`, `color_identity`, `rarity` and `set_name`
for grouping, filtering, sorting and faceting. The other Scryfall fields are stored and
returned with each card, but aren't indexed.

The schema only applies when the collection is created. To add fields to an
existing one, see
[step 9 of the front-end guide](docs/frontend-setup.md#9-add-filters-and-sorting-optional).

## Project structure

```
index.js                      Entry point: HTTP server, weekly cron, shutdown handling
app.js                        Express routes (/healthz, /run-scrape)
keyHashes.json                SHA-256 hashes of the keys accepted by /run-scrape
utils/
  runScrape.js                Wraps a scrape with locking, timing, status and pings
  scryfallScrape.js           Creates the collection, downloads the bulk file
  importFileToTypesense.js    Parses the file and upserts it in batches
  typesenseClient.js          Typesense client configured from the environment
  heartbeat.js                Healthchecks.io pings
  logger.js                   JSON-lines logger (pino)
  reportHeapUsage.js          Heap figures for log entries
test/                         node:test suites; helpers.js fakes the external services
scripts/server-deploy.sh      Entry point for CI's SSH deploys
scripts/deploy.sh             Build, start, health check, roll back on failure
docs/server-runbook.md        Production server setup and operations
docs/frontend-setup.md        Connecting a browser app to Typesense
Dockerfile                    Production image (Alpine, non-root, npm removed)
docker-compose.yml            Typesense and the Express app
.github/workflows/ci.yml      Lint, test, image scan, deploy
```

## Running locally

You need Docker with Compose.

```sh
cp .env.example .env    # then fill it in
docker compose up -d --build
curl -s localhost:3000/healthz
```

Typesense starts empty. To fill it, add a key (see
[API keys](#api-keys)) and trigger a scrape:

```sh
curl -X POST -H "Authorization: $API_KEY" localhost:3000/run-scrape
```

Typesense data is kept in `./typesense-data`.

### Lint and test

These run without Docker. They need Node 26 (see `.nvmrc`) and pnpm.

```sh
nvm use
pnpm install
pnpm lint
pnpm test
```

The tests use local fakes, so they never contact Scryfall or a real Typesense.

## Configuration

Set in `.env`, which is never committed.

| Variable | Purpose |
|---|---|
| `TYPESENSE_URL` | Typesense hostname, without a protocol. `typesense` under Compose |
| `TYPESENSE_PORT` | Typesense port. Default `8108` |
| `TYPESENSE_API_KEY` | Typesense admin key, used by both the server and the app |
| `EXPRESS_PORT` | Port the app listens on. Must be `3000` under Compose |
| `API_KEY` | Your raw `/run-scrape` key, kept for convenience. The app doesn't read it |
| `HEALTHCHECK_PING_URL` | Optional Healthchecks.io ping URL |
| `LOG_LEVEL` | Optional pino level. Default `info` |

Compose also accepts `ENV_FILE`, `DATA_DIR` and `IMAGE_TAG`, described in
`docker-compose.yml`.

## HTTP API

Compose publishes the app and Typesense on localhost only.

| Endpoint | Auth | Response |
|---|---|---|
| `GET /healthz` | None | `200` if Typesense is healthy, otherwise `503`. Includes the card count and the last scrape's result (error details are only in the logs) |
| `POST /run-scrape` | Raw key in the `Authorization` header | Runs a scrape and responds when it finishes. `401` for a bad key, `409` if one is already running, `500` if it fails |

### API keys

Only hashes are stored in the repo. To add a key:

```sh
KEY=$(openssl rand -hex 32)
echo "$KEY"                              # save this somewhere safe
printf %s "$KEY" | shasum -a 256         # add this hash to keyHashes.json as "<hash>": true
```

`keyHashes.json` is built into the image, so rebuild or deploy afterwards.

## CI and deployment

Every pull request and push to `main` runs lint, tests, an image build and a
Trivy vulnerability scan. The same checks run weekly, along with a scan of the
Typesense image. On `main`, if those pass, CI connects to the
production server over SSH and runs `scripts/deploy.sh`. It builds the image, starts it and
polls `/healthz`, restoring the previous image if the new one isn't healthy.

See [docs/server-runbook.md](docs/server-runbook.md) for server setup,
rollback, logs and troubleshooting.

To search the cards from a browser app, see
[docs/frontend-setup.md](docs/frontend-setup.md).

## To-do

Once the front end is further along:

- [ ] **Restrict CORS** to the front end's URL by adding `--cors-domains` to the
      Typesense command in `docker-compose.yml`. See
      [step 7 of the front-end guide](docs/frontend-setup.md#7-restrict-which-sites-can-call-it-recommended).
- [ ] **Switch the front end to a scoped search key** that embeds
      `limit_multi_searches` (about 10) and `search_cutoff_ms` (about 500).
      Generate it from a new search-only key that stays secret, then delete the
      current public key.
- [ ] **Add rate limiting** before sharing the app widely: a Caddy build with the
      [caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) plugin (don't
      compile it on the server, which is short on memory), or Cloudflare once
      there's a domain.
