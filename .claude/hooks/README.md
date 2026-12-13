# Hooks and commit checks

## Claude Code hooks (registered in `.claude/settings.json`)

| File | Event | What it does |
|---|---|---|
| `guard.sh` | PreToolUse (`Edit\|Write\|MultiEdit\|NotebookEdit\|Bash`) | Blocks writing `.env` files and content that looks like a real key; blocks reading or staging `.env`, `rm -rf` and force push; asks before any `git push`. Fails closed if `node` is missing. |
| `doc-router.mjs` | UserPromptSubmit | Matches keywords in the prompt and adds a pointer to the matching `docs/` file, so Claude reads the design before changing code. |
| `parse-payload.mjs` | (helper) | Reads fields from the hook JSON payload with Node, so the hooks need no `jq`. |

Try a hook by hand:

```bash
echo '{"tool_name":"Bash","tool_input":{"command":"cat .env"}}' | bash .claude/hooks/guard.sh
echo '{"prompt":"fix the table chunker"}' | node .claude/hooks/doc-router.mjs
```

## Git pre-commit check (`.githooks/pre-commit`)

It runs for every commit, from Claude or a person, and refuses the commit if:
- a staged file is `.env` or `.env.*` (other than `.env.example`), or
- a staged added line looks like a real key.

Enable it once per clone:

```bash
git config core.hooksPath .githooks
```

It then runs `pnpm lint`, `pnpm typecheck` and the unit tests (`pnpm test:unit`). The integration tests need Postgres, so they run with `pnpm test`, not on every commit.
