# PSNP++

Two-way sync for PSNP+ game lists: a userscript (Tampermonkey) plus a small Python sidecar that stores the lists. Website: trippixn.com/psnppp.

## Layout

- `userscript/src/` is the script: `main.mjs` boots; `sync/` (merge, cycle, client), `storage/` (config, backups, migration), `logging/`, `ui/` (chip, panel, settings, theme), `constants/`.
- `userscript/build.mjs` bundles it into `dist/` using `userscript/banner.txt`. `dist/` is the shipped release: users install it. Only `npm run release` rebuilds it; never format or hand-edit it.
- `sidecar/` is the FastAPI service (`app.py` routes, `store.py` SQLite, `schemas.py` bodies, `digest.py`, `treelog.py`, `alarm.py`); `sidecar/deploy/` holds the systemd units and guard scripts.
- `scripts/` holds release, secrets and icon tooling.

## Run and test

- `npm test` runs the userscript tests; `npm run lint` runs ESLint; `npm run build` builds into `dist/`.
- `npm run test:sidecar` runs the sidecar pytest suite.
- `npm run format` runs Prettier. Python is formatted with `ruff format sidecar`.
- `npm run release` is the only way to publish (bump, test, build, deploy, verify).

## Hard rules

- Leave the `==UserScript==` banner and `@version` flow alone; the version comes from `package.json` only.
- Storage keys and user-visible text do not change without a migration (`userscript/src/storage/migrate.mjs`).
- Files stay under 600 lines (tests 1,000); one job per file.
- Commit as Trippixn only. Deploy only when asked, in one batch.

## Code style

The standard is `~/Developer/readme-kit/CODE-STYLE.md`.

- Header: every source file opens with the house header (`PSNP++ - <Title>`, paragraph, Author, Website, Server). Tests have none.
- Dividers: `// ====...` (77 `=`) plus a Title Case name wherever a file has two or more sections.
- Comments: English only, say why not what, no owner quotes or ticket IDs; JSDoc or docstrings on public names.
- Formatters: Prettier (`.prettierrc.json`) for JS/JSON/CSS and Ruff (`pyproject.toml`) for Python, both line width 120. Format passes are their own commit.
