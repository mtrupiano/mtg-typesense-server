#!/usr/bin/env bash
# Entry point for deploys over SSH. Installed on the server as
# /usr/local/bin/mtg-deploy (owned by root) and set as the forced command for
# CI's deploy key, so that key can do nothing except deploy a commit from main.
# See docs/server-runbook.md, step 8.
#
# Changes to this file only take effect once it is reinstalled on the server.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/mtrupiano/mtg-typesense-server.git}"
CHECKOUT="${CHECKOUT:-$HOME/mtg-typesense-server}"
export ENV_FILE="${ENV_FILE:-/opt/mtg-scrape/.env}"
export DATA_DIR="${DATA_DIR:-/opt/mtg-scrape/typesense-data}"

# What the SSH client asked to run. Only ever treated as a commit SHA.
sha="${SSH_ORIGINAL_COMMAND:-}"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "expected a full commit SHA" >&2
  exit 2
fi

if [[ ! -d "$CHECKOUT/.git" ]]; then
  git clone --quiet "$REPO_URL" "$CHECKOUT"
fi
cd "$CHECKOUT"
git fetch --quiet origin main

# GitHub also serves commits from forks and PRs; accept only what is on main
if ! git merge-base --is-ancestor "$sha" origin/main 2>/dev/null; then
  echo "$sha is not on main, refusing to deploy" >&2
  exit 2
fi

git checkout --quiet --force --detach "$sha"
exec scripts/deploy.sh "$sha"
