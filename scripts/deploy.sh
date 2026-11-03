#!/usr/bin/env bash
# Deploys the working tree to the production server: tests, rsync, npm ci, pm2 reload.
#
#   npm run deploy [-- --dry-run] [-- --force]
#
#   --dry-run  run the tests, then list what rsync would send; changes nothing on the server
#   --force    deploy despite uncommitted changes (the commit prints as <hash>-dirty)
#
# Environment: DEPLOY_HOST (default ctrldash.app), DEPLOY_DIR (default github/ctrldash).
set -euo pipefail
HOST=${DEPLOY_HOST:-ctrldash.app}
DIR=${DEPLOY_DIR:-github/ctrldash}
cd "$(dirname "$0")/.."

DRY=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --force) FORCE=1 ;;
    *) echo "Unknown option: $arg (use --dry-run, --force)" >&2; exit 2 ;;
  esac
done

COMMIT=$(git rev-parse --short HEAD)
if [ -n "$(git status --porcelain)" ]; then
  if [ "$FORCE" -ne 1 ]; then
    echo "Uncommitted changes; commit them or pass --force." >&2
    git status --short >&2
    exit 1
  fi
  COMMIT="$COMMIT-dirty"
fi

npm test

# Never ship git history, local notes, secrets, data or real (private) fixtures.
# --delete does not remove excluded files already on the server; remove strays by hand.
RSYNC=(rsync -az --delete
  --include '/fixtures/demo/***' --exclude '/fixtures/*'
  --exclude /.git --exclude /.claude
  --exclude /data --exclude /.env --exclude node_modules)

if [ "$DRY" -eq 1 ]; then
  "${RSYNC[@]}" -n -v ./ "$HOST:$DIR/"
  echo "Dry run: nothing changed on $HOST. Would deploy $COMMIT."
  exit 0
fi

"${RSYNC[@]}" ./ "$HOST:$DIR/"
ssh "$HOST" "cd $DIR && npm ci --omit=dev && pm2 reload ecosystem.config.cjs"
echo "Deployed $COMMIT to $HOST:$DIR."
