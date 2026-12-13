#!/usr/bin/env bash
# One-command local setup: checks Docker, writes .env (asking only for the keys you need),
# starts Postgres and the app, and prints the URL. Safe to re-run. See docs/deployment.md.
#
#   ./setup.sh                                  interactive
#   GEMINI_API_KEY=... ./setup.sh --chat gemini --embeddings gemini
#   ./setup.sh --down                           stop everything (data is kept)
#   ./setup.sh --down --wipe                    stop and delete all data (asks first)
#
# Needs only Docker with Compose v2. Bash 3.2+ (macOS default) and Linux; on Windows use WSL2.
set -euo pipefail

cd "$(dirname "$0")"

CHAT=""
EMBEDDINGS=""
PORT="${APP_PORT:-8080}"
DOWN=0
WIPE=0
YES=0
RECONFIGURE=0

usage() {
  cat <<'EOF'
Usage: ./setup.sh [options]

  --chat anthropic|openai|gemini   chat model provider
  --embeddings openai|gemini       embedding provider (independent of --chat)
  --port N                         port for the app on localhost (default 8080)
  --reconfigure                    write a new .env even if one exists (the old one is backed up)
  -y, --yes                        don't ask: keep an existing .env, confirm --wipe
  --down                           stop the app and database (data is kept)
  --wipe                           with --down: also delete the database volume (all data)
  -h, --help                       this help

Keys are read from ANTHROPIC_API_KEY, OPENAI_API_KEY and GEMINI_API_KEY when set;
otherwise you are asked for the ones your choices need (input is hidden).
EOF
}

say() { printf '%s\n' "$*"; }
err() { printf 'Error: %s\n' "$*" >&2; }
die() {
  err "$*"
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --chat) [ $# -ge 2 ] || die "--chat needs a value"; CHAT="$2"; shift 2 ;;
    --embeddings) [ $# -ge 2 ] || die "--embeddings needs a value"; EMBEDDINGS="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || die "--port needs a value"; PORT="$2"; shift 2 ;;
    --reconfigure) RECONFIGURE=1; shift ;;
    -y | --yes) YES=1; shift ;;
    --down) DOWN=1; shift ;;
    --wipe) WIPE=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

case "$CHAT" in "" | anthropic | openai | gemini) ;; *) die "--chat must be anthropic, openai or gemini" ;; esac
case "$EMBEDDINGS" in "" | openai | gemini) ;; *) die "--embeddings must be openai or gemini" ;; esac
case "$PORT" in *[!0-9]* | "") die "--port must be a number" ;; esac
[ "$WIPE" -eq 0 ] || [ "$DOWN" -eq 1 ] || die "--wipe only goes with --down"

# Interactive only with a terminal and no choices given on the command line.
INTERACTIVE=1
if [ "$YES" -eq 1 ] || [ -n "$CHAT$EMBEDDINGS" ] || [ ! -t 0 ]; then INTERACTIVE=0; fi

# ---------- Docker ----------

command -v docker >/dev/null 2>&1 || die "Docker isn't installed. Install Docker Desktop (macOS, Windows with WSL2) or Docker Engine (Linux): https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || die "Docker is installed but not running (or this user can't reach it). Start Docker Desktop, or on Linux: sudo systemctl start docker, and add yourself to the docker group."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing ('docker compose' failed). Update Docker Desktop, or install the docker-compose-plugin package."

compose() { APP_PORT="$PORT" docker compose "$@"; }

# ---------- --down ----------

if [ "$DOWN" -eq 1 ]; then
  if [ "$WIPE" -eq 1 ]; then
    if [ "$YES" -ne 1 ]; then
      [ -t 0 ] || die "--wipe deletes all data; run it in a terminal to confirm, or add --yes"
      printf 'This deletes every account, document and chat in the local database. Type "wipe" to confirm: '
      read -r answer
      [ "$answer" = "wipe" ] || die "not wiped"
    fi
    compose down --volumes
    say "Stopped, and the database volume is deleted."
  else
    compose down
    say "Stopped. Your data is kept; ./setup.sh starts it again."
  fi
  exit 0
fi

# ---------- .env ----------

random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'
  fi
}

