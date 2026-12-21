# Server runbook

Steps to move the Oracle Cloud server onto the new layout, turn on scrape
alerts, and (later) install the GitHub Actions runner for automated deploys.

Conventions used below:

- `/opt/mtg-scrape/` is the fixed home for everything that must survive
  deploys: `.env` and `typesense-data/`.
- `OLD_CHECKOUT` is wherever you currently `git pull` and build.

---

## 1. Check prerequisites

```sh
docker --version
docker compose version   # needs v2.3+ for the top-level `name:` field
```

## 2. Stop the stack from the old checkout (before pulling new code)

The new `docker-compose.yml` sets a fixed project name
(`mtg-typesense-scrape`). The old stack was created under a project named
after the checkout directory, so bring it down **with the old compose file**
first. Otherwise the new stack will collide with the old containers' names
and ports.

```sh
cd "$OLD_CHECKOUT"
docker compose ps          # note what's running
docker compose down        # stops and removes containers; data dir is untouched
```

## 3. Move data and config to the fixed home

Typesense writes its data as root, so use sudo. Take a backup first.

```sh
sudo mkdir -p /opt/mtg-scrape
sudo tar -czf /opt/mtg-scrape/typesense-data-backup-$(date +%F).tgz -C "$OLD_CHECKOUT" typesense-data
sudo mv "$OLD_CHECKOUT/typesense-data" /opt/mtg-scrape/typesense-data
sudo cp "$OLD_CHECKOUT/.env" /opt/mtg-scrape/.env
sudo chmod 600 /opt/mtg-scrape/.env
```

Add the new variables to `/opt/mtg-scrape/.env` (see `.env.example`):

```sh
HEALTHCHECK_PING_URL=   # filled in step 4
LOG_LEVEL=info
```

## 4. Set up the "scrape didn't run" alert (Healthchecks.io)

1. Create a free account at healthchecks.io and add a check:
   - **Schedule:** Cron, `0 12 * * 0`, time zone **UTC** (the container's zone)
   - **Grace time:** 1 hour (a scrape takes a few minutes)
2. Under **Integrations**, make sure email (or your preferred channel) is on.
3. Copy the check's ping URL (`https://hc-ping.com/<uuid>`) into
   `HEALTHCHECK_PING_URL` in `/opt/mtg-scrape/.env`.

The app pings `/start` when a scrape begins, the base URL on success, and
`/fail` (with the error text) on failure. Manual runs of `/run-scrape` ping
too, which is fine: they just count as an early run.

## 5. Deploy the new code from the new layout

```sh
cd "$OLD_CHECKOUT"
git pull

export ENV_FILE=/opt/mtg-scrape/.env
export DATA_DIR=/opt/mtg-scrape/typesense-data
docker compose --env-file "$ENV_FILE" up -d --build
```

`--env-file` supplies `TYPESENSE_API_KEY` to the Typesense service; `ENV_FILE`
and `DATA_DIR` point the services at the fixed home. Put the two `export`
lines in the deploy user's `~/.profile` so they're always set.

## 6. Verify

```sh
docker compose ps                       # both services should become "healthy" within ~1 min
curl -s localhost:3000/healthz | jq     # ok: true, cardsCount ≈ the number you had before
```

From your laptop, Typesense should **no longer** be reachable from outside:

```sh
curl -m 5 http://<server-ip>:8108/health    # expect a timeout or connection refused
```

You can also remove port 8108 from the instance's OCI security list / NSG
ingress rules now.

Optionally trigger a scrape to check the heartbeat end to end. The ping shows
up on the Healthchecks.io check page:

```sh
curl -X POST -H "Authorization: $(grep '^API_KEY=' /opt/mtg-scrape/.env | cut -d= -f2-)" localhost:3000/run-scrape
```

Once this works, `$OLD_CHECKOUT` no longer holds any data or config.

## 7. Optional: uptime monitor

Add an HTTP check against `http://<server-ip>:3000/healthz` (Healthchecks.io
does not do this; UptimeRobot's free tier or OCI Health Checks do). It
returns 503 when Typesense is unreachable.

Note that `/healthz` is unauthenticated and includes the last scrape's error
message. Restrict port 3000 in the security list to the IPs that need it if
that matters to you.

## Day-to-day

```sh
# Follow logs (JSON lines)
docker compose logs -f express | jq -c 'select(.level != "debug")'

# Just errors and warnings
docker compose logs express --no-log-prefix | jq -c 'select(.level=="error" or .level=="warn")'

# One scrape run
docker compose logs express --no-log-prefix | jq -c 'select(.runId=="<runId>")'
```

Logs are capped at 5 × 10 MB per container by the compose file.

Rollback (until automated deploys exist): `git checkout <previous-commit>`
and rerun the `up -d --build` command from step 5.

---

## 8. Later: install the self-hosted runner (Phase 2)

Do this when the deploy workflow is added to the repo.

1. Create a dedicated user that can run Docker:
   ```sh
   sudo useradd -m -s /bin/bash gh-runner
   sudo usermod -aG docker gh-runner
   sudo chown -R gh-runner: /opt/mtg-scrape/.env   # runner needs to read it
   ```
   Membership in the `docker` group is root-equivalent. That is acceptable
   here only because the repo is private and you are its only writer.
2. On GitHub: **repo → Settings → Actions → Runners → New self-hosted
   runner → Linux x64**. Run the shown download and `config.sh` commands as
   `gh-runner`, adding `--labels prod` when prompted for labels.
3. Install it as a service so it survives reboots:
   ```sh
   cd ~gh-runner/actions-runner
   sudo ./svc.sh install gh-runner
   sudo ./svc.sh start
   ```
4. Set the runner's environment, so deploy jobs see the fixed paths. In
   `~gh-runner/actions-runner/.env` add:
   ```
   ENV_FILE=/opt/mtg-scrape/.env
   DATA_DIR=/opt/mtg-scrape/typesense-data
   ```
   Then `sudo ./svc.sh stop && sudo ./svc.sh start`.

The deploy workflow will build `scryfall-scrape:sha-<commit>` on this
machine, run `docker compose --env-file "$ENV_FILE" up -d express` with
`IMAGE_TAG` set, wait for `/healthz`, and roll back to the previous tag if
the check fails.
