# Migrating from ni 1.x to bni 2.0

Baseline: `better-npm-install@1.3.0` (npm `latest`, bin `ni` → `lib/index.js`), repository commit
`914a8b9891bdde0a3849763a31a4cebeea0f7f30`.

The 1.x code was read, not run. It installs packages as soon as it starts, so it was never executed against
test projects.

## Behavior changes

| Area | 1.x | 2.0 |
| --- | --- | --- |
| Command | `ni [folder]` | `bni [check] [folder]`, `bni fix [folder]`. No `ni` alias. |
| Default action | Always runs `npm install <every name in dependencies>` first (the `node_modules` count check compares `number.length`, which is always undefined), then `npm install --save` for every missing import | Read-only check. No network, no installs, no writes |
| Installing | Automatic, no confirmation, through a shell string (`exec("npm install " + names)`) | Only `bni fix`, after confirmation (or `--yes --only` without a terminal), as an argument array without a shell, with `--ignore-scripts --save-exact` |
| Versions | Whatever `npm install` picks; afterwards prints `npm show <name> version` | Exact latest version verified on the registry before install |
| Files | `**/*.js` only | `.js .jsx .mjs .cjs .ts .tsx .mts .cts`; skips `dist`, `build`, `coverage`, `.next`, `.yarn`, `*.d.ts`, symlinks |
| Import detection | Regex on `from '…'` / `require('…')`; single quotes only; matched comments and strings | TypeScript parser: every import form, any quote style, ignores comments, strings and shadowed `require` |
| Subpaths | `lodash/fp` was skipped (regex stops at `/`), scoped packages missed | Normalized: `lodash/fp` → `lodash`, `@scope/pkg/x` → `@scope/pkg` |
| Built-ins | `fs`, `path`, … reported as missing and installed from npm | Excluded (`node:` prefix and bare names) |
| Declared means | In `dependencies` only | In any of `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies` |
| Workspaces | Not supported; one `package.json` for the whole tree | Each file belongs to its nearest package; workspace roots check all members |
| Aliases | Not supported | `tsconfig.json`/`jsconfig.json` `paths` and `baseUrl` (local `extends` followed) |
| Package managers | npm only | Detects npm, pnpm, Yarn, Bun; runs npm and pnpm |
| State | Module-level arrays (results leak between calls in one process) | Fresh state per call |
| Output | Spinners and emoji | Plain text, or JSON schema v1 with stable exit codes |
| Exit code | No explicit exit codes; failures were printed and the process exited 0 | 0 / 1 / 2 (see README) |
| Node.js | Built with Babel 6 for Node 8 | Node.js 22+, ESM |
| Programmatic API | `lib/index.js` (an executable script, not an API) | `import {scan, plan, runCli} from 'better-npm-install'`; new in 2.0, less stable than the CLI and JSON output |

## Command mapping

| You ran | Run now |
| --- | --- |
| `ni` | `bni` (check only), then `bni fix --dry-run` to see commands |
| `ni ./project` | `bni check ./project` |
| (wanted install) | `bni fix ./project --only <names>` |
| `npm i -g better-npm-install` | `npm i -g better-npm-install` still works; the command is `bni` |

## Removed

- The initial `npm install` of everything in `dependencies`. Use your package manager's own install.
- Automatic `--save` installs.
- `src/npm.js` (shell-string npm wrapper), `.babelrc`, `.travis.yml`, `xo --fix` as the test command.

## Repository changes

- Sources are TypeScript in `src/`, built to `dist/` with `tsc`. Tests use `node:test`.
- CI moved from Travis CI to GitHub Actions (`.github/workflows/ci.yml`).
- `package-lock.json` is committed.
