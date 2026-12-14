#!/usr/bin/env node
import os from 'node:os'
import {createInterface} from 'node:readline/promises'
import {spawnRunner} from './apply.js'
import {runCli} from './commands.js'
import {PUBLIC_REGISTRY, type FetchLike} from './registry.js'

const interactive = Boolean(process.stdin.isTTY && process.stderr.isTTY)

async function prompt(question: string): Promise<string> {
  const rl = createInterface({input: process.stdin, output: process.stderr})
  try {
    return await rl.question(question)
  } finally {
    rl.close()
  }
}

const exitCode = await runCli(process.argv.slice(2), {
  stdout: text => process.stdout.write(text),
  stderr: text => process.stderr.write(text),
  prompt,
  fetch: globalThis.fetch as unknown as FetchLike,
  runner: spawnRunner,
  interactive,
  color: Boolean(process.stdout.isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb',
  cwd: process.cwd(),
  env: process.env,
  home: os.homedir(),
  platform: process.platform,
  registryBase: PUBLIC_REGISTRY,
})
process.exitCode = exitCode
