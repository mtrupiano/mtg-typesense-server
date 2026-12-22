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

## 7. Remote access and uptime monitoring

Port 3000 is bound to localhost, so nothing outside the server can reach the
app. You can remove port 3000 from the OCI ingress rules. To call it from your
laptop, use an SSH tunnel:

```sh
ssh -L 3000:127.0.0.1:3000 <user>@<server-ip>
curl -s localhost:3000/healthz    # in another terminal
```

An external uptime monitor needs an HTTPS reverse proxy in front of
`/healthz`, which returns 503 when Typesense is unreachable.

## Rotating the Typesense key

1. Generate a key with `openssl rand -hex 32` and set it as
   `TYPESENSE_API_KEY` in `/opt/mtg-scrape/.env`.
2. Redeploy: **Actions → CI → Run workflow** on `main`. This recreates both
   containers with the new key. The card data is kept.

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

These `docker compose` commands need the compose file, so run them from a
checkout. From anywhere, `docker logs scryfall-scrape-cronjob` works too.

For rollback, see [Rolling back](#rolling-back) below.

---

## 8. Install the self-hosted runner (automated deploys)

After this, every push to `main` that passes CI is deployed automatically by
the `Deploy to production` job in `.github/workflows/ci.yml`, which runs
`scripts/deploy.sh` on this machine. Do steps 1–6 above first.

1. Make sure `bash`, `curl` and `git` are installed (`git` is optional but
   makes checkouts faster).
2. Create a dedicated user that can run Docker and read the production env
   file:
   ```sh
   sudo useradd -m -s /bin/bash gh-runner
   sudo usermod -aG docker gh-runner
   sudo chown gh-runner: /opt/mtg-scrape/.env
   ```
   Membership in the `docker` group is root-equivalent. That is acceptable
   here only because the repo is private and you are its only writer.
3. On GitHub: **repo → Settings → Actions → Runners → New self-hosted
   runner → Linux x64**. Run the download and `config.sh` commands it shows
   as `gh-runner` (`sudo -iu gh-runner`). When `config.sh` asks for
   additional labels, enter `prod`. The deploy job only runs on a runner
   labelled `self-hosted, linux, x64, prod`.
4. Give the runner the production paths. Create
   `~gh-runner/actions-runner/.env` containing:
   ```
   ENV_FILE=/opt/mtg-scrape/.env
   DATA_DIR=/opt/mtg-scrape/typesense-data
   ```
5. Install and start it as a service so it survives reboots. Run this as
   your **default sudo user** (e.g. `opc` or `ubuntu`), not as `gh-runner`:
   installing writes a systemd unit, which needs root, and `gh-runner` has
   no sudo. The trailing `gh-runner` argument is the user the service runs
   as. `sudo bash -c` is used because `/home/gh-runner` usually isn't
   readable by other users.
   ```sh
   sudo bash -c 'cd /home/gh-runner/actions-runner && ./svc.sh install gh-runner && ./svc.sh start && ./svc.sh status'
   ```
   It should show as **Idle** under Settings → Actions → Runners.

   On Oracle Linux (SELinux enforcing), if the status shows
   `status=203/EXEC`, allow systemd to execute the runner's scripts:
   ```sh
   sudo chcon -R -t bin_t /home/gh-runner/actions-runner/runsvc.sh /home/gh-runner/actions-runner/bin
   sudo systemctl restart 'actions.runner.*'
   ```
6. Trigger the first automated deploy: **Actions → CI → Run workflow** on
   `main`. Watch the `Deploy to production` job, then check
   `curl -s localhost:3000/healthz | jq`.
7. Retire the old manual checkout (`$OLD_CHECKOUT`) once that works. It
   holds no data any more.

### What a deploy does

`scripts/deploy.sh <commit>`:

1. Notes which image is running now (by image ID).
2. Builds `scryfall-scrape:sha-<first 12 chars of commit>` on this machine.
3. Runs `docker compose --env-file "$ENV_FILE" up -d` with that tag.
   Typesense is left alone if it's already running.
4. Polls `http://127.0.0.1:3000/healthz` for up to 90 seconds. If the
   container crash-loops it gives up after 3 restarts.
5. **Healthy:** tags the image `:latest` and keeps the 3 newest `sha-*`
   images, removing older ones.
   **Unhealthy:** prints the container's recent logs, restarts the
   previous image (tagged `:rollback`), and fails the job, so you see a red
   run on GitHub. The failed image is kept for debugging.

Deploys never overlap and are never cancelled halfway, even if you push
again while one is running.

### Rolling back

- **From GitHub:** open an earlier successful run of the CI workflow and use
  **Re-run jobs → Re-run all jobs**. A re-run deploys that run's commit.
  GitHub allows re-runs for 30 days.
- **On the server, to an image that's still there:**
  ```sh
  docker image ls scryfall-scrape   # pick a sha-* tag
  cd ~gh-runner/actions-runner/_work/*/*   # the runner's checkout
  IMAGE_TAG=sha-<tag> docker compose --env-file /opt/mtg-scrape/.env up -d --no-build express
  ```
- **On the server, any commit:** from a checkout of that commit, run
  `ENV_FILE=/opt/mtg-scrape/.env DATA_DIR=/opt/mtg-scrape/typesense-data scripts/deploy.sh "$(git rev-parse HEAD)"`.

A manual rollback is undone by the next push to `main`, so fix or revert the
bad commit on `main` too.

### Troubleshooting

- **Deploy job stays "Queued":** the runner is offline or missing the
  `prod` label. Check `systemctl status 'actions.runner.*'` and the
  runner's labels in Settings → Actions → Runners.
- **`ENV_FILE must point at the production .env`:** step 4 is missing, or
  the service wasn't restarted after creating `.env`.
- **Permission denied on the docker socket:** `gh-runner` isn't in the
  `docker` group, or the service was started before it was added. Restart
  the service.
