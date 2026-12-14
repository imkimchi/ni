import {createHash} from 'node:crypto'
import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs'
import path from 'node:path'

export function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

/** POSIX path of `target` relative to `from`; '.' when equal. */
export function rel(from: string, target: string): string {
  const r = toPosix(path.relative(from, target))
  return r === '' ? '.' : r
}

/** Join a relative directory and a file name without producing './x'. */
export function joinRel(dir: string, file: string): string {
  return dir === '' || dir === '.' ? file : `${dir}/${file}`
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

export function realpath(p: string): string {
  return realpathSync.native(p)
}

export function isInside(parent: string, child: string): boolean {
  const r = path.relative(parent, child)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

export function hashFile(p: string): string | null {
  if (!existsSync(p)) return null
  return createHash('sha256').update(readFileSync(p)).digest('hex')
}

export type JsonResult = {ok: true; value: unknown} | {ok: false; message: string}

export function readJson(p: string): JsonResult {
  let text: string
  try {
    text = readFileSync(p, 'utf8')
  } catch (error) {
    return {ok: false, message: `cannot read file (${(error as NodeJS.ErrnoException).code ?? 'error'})`}
  }
  try {
    return {ok: true, value: JSON.parse(text.replace(/^﻿/, ''))}
  } catch (error) {
    return {ok: false, message: `invalid JSON: ${(error as Error).message.replace(/ in JSON at position.*$/, '')}`}
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
