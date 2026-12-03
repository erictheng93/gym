# Scripts

Utility scripts for Gym Nexus (runtime: bun).

## `check.sh` (active)

Claude Code `PostToolUse` hook, run after every Edit/Write (see "Auto-Fix Policy" in the root `CLAUDE.md`).
It reads the hook JSON from stdin, takes `tool_input.file_path`, and:

1. Exits silently unless the file is `.ts`, `.tsx`, `.js`, `.jsx` or `.vue` and its path contains `backend` or `frontend`
   (that directory becomes the module to check).
2. Runs `bunx eslint <file>` in the module.
3. Runs `bun run typecheck` in the module (whole module, not just the file).
4. Finds a related test and runs it with `bunx vitest run <test>`: the file itself if it is a `*.test|spec.*`,
   otherwise `<name>.test|spec.ts(x)` in the same directory, or (backend only in practice) `backend/tests/<name>.test|spec.ts`.

Any errors are printed to stdout (this becomes Claude's context, so it fixes them automatically). The script always exits 0.
Requires `bun` on PATH. Manual run:

```bash
echo '{"tool_input":{"file_path":"/abs/path/to/backend/src/foo.ts"}}' | bash scripts/check.sh
```

## Legacy Directus-era scripts (obsolete)

> The backend is now Hono.js + Drizzle on port 8056. Directus and `backend/src/hooks` were removed, so the scripts
> below no longer work against the current stack. They are kept for reference only; do not use them for testing.
> Use `cd backend && bun run test` and `cd frontend && bun run test:e2e` instead.

| Command (`cd scripts && bun install`) | File | Original purpose |
|---------|------|-------------|
| `bun run test:api` | `test-directus-api.ts` | Directus API connectivity (health, login, members) |
| `bun run test:hooks` | `test-hooks-api.ts` | Directus business-logic hooks via API (pause extension, class deduction, resume, member status) |
| `bun run test:hooks:db` | `test-hooks-functionality.ts` | Hooks verified by querying the DB through Docker, Directus extension loading |

The `package.json` scripts still invoke them via `tsx`.
