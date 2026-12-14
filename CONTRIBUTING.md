# Contributing

Requirements: Node.js 22 or newer, npm. pnpm is needed for the pnpm integration tests (they are skipped without it).

```sh
npm ci
npm run typecheck
npm test                 # builds, then runs unit tests (no network)
npm run test:integration # real npm/pnpm installs against a local in-process registry
npm run test:pack        # packs the tarball, installs it in a temp project, runs the bin
```

Guidelines:

- Add a failing test before changing behavior. Unit tests live in `test/unit`, use temp folders from
  `test/helpers.mjs`, and replace `fetch` and the process runner.
- `bni check` must stay offline and read-only. Never add a code path that runs project code (bundler configs,
  scripts) during a check.
- JSON output is a contract. Adding an optional field is fine; renaming or removing a field or code needs a new
  `schemaVersion`. Keep `docs/schema-v1.json` in sync with `src/types.ts` (a test checks the code lists).
- Do not add a CLI option that points bni at another registry URL. Tests inject one through the `Io` object.
- Keep output deterministic: sorted, relative POSIX paths, no timestamps.
