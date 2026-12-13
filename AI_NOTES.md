# AI notes

## Setup

- **Assistant:** Claude Code.
- **Project instructions:** `CLAUDE.md` (a short map), and `.claude/rules/` for coding rules: `always.md` for every session; `api.md`, `web.md` and `rag.md` scoped by path.
- **Hooks** (`.claude/hooks/`):
  - a guard that blocks secret leaks, destructive commands and force pushes
  - a router that points each prompt to the matching design doc in `docs/`
- **Git pre-commit check** (`.githooks/`): blocks committing env files or key-like strings.
- **Design first:** `docs/` was written before code, and the AI is told to read the matching doc before changing a subsystem.

## When the AI was wrong

Each entry: what it got wrong, how it was caught, and the fix.

<!-- Add entries as they happen, with the date and the commit that fixed it. -->
