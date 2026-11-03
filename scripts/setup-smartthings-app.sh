#!/usr/bin/env bash
# Creates the SmartThings OAuth-In (API_ONLY) app for your Ctrl- instance with the
# `smartthings` CLI and stores its client id and secret in the instance's .env.
# The guide is docs/self-hosting.md.
#
#   scripts/setup-smartthings-app.sh --url <PUBLIC_URL> [--name <appName>]
#                                    [--env-file <path> | --ssh <host>:<dir>] [--dry-run]
#
#   --url       the https address people use to open Ctrl- (your PUBLIC_URL)
#   --name      the SmartThings app name: lowercase letters, digits and dashes
#               (default: ctrldash-<random>)
#   --env-file  the .env to write ST_CLIENT_ID / ST_CLIENT_SECRET to (default: ./.env)
#   --ssh       write them to <dir>/.env on <host> over ssh instead, and `pm2 reload` there
#               if Ctrl- runs under pm2 (otherwise restart it yourself)
#   --dry-run   print the app JSON and call nothing
#
# The secret goes straight into the env file (mode 600) and is never printed.
set -euo pipefail

usage() { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-2}"; }

URL= NAME= ENV_FILE= SSH_TARGET= DRY_RUN=
while [ $# -gt 0 ]; do
  case $1 in
    --url) URL=${2:?--url needs a value}; shift 2 ;;
    --name) NAME=${2:?--name needs a value}; shift 2 ;;
    --env-file) ENV_FILE=${2:?--env-file needs a value}; shift 2 ;;
    --ssh) SSH_TARGET=${2:?--ssh needs <host>:<dir>}; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage 0 ;;
    *) echo "Unknown argument: $1" >&2; usage ;;
  esac
done

[ -n "$URL" ] || { echo "--url is required (your PUBLIC_URL, e.g. https://dashboard.example.net)" >&2; usage; }
[ -z "$ENV_FILE" ] || [ -z "$SSH_TARGET" ] || { echo "Use --env-file or --ssh, not both." >&2; exit 2; }
URL=${URL%/}
case $URL in
  https://*) ;;
  *) echo "--url must start with https:// (SmartThings only talks to https addresses)." >&2; exit 2 ;;
esac
HOST=${URL#https://}; HOST=${HOST%%/*}
NAME=${NAME:-ctrldash-$(openssl rand -hex 3)}
case $NAME in
  *[!a-z0-9-]*|'') echo "--name may only use lowercase letters, digits and dashes." >&2; exit 2 ;;
esac
if [ -n "$SSH_TARGET" ]; then
  case $SSH_TARGET in *:*) ;; *) echo "--ssh needs <host>:<dir>, e.g. myserver:ctrldash" >&2; exit 2 ;; esac
fi

HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"

python3 - "$HERE/smartthings-app.json" "$WORK/app.json" "$URL" "$NAME" "$HOST" <<'PY'
import sys
src, dst, url, name, host = sys.argv[1:]
text = open(src).read()
for key, value in (('__URL__', url), ('__APP_NAME__', name), ('__HOST__', host)):
    text = text.replace(key, value)
open(dst, 'w').write(text)
PY

if [ -n "$DRY_RUN" ]; then
  cat "$WORK/app.json"
  echo "Dry run: nothing was created or written." >&2
  exit 0
fi

command -v smartthings >/dev/null || { echo "The smartthings CLI is not installed: https://github.com/SmartThingsCommunity/smartthings-cli" >&2; exit 1; }

smartthings apps:create -i "$WORK/app.json" -j -o "$WORK/out.json" >/dev/null
field() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(d.get('app', d)[sys.argv[2]] if sys.argv[2]=='appId' else d[sys.argv[2]])" "$WORK/out.json" "$1"; }
CLIENT_ID=$(field oauthClientId)
CLIENT_SECRET=$(field oauthClientSecret)
APP_ID=$(field appId)

# Replaces any old ST_CLIENT_* lines in .env and appends the new ones. The values arrive on
# stdin, so the secret never appears in a process list.
UPDATE='umask 077; touch .env; { grep -v "^ST_CLIENT_" .env || true; } > .env.tmp; cat >> .env.tmp; mv .env.tmp .env'
VALUES=$(printf 'ST_CLIENT_ID=%s\nST_CLIENT_SECRET=%s\n' "$CLIENT_ID" "$CLIENT_SECRET")

if [ -n "$SSH_TARGET" ]; then
  printf '%s\n' "$VALUES" | ssh "${SSH_TARGET%%:*}" "cd '${SSH_TARGET#*:}' && $UPDATE && if command -v pm2 >/dev/null && pm2 describe 'Ctrl- dashboard' >/dev/null 2>&1; then pm2 reload ecosystem.config.cjs --update-env >/dev/null; else echo 'Not running under pm2: restart Ctrl- there (docker compose up -d, or however you run it).'; fi"
  echo "Created SmartThings app $APP_ID ($NAME) and configured $SSH_TARGET. Open $URL → Settings → Connect a SmartThings location."
else
  ENV_FILE=${ENV_FILE:-./.env}
  (umask 077; touch "$ENV_FILE"; { grep -v '^ST_CLIENT_' "$ENV_FILE" || true; } > "$ENV_FILE.tmp"
   printf '%s\n' "$VALUES" >> "$ENV_FILE.tmp"; mv "$ENV_FILE.tmp" "$ENV_FILE"; chmod 600 "$ENV_FILE")
  echo "Created SmartThings app $APP_ID ($NAME) and wrote ST_CLIENT_ID / ST_CLIENT_SECRET to $ENV_FILE."
  echo "Restart Ctrl- to pick them up, then open $URL → Settings → Connect a SmartThings location."
fi
