#!/usr/bin/env bash
# PreToolUse guard. Runs before Edit/Write/MultiEdit/NotebookEdit/Bash.
#   Edit/Write -> deny writing .env files (only .env.example) and any content that looks like a real secret.
#   Bash       -> deny printing .env, staging .env, rm -rf, force push; ask before any git push.
# Ordinary actions: print nothing, exit 0.
# Blocks by printing a permissionDecision JSON and exiting 0. Print nothing else on stdout.
# Fails closed: if node is missing the payload can't be checked, so the action is denied.

HOOK_DIR="$(cd "$(dirname "$0")" && pwd)"
PARSE="$HOOK_DIR/parse-payload.mjs"
input="$(cat)"

decide() { # $1 = deny|ask, $2 = reason
  REASON="$2" node -e '
    process.stdout.write(JSON.stringify({ hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: process.argv[1],
      permissionDecisionReason: process.env.REASON } }));' "$1"
  exit 0
}

if ! command -v node >/dev/null 2>&1; then
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Guard hook needs node to check this action and node is not available, so it is blocked."}}'
  exit 0
fi

field() { printf '%s' "$input" | node "$PARSE" "$1"; }

# Real-looking secrets: Anthropic, OpenAI, Google, GitHub, AWS, private keys.
SECRET_RE='sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9_-]{32,}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----'

case "$(field tool_name)" in
  Edit|Write|MultiEdit|NotebookEdit)
    while IFS= read -r f; do
      [ -z "$f" ] && continue
      case "$(basename "$f")" in
        .env.example) ;;
        .env|.env.*) decide deny "Blocked: $f holds real secrets. Edit .env.example (placeholders only) and let the user fill .env." ;;
      esac
    done <<< "$(field files)"
    if field content | grep -qE -- "$SECRET_RE"; then
      decide deny "Blocked: the content looks like a real API key or private key. Use a placeholder and read secrets from env."
    fi
    exit 0
    ;;

  Bash)
    cmd="$(field command)"
    [ -z "$cmd" ] && exit 0

    # Reading .env into the transcript (cat/less/head/tail/grep/source on .env, not .env.example).
    if printf '%s' "$cmd" | grep -qE '\b(cat|less|more|head|tail|bat|grep|rg|sed|awk|source)\b[^|;&]*(^|[[:space:]/])\.env([[:space:]]|$|\.[a-z]+)' \
       && ! printf '%s' "$cmd" | grep -qE '\.env\.example'; then
      decide deny "Blocked: reading .env would put secrets in the conversation. Use .env.example to see which variables exist."
    fi

    # Staging .env, or blanket adds that could pick it up when .gitignore is missing.
    if printf '%s' "$cmd" | grep -qE '\bgit[[:space:]]+add\b[^|;&]*(^|[[:space:]/])\.env([[:space:]]|$)'; then
      decide deny "Blocked: never commit .env."
    fi
    if printf '%s' "$cmd" | grep -qE '\bgit[[:space:]]+add\b[^|;&]*([[:space:]]-A\b|[[:space:]]--all\b|[[:space:]]\.([[:space:]]|$))' \
       && ! grep -qxE '\.env' "${CLAUDE_PROJECT_DIR:-.}/.gitignore" 2>/dev/null; then
      decide deny "Blocked: 'git add .' or '-A' while .gitignore does not list .env. Add .env to .gitignore first, or stage files by name."
    fi

    # rm with both recursive and force flags, in any rm segment of a chained command.
    while IFS= read -r seg; do
      [ -z "$seg" ] && continue
      if printf '%s' "$seg" | grep -qE '(^|[[:space:]])(-[a-zA-Z]*[rR]|--recursive)' \
         && printf '%s' "$seg" | grep -qE '(^|[[:space:]])(-[a-zA-Z]*f|--force)'; then
        decide deny "Blocked: rm -rf. Delete specific paths deliberately, or ask the user."
      fi
    done <<< "$(printf '%s' "$cmd" | grep -oE '\brm\b[^|;&]*')"

    if printf '%s' "$cmd" | grep -qE '\bgit[[:space:]]+push\b[^|;&]*([[:space:]])(--force|--force-with-lease|-f)\b'; then
      decide deny "Blocked: force push rewrites history, and the commit history is part of the submission."
    fi
    if printf '%s' "$cmd" | grep -qE '\bgit[[:space:]]+push\b'; then
      decide ask "Pushing publishes commits to GitHub. Confirm this push."
    fi
    exit 0
    ;;
esac
exit 0
