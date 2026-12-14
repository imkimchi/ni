# Benchmark: bni 2.0.0-rc.0 vs Knip "unlisted"

Measured 2026-12-14 on macOS (Apple Silicon), Node v26.10.0. Each project was shallow-cloned into a temporary
folder. Nothing in the target projects was installed or executed by bni (no `node_modules`). Knip loads project
config files, and because dependencies were not installed some of those loads failed (noted below).

Commands:

```sh
node dist/cli.js check <clone> --json
knip --include unlisted --reporter json --no-exit-code --no-progress   # Knip 6.56.0, run inside <clone>
```

Times are the best of 3 runs, wall clock, including Node startup.

## Projects

| Type | Repository | Commit | Source files bni read |
| --- | --- | --- | --- |
| Single package, CommonJS | https://github.com/expressjs/express | `43fca52d28a422c8be48fd489cbd4f2d6152bab6` | 142 |
| TypeScript + `@/*` path alias (Next.js) | https://github.com/shadcn-ui/taxonomy | `298a8857c7128a0d121e7f699dfd729f23b3966d` | 129 |
| pnpm workspace (catalogs, 20+ packages) | https://github.com/vuejs/core | `c38f697f17840716c2ce6cdaba26ed7853b1c1e3` | 506 |

## Injected omissions

For each project a copy had one known declaration removed:

| Project | Removed | Expected manifest | bni | Knip |
| --- | --- | --- | --- | --- |
| express | `debug` from `dependencies` | `package.json` | Found, `package.json`, 2 references | Found (2 files) |
| taxonomy | `zod` from `dependencies` | `package.json` | Found, `package.json`, 12 references (through `@/` imports too) | Found (12 files) |
| vue core | `estree-walker` from `packages/compiler-core` `dependencies` | `packages/compiler-core/package.json` | Found, attributed to `packages/compiler-core/package.json`, marked "declared only in the workspace root" | **Not reported** |

Knip does not report the vue core case because the root `package.json` also lists `estree-walker`, and Knip
treats root dependencies as available to every workspace. That is the exact situation bni is built for: it
works in the monorepo and breaks for anyone installing `@vue/compiler-core` alone.

## Unmodified projects

| Project | bni result | Knip unlisted | bni time | Knip time |
| --- | --- | --- | --- | --- |
| express | 2 issues: `online`, `redis` in `examples/online/index.js`, attributed to the root `package.json` | 0 | 0.35 s | 0.33 s |
| taxonomy | 0 issues | 0 | 0.35 s | 0.30 s |
| vue core | 0 issues, 10 `ROOT_DEV_DECLARATION` warnings (vitest, puppeteer, esbuild, typescript used only by tests and declared at the root) | 94 (all local workspace packages: `vue`, `@vue/*`) | 0.81 s | 0.62 s |

Notes on the differences:

- **express `online`/`redis`.** These are real imports in an example that is not declared anywhere. Knip does not
  report them, likely because the `examples/` entry is not part of its default entry files. They are true
  "undeclared" findings for the repository but not for the published package; bni has no notion of what is
  published. A user who does not care can delete or ignore the example. Counted as true positives, low value.
- **vue core local packages.** Knip reports 94 imports of local workspace packages (for example `@vue/shared`
  from `packages/vue-compat`). bni resolves these through the root `tsconfig.json` `paths` (`"@vue/*":
  ["./packages/*/src"]`), finds real files, and excludes them as local aliases, by design. Vue bundles these
  packages, so neither answer is wrong; bni stays silent here. If you want those reported, Knip is the better
  tool.
- **vue core root dev tooling.** Test-only imports of packages declared only at the workspace root are warnings,
  not issues: a clean install of the workspace still provides them. Runtime imports of root-only packages are
  issues (the README demo and the `estree-walker` case above).
- Knip printed `Error loading vitest.config.ts (Cannot find module 'vitest/config')` and similar for vue core
  because nothing was installed. Its results may differ with dependencies installed; bni's do not depend on that.
- Timing is roughly equal. bni parses every file with the TypeScript parser and does no module resolution.

## Result

- Controlled fixtures (unit + integration tests): all expected diagnostics match.
- Injected omissions: 3 of 3 attributed to the correct manifest. No wrong install candidates were produced in
  the three projects: the only `UNDECLARED` items on unmodified projects are the express example imports, which are
  real.
- Rule changes made because of this benchmark:
  1. An alias pattern that also matches a declared package (`@vue/*` vs. `@vue/repl`) no longer becomes
     `ALIAS_UNRESOLVED`.
  2. Dev-only use of a package declared at the workspace root became the `ROOT_DEV_DECLARATION` warning instead
     of an install candidate.

## Limits

- Three projects is a sanity check, not a benchmark suite. Numbers above are from one machine.
- bni does not read bundler configs. Aliases defined only in Vite/webpack configs show up as
  `NONSTANDARD_SPECIFIER` warnings (for `@/` or `~/`). Valid-looking names that match a folder or file at the
  package root or in `src/` (`components/Button` with `src/components/`) become `ALIAS_UNRESOLVED` for manual
  review. A valid-looking alias with no such folder would still be reported as `UNDECLARED`; `fix` then
  requires a registry match and your confirmation before installing anything.
- bni does not know which files are published, so example and script folders count like source.
- Knip answers more questions (unused files, exports, dependencies). This comparison covers only its
  `unlisted` category.
