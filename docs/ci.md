# Using bni in CI

`bni check` needs no install and no network, so it can run before or without `npm ci`.

## GitHub Actions

```yaml
name: dependencies
on: [pull_request]
permissions:
  contents: read
jobs:
  undeclared:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx --yes better-npm-install@2 check . --json > bni.json || true
      - run: npx --yes better-npm-install@2 check .
```

The second step fails the job on exit code 1 (undeclared packages) or 2 (analysis error). The first keeps the JSON
for later steps or artifacts. Pin the version you tested.

## Reading the JSON

```sh
bni check . --json | jq -r '.issues[] | select(.code=="UNDECLARED") | "\(.manifest)\t\(.package)\t\(.section)"'
```

- `exitCode` in the document matches the process exit code.
- `errors` non-empty means the analysis was incomplete; do not treat the run as clean.
- `warnings` (computed imports, skipped nested packages, root-only dev tooling) do not change the exit code.

## Agents

An agent can apply a fix without a terminal only by naming the packages and passing `--yes`:

```sh
bni fix . --workspace apps/web --only date-fns --yes --json
```

This looks up only `date-fns` on registry.npmjs.org, installs the exact latest version into
`apps/web/package.json`, and re-checks. If the name is not found, the lookup fails, or a lockfile changes during
the run, nothing is installed and the exit code is 2.