ask_choice() { # prompt default allowed...
  prompt="$1"; default="$2"; shift 2
  while :; do
    printf '%s [%s]: ' "$prompt" "$default" >&2
    read -r reply
    reply="${reply:-$default}"
    reply="$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')"
    for ok in "$@"; do
      if [ "$reply" = "$ok" ]; then printf '%s' "$reply"; return 0; fi
    done
    printf 'Please answer one of: %s\n' "$*" >&2
  done
}

read_key() { # VAR label -> sets VAR, from the environment or a hidden prompt
  var="$1"; label="$2"
  eval "value=\${$var:-}"
  if [ -z "$value" ]; then
    [ "$INTERACTIVE" -eq 1 ] || die "$var isn't set. Export it, or run ./setup.sh in a terminal to be asked."
    while [ -z "$value" ]; do
      printf '%s API key (input hidden): ' "$label" >&2
      read -rs value
      printf '\n' >&2
    done
  fi
  eval "$var=\$value"
}

project_name() {
  if [ -n "${COMPOSE_PROJECT_NAME:-}" ]; then
    printf '%s' "$COMPOSE_PROJECT_NAME"
  else
    basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-'
  fi
}

write_env() {
  if [ "$INTERACTIVE" -eq 1 ]; then
    say "Which AI providers should the app use? With only a free Gemini key, pick gemini for both."
    [ -n "$CHAT" ] || CHAT="$(ask_choice "Chat model (anthropic, openai, gemini)" gemini anthropic openai gemini)"
    [ -n "$EMBEDDINGS" ] || EMBEDDINGS="$(ask_choice "Embeddings (openai, gemini)" gemini openai gemini)"
  else
    # Non-interactive: default to whatever keys are in the environment, Gemini first.
    if [ -z "$CHAT" ]; then
      if [ -n "${GEMINI_API_KEY:-}" ]; then CHAT=gemini
      elif [ -n "${ANTHROPIC_API_KEY:-}" ]; then CHAT=anthropic
      elif [ -n "${OPENAI_API_KEY:-}" ]; then CHAT=openai
      else die "no provider chosen and no API key in the environment. Use --chat and --embeddings."
      fi
    fi
    if [ -z "$EMBEDDINGS" ]; then
      if [ "$CHAT" = openai ] || { [ -z "${GEMINI_API_KEY:-}" ] && [ -n "${OPENAI_API_KEY:-}" ]; }; then EMBEDDINGS=openai; else EMBEDDINGS=gemini; fi
    fi
  fi

  ANTHROPIC_KEY_NEEDED=0; OPENAI_KEY_NEEDED=0; GEMINI_KEY_NEEDED=0
  case "$CHAT" in anthropic) ANTHROPIC_KEY_NEEDED=1 ;; openai) OPENAI_KEY_NEEDED=1 ;; gemini) GEMINI_KEY_NEEDED=1 ;; esac
  case "$EMBEDDINGS" in openai) OPENAI_KEY_NEEDED=1 ;; gemini) GEMINI_KEY_NEEDED=1 ;; esac
  [ "$ANTHROPIC_KEY_NEEDED" -eq 0 ] || read_key ANTHROPIC_API_KEY Anthropic
  [ "$OPENAI_KEY_NEEDED" -eq 0 ] || read_key OPENAI_API_KEY OpenAI
  [ "$GEMINI_KEY_NEEDED" -eq 0 ] || read_key GEMINI_API_KEY Gemini

  # Postgres only takes the password when it creates the volume, so an existing volume keeps
  # the password it was made with: the one in the current .env, else the compose default.
  db_password="$(random_hex 24)"
  if docker volume inspect "$(project_name)_pgdata" >/dev/null 2>&1; then
    db_password="app"
    if [ -f .env ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in POSTGRES_PASSWORD=?*) db_password="${line#POSTGRES_PASSWORD=}" ;; esac
      done <.env
    fi
    say "A database volume already exists, so it keeps its current password."
    say "For a fresh database with a generated password: ./setup.sh --down --wipe, then run setup again."
  fi
  session_secret="$(random_hex 32)"

  if [ -f .env ]; then
    backup=".env.backup-$(date +%Y%m%d-%H%M%S)"
    cp -p .env "$backup"
    chmod 600 "$backup"
    say "Saved the old .env as $backup."
  fi

  tmp=".env.tmp.$$"
  (
    umask 077
    : >"$tmp"
  )
  chmod 600 "$tmp"
  # Copy .env.example, filling in the values; everything else (comments, defaults) is kept.
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      DATABASE_URL=*) printf 'DATABASE_URL=postgres://app:%s@localhost:5432/app\n' "$db_password" ;;
      SESSION_SECRET=*) printf 'SESSION_SECRET=%s\n' "$session_secret" ;;
      CHAT_PROVIDER=*) printf 'CHAT_PROVIDER=%s\n' "$CHAT" ;;
      EMBEDDING_PROVIDER=*) printf 'EMBEDDING_PROVIDER=%s\n' "$EMBEDDINGS" ;;
      ANTHROPIC_API_KEY=*) [ "$ANTHROPIC_KEY_NEEDED" -eq 1 ] && printf 'ANTHROPIC_API_KEY=%s\n' "$ANTHROPIC_API_KEY" || printf 'ANTHROPIC_API_KEY=\n' ;;
      OPENAI_API_KEY=*) [ "$OPENAI_KEY_NEEDED" -eq 1 ] && printf 'OPENAI_API_KEY=%s\n' "$OPENAI_API_KEY" || printf 'OPENAI_API_KEY=\n' ;;
      GEMINI_API_KEY=*) [ "$GEMINI_KEY_NEEDED" -eq 1 ] && printf 'GEMINI_API_KEY=%s\n' "$GEMINI_API_KEY" || printf 'GEMINI_API_KEY=\n' ;;
      *) printf '%s\n' "$line" ;;
    esac
  done <.env.example >>"$tmp"
  printf '\n# Written by setup.sh. Used by docker-compose.yml for the database.\nPOSTGRES_PASSWORD=%s\n' "$db_password" >>"$tmp"
  mv "$tmp" .env
  chmod 600 .env
  say "Wrote .env (only you can read it): chat $CHAT, embeddings $EMBEDDINGS."
  if [ "$CHAT" = gemini ] || [ "$EMBEDDINGS" = gemini ]; then
    say "Note: on Gemini's free tier Google may use what you send to improve its products, and"
    say "human reviewers may read it. Use the free key to try the app with sample documents only."
  fi
}

