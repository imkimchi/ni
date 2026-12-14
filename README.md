# bni (better-npm-install)

> **v2 changes the command and the behavior.** v1's `ni [folder]` installed packages as soon as it ran.
> v2 installs the `bni` command, and `bni check [folder]` only reads. Nothing is installed unless you run
> `bni fix` and approve it. See [Upgrading from v1](#upgrading-from-v1).

`bni` finds packages your code imports but that are missing from the `package.json` that owns the code. That
code works on your machine because the package happens to be in `node_modules`, often hoisted from the
workspace root, and then fails after a clean install, in CI, or when another workspace uses it.

Developers and coding agents get the same result: as text, or as one JSON document.

## Before and after

A pnpm workspace. `apps/web/src/cart.ts` imports `date-fns/format`. The root `package.json` lists `date-fns`,
but `apps/web/package.json` does not.

```console
$ bni check .
bni check · pnpm · 1 file

apps/web/package.json
  ✖ date-fns  not declared; suggest dependencies
      declared only in the workspace root package.json; root declarations are not inherited by members
      apps/web/src/cart.ts:1:22  date-fns/format

1 undeclared dependency in 1 manifest.
Preview: bni fix . --workspace apps/web --only date-fns --dry-run

$ bni fix . --workspace apps/web --only date-fns --yes
bni fix · pnpm · 1 file
Installed. Checked again:

Actions
  [applied] apps/web/package.json
      $ (cd apps/web && pnpm add --ignore-scripts --save-exact date-fns@4.4.0)
      changed: apps/web/package.json, pnpm-lock.yaml

No undeclared dependencies.
```

The output above is from a real run. Only `apps/web/package.json` and `pnpm-lock.yaml` changed. The root manifest
was not touched.

## Install

```sh
npx better-npm-install check .
```

Or add it to a project with `npm i -D better-npm-install` and run `bni`. Requires Node.js 22 or newer.

## Why use it with pnpm (or any workspace)

pnpm's strict `node_modules` already catches many phantom dependencies at runtime. Imports still resolve when:

- the package is declared at the workspace root (Node walks up to the root `node_modules`),
- it is hoisted by `public-hoist-pattern`, `shamefully-hoist` or `node-linker=hoisted`,
- you test with npm, Yarn or Bun, which hoist by default.

Each of these breaks for someone else: the published package, a Docker build of one app, or a CI job that
installs one workspace. `bni` reports the package against the manifest that should declare it, so you add it to
that package only.

## Commands

```sh
bni                              # same as: bni check .
bni check .                      # read-only: no network, no installs, no file changes
bni check . --json               # one JSON document on stdout
bni check . --verify             # also ask registry.npmjs.org whether each missing name exists
bni fix . --dry-run              # show the commands, offline
bni fix . --workspace apps/web --only date-fns
bni fix . --workspace apps/web --only date-fns --yes --json
```

- **At a workspace root** every member is checked. **In a member** only that member; the workspace is read only
  to know local package names and the package manager.
- **`fix` changes one `package.json` per run.** If several have missing packages, pass `--workspace <path>`
  (relative to the folder). `--only` takes exact package names, comma-separated. Nothing outside that list is
  touched.
- **Sections.** Packages used at runtime go to `dependencies`. Packages used only in tests, stories, tool configs
  or `import type` are suggested for `devDependencies`. If a package is used both ways, runtime wins. `--dev`
  puts the selection into `devDependencies`. If one run would mix both kinds, `bni` asks you to split it.
- **Interactive `fix`** asks before looking up names on the registry, then shows the package names, exact
  versions, target manifest, package manager and command, and asks again. The default answer is No.
- **Without a terminal** (CI, agents, `--json`), `fix` needs both `--yes` and `--only`. `--yes` cannot force a
  name that was not found, failed to verify, or needs manual review.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Nothing to report |
| 1 | Undeclared packages or items to review remain, or you declined a fix |
| 2 | Invalid arguments, incomplete analysis (unreadable file, syntax error, bad config), failed verification, or failed install. 2 wins over 1. |

### JSON

`--json` prints one document matching [`docs/schema-v1.json`](docs/schema-v1.json), including on errors. No
colors, progress, absolute paths or timestamps. Paths are POSIX and relative to the folder you passed. Lines and
columns start at 1. Output for the same input is byte-identical.

```json
{
  "schemaVersion": 1,
  "manager": "pnpm",
  "issues": [{
    "code": "UNDECLARED",
    "manifest": "apps/web/package.json",
    "package": "date-fns",
    "section": "dependencies",
    "registry": "unchecked",
    "reason": "declared only in the workspace root package.json; root declarations are not inherited by members",
    "references": [{"file": "apps/web/src/cart.ts", "line": 1, "column": 22, "specifier": "date-fns/format"}]
  }],
  "warnings": [],
  "errors": [],
  "actions": [],
  "exitCode": 1
}
```

For CI, see [docs/ci.md](docs/ci.md).

## Support

| | npm | pnpm | Yarn | Bun |
| --- | --- | --- | --- | --- |
| Detect (packageManager field, lockfile) | yes | yes | yes | yes |
| Workspaces | `workspaces` | `pnpm-workspace.yaml` | `workspaces` | `workspaces` |
| Suggested command (`fix --dry-run`) | yes | yes | yes | yes |
| `bni fix` runs it | yes | yes | no, run the command yourself | no, run the command yourself |

| Platform | `check`, `fix --dry-run` | `fix` (runs the package manager) |
| --- | --- | --- |
| Linux, macOS | yes | yes |
| Windows | yes | not in 2.0 |

Files read: `.js .jsx .mjs .cjs .ts .tsx .mts .cts`. Skipped: `node_modules`, `.git`, `dist`, `build`,
`coverage`, `.next`, `.yarn`, `*.d.ts`, and symbolic links. A nested `package.json` that is not a workspace
member is its own boundary and is not merged into the parent.

Imports found: `import`, `import type`, `export … from`, side-effect imports, `import x = require()`, `require()`
and `import()` with a string literal. Comments and strings are ignored, and so is a `require` that is a local
variable. Computed paths become warnings. Node built-ins, relative paths, URLs, `#imports`, the package's own
name, and `tsconfig.json`/`jsconfig.json` `paths`/`baseUrl` aliases that point to real files are not reported.

## Offline by default, and limits on what runs

- `bni check` and `bni fix --dry-run` make **no network requests** and **write nothing**.
- `bni check --verify` sends only the missing package names to `registry.npmjs.org`. Names are skipped when
  `.npmrc` or `npm_config_registry` points to another registry, when their scope is routed elsewhere, or when
  their scope matches local workspace packages. `bni` never reads or sends tokens.
- A name that returns 404 is `not_found`. An auth error, rate limit, server error or 5-second timeout is
  `unknown` and counts as a failed check (exit 2). `bni fix` only installs names it found, pinned to the exact
  version it found.
- `bni fix` runs only `npm install --ignore-scripts --save-exact …` (from the workspace root, with `--workspace`)
  or `pnpm add --ignore-scripts --save-exact …` (in the package folder, `-w` only for the root). Arguments are
  passed as an array, never through a shell. It never installs global packages, changes global config,
  installs a package manager or passes force flags.
- Before running, `bni` hashes the target `package.json` and the lockfiles. If either changed since the plan was
  shown, nothing runs. On failure it lists the files that changed and undoes nothing (no `git reset`).
- **Run `fix` only in repositories you trust.** The package manager reads the project's own configuration.
- Local workspace packages (`LOCAL_UNDECLARED`) are reported but never looked up or installed; add them with your
  workspace protocol (`workspace:*`).
- `bni` does not create package managers, remove unused dependencies, install globally, guess at misspelled names,
  open pull requests, or call AI services. A package existing on npm says nothing about whether it is the right
  or a safe package.
- `fix` pins the latest version. It does not yet copy the version used elsewhere in the workspace or use pnpm
  catalogs.

## Upgrading from v1

| v1 (`ni`) | v2 (`bni`) |
| --- | --- |
| `ni [folder]` | `bni check [folder]` |
| Ran `npm install` first, then installed every missing import with `--save` | Reads only. Installing needs `bni fix` and your approval |
| `.js` files, regex matching | JS and TS, parsed with the TypeScript parser |
| One `package.json`, `dependencies` only | Each file's owning package, all four dependency sections, workspaces |

The command is now `bni` so it does not collide with other tools named `ni` (for example `@antfu/ni`). v2 has no
`ni` alias. If you installed v1 globally, run `which ni` after upgrading to see what `ni` points to now; leave it
alone if it belongs to another tool. The
old `lib/index.js` is gone; the JavaScript API (`better-npm-install` exports `scan`, `plan`, `runCli`) is new in 2.0
and is less stable than the CLI and JSON output. Full list: [docs/migration-v2.md](docs/migration-v2.md).

## License

MIT
