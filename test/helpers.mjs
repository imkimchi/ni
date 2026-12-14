import {mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {runCli} from '../dist/core.js'

const created = []
process.on('exit', () => {
  for (const d of created) rmSync(d, {recursive: true, force: true})
})

/** Create a temp project. Values that are objects are written as JSON. */
export function fixture(files, prefix = 'bni-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  created.push(dir)
  writeTree(dir, files)
  return dir
}

export function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel)
    mkdirSync(path.dirname(abs), {recursive: true})
    writeFileSync(abs, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
  }
}

export function readJsonFile(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function fakeFetch(handler) {
  const calls = []
  const fn = async (url, init) => {
    calls.push(url)
    return handler(url, init)
  }
  fn.calls = calls
  return fn
}

export const noFetch = fakeFetch(() => {
  throw new Error('network must not be used')
})

export function jsonResponse(status, body) {
  return {status, json: async () => body}
}

export function packument(name, version) {
  return jsonResponse(200, {name, 'dist-tags': {latest: version}, versions: {[version]: {name, version}}})
}

export function fakeRunner(effect = () => 0) {
  const calls = []
  const fn = async (argv, cwd, env) => {
    calls.push({argv, cwd})
    const code = await effect(argv, cwd, env)
    return typeof code === 'object' ? code : {code}
  }
  fn.calls = calls
  return fn
}

/** Run the CLI in-process with injected adapters. */
export async function run(argv, {cwd, fetch = fakeFetch(() => {
  throw new Error('network must not be used')
}), runner, answers = [], interactive = false, env = {}, platform = 'linux', registryBase = 'https://registry.npmjs.org/', home = null} = {}) {
  let stdout = ''
  let stderr = ''
  const prompts = []
  const queue = [...answers]
  const r = runner ?? fakeRunner(() => {
    throw new Error('runner must not be used')
  })
  const code = await runCli(argv, {
    stdout: t => (stdout += t),
    stderr: t => (stderr += t),
    prompt: async q => {
      prompts.push(q)
      return queue.shift() ?? ''
    },
    fetch,
    runner: r,
    interactive,
    color: false,
    cwd: cwd ?? process.cwd(),
    env,
    home,
    platform,
    registryBase,
  })
  return {code, stdout, stderr, prompts, json: () => JSON.parse(stdout), runner: r, fetch}
}
