# Changelog

## 2.0.0 (2026-12-14)

Same code as 2.0.0-rc.0, published as `latest`.

## 2.0.0-rc.0 (2026-12-14, `next`)

Rewrite. The command is now `bni`, and checking no longer installs anything. See
[docs/migration-v2.md](docs/migration-v2.md).

### Added

- `bni check`: offline, read-only detection of imports missing from the `package.json` that owns the code.
- Workspaces: npm/Yarn/Bun `workspaces` and `pnpm-workspace.yaml`. Root declarations are not inherited by members.
- TypeScript and JSX, all import forms, parsed with the TypeScript compiler API.
- `tsconfig.json`/`jsconfig.json` `paths` and `baseUrl`, including local `extends`.
- Package manager detection from `packageManager` and lockfiles, with `--pm` for missing information.
- `check --verify`: opt-in lookup of missing names on registry.npmjs.org.
- `bni fix`: one manifest per run, exact names (`--only`), confirmation (or `--yes` with `--only`), registry-verified
  exact versions, `npm install`/`pnpm add` with `--ignore-scripts --save-exact`, file-change guard, re-check.
- `--json` output with schema v1 (`docs/schema-v1.json`) and exit codes 0/1/2.

### Removed

- The `ni` command and automatic installs.
- Babel 6 build, Travis CI, `xo --fix` test script.
