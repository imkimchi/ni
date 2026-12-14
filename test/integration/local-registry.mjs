// Minimal read-only npm registry for integration tests: serves fixed packuments and tarballs from memory.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

function packTarball(name, version, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bni-pkg-'))
  try {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name, version, main: 'index.js', license: 'MIT'}))
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, f)), {recursive: true})
      writeFileSync(path.join(dir, f), c)
    }
    const out = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], {cwd: dir, encoding: 'utf8', env: {...process.env, npm_config_loglevel: 'silent'}}))
    return readFileSync(path.join(dir, out[0].filename))
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

export async function startRegistry(packages) {
  const tarballs = new Map()
  const docs = new Map()
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '')
    if (tarballs.has(url)) {
      res.writeHead(200, {'content-type': 'application/octet-stream'})
      return res.end(tarballs.get(url))
    }
    const doc = docs.get(url)
    if (doc) {
      res.writeHead(200, {'content-type': 'application/json'})
      return res.end(JSON.stringify(doc))
    }
    res.writeHead(404, {'content-type': 'application/json'})
    res.end('{"error":"not found"}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/`
  for (const {name, version, files} of packages) {
    const tgz = packTarball(name, version, files)
    const file = `${name}/-/${name.split('/').pop()}-${version}.tgz`
    tarballs.set(file, tgz)
    const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`
    const shasum = createHash('sha1').update(tgz).digest('hex')
    docs.set(name, {
      name,
      'dist-tags': {latest: version},
      versions: {[version]: {name, version, main: 'index.js', dist: {tarball: base + file, integrity, shasum}}},
      time: {[version]: '2024-01-01T00:00:00.000Z', created: '2024-01-01T00:00:00.000Z', modified: '2024-01-01T00:00:00.000Z'},
    })
  }
  return {base, requests: () => server, close: () => new Promise(r => server.close(r))}
}