[ -f .env.example ] || die ".env.example is missing; run this from a checkout of the repo"

if [ ! -f .env ]; then
  write_env
elif [ "$RECONFIGURE" -eq 1 ]; then
  write_env
elif [ "$INTERACTIVE" -eq 1 ]; then
  printf 'A .env already exists. Keep it? [Y/n]: '
  read -r keep
  case "$keep" in
    n | N | no | NO | No) write_env ;;
    *) say "Keeping the existing .env." ;;
  esac
else
  say "Keeping the existing .env (use --reconfigure to write a new one)."
fi

# ---------- start ----------

wait_for() { # seconds description command...
  limit="$1"; what="$2"; shift 2
  waited=0
  until "$@" >/dev/null 2>&1; do
    if [ "$waited" -ge "$limit" ]; then return 1; fi
    sleep 2
    waited=$((waited + 2))
  done
  say "$what is ready."
}

db_healthy() {
  id="$(compose ps -q db)"
  [ -n "$id" ] && [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = "healthy" ]
}

app_healthy() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://localhost:$PORT/api/health"
  else
    compose exec -T app node -e 'fetch("http://localhost:8080/api/health").then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))'
  fi
}

say "Starting Postgres..."
compose up -d db
wait_for 90 "Postgres" db_healthy || {
  compose logs --tail 30 db >&2
  die "Postgres didn't become healthy. The log is above."
}

say "Building and starting the app (the first build takes a few minutes)..."
compose up -d --build app
wait_for 180 "The app" app_healthy || {
  compose logs --tail 40 app >&2
  die "The app didn't answer on port $PORT. The log is above."
}

say ""
say "Open http://localhost:$PORT and sign up."
say "Stop with ./setup.sh --down (your data is kept)."
