// Getting projects in and out: share links, TwinCAT files, plain text, browser storage.

import { deflateSync, inflateSync, strFromU8, strToU8, zipSync } from 'fflate'
import { exportUnit, type ExportedFile } from '../engine/tcxml'
import type { ProjectFile } from '../engine/loader'

export interface SavedProject {
  v: 1
  files: ProjectFile[]
  active?: string
  /** Example the project started from; also selects the machine. */
  example?: string | null
  scene?: string | null
  cycleMs?: number
  scope?: string[]
  modified?: boolean
  /** The SysML v2 model the files are made from. */
  sysml?: string
}

const b64url = (u8: Uint8Array) => {
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return u8
}

export function encodeProject(p: SavedProject): string {
  const slim = { v: 1, f: p.files.map(f => [f.name, f.text, f.readOnly ? 1 : 0]), e: p.example ?? null, s: p.scene ?? null, c: p.cycleMs ?? 10, o: p.scope ?? [], ...(p.sysml === undefined ? {} : { m: p.sysml }) }
  return b64url(deflateSync(strToU8(JSON.stringify(slim)), { level: 9 }))
}

export function decodeProject(data: string): SavedProject | null {
  try {
    const o = JSON.parse(strFromU8(inflateSync(unb64url(data))))
    if (o.v !== 1 || !Array.isArray(o.f)) return null
    const files: ProjectFile[] = o.f.filter((x: any) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string')
      .map((x: any) => ({ name: x[0], text: x[1], readOnly: !!x[2] }))
    if (!files.length) return null
    return { v: 1, files, example: typeof o.e === 'string' ? o.e : null, scene: typeof o.s === 'string' ? o.s : null, cycleMs: typeof o.c === 'number' ? o.c : 10, scope: Array.isArray(o.o) ? o.o.filter((x: any) => typeof x === 'string') : [], modified: true, ...(typeof o.m === 'string' ? { sysml: o.m } : {}) }
  } catch {
    return null
  }
}

const STORE_KEY = 'firstscan.project.v1'
export function saveLocal(p: SavedProject) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(p)) } catch { /* storage may be unavailable */ }
}
export function loadLocal(): SavedProject | null {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return null
    const p = JSON.parse(raw)
    if (p?.v !== 1 || !Array.isArray(p.files) || !p.files.length) return null
    return p
  } catch { return null }
}
export function pref(key: string, value?: string): string | null {
  try {
    if (value === undefined) return localStorage.getItem('firstscan.' + key)
    localStorage.setItem('firstscan.' + key, value)
    return value
  } catch { return null }
}

// ───────── export ─────────
export function exportTwinCat(files: ProjectFile[]): ExportedFile[] {
  const out: ExportedFile[] = []
  const seen = new Set<string>()
  for (const f of files) {
    for (const e of exportUnit(f.name, f.text)) {
      let path = e.path
      for (let n = 2; seen.has(path.toLowerCase()); n++) path = e.path.replace(/(\.\w+)$/, `_${n}$1`)
      seen.add(path.toLowerCase())
      out.push({ path, xml: e.xml })
    }
  }
  return out
}

export function zipTwinCat(files: ExportedFile[]): Uint8Array {
  const tree: Record<string, Uint8Array> = {}
  // TwinCAT writes its object files as UTF-8 with a byte order mark
  for (const f of files) tree[f.path] = strToU8('﻿' + f.xml)
  return zipSync(tree, { level: 6 })
}

export function asPlainText(files: ProjectFile[]): string {
  return files.map(f => `// ───────── ${f.name} ─────────\n${f.text.replace(/\s+$/, '')}\n`).join('\n')
}

export function download(name: string, data: Uint8Array | string, mime: string) {
  const blob = new Blob([data as BlobPart], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

// ───────── import ─────────
export { importFiles, type Incoming, type ImportResult } from '../engine/loader'
import type { Incoming } from '../engine/loader'

/** Read everything a drop carries, walking into folders. */
export async function readDrop(dt: DataTransfer): Promise<Incoming[]> {
  const out: Incoming[] = []
  const entries: any[] = []
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (item as any).webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }
  const wanted = (n: string) => /\.(TcPOU|TcGVL|TcDUT|TcIO|st|txt|exp|plcproj|sysml)$/i.test(n)
  if (entries.length) {
    const walk = async (entry: any, path: string): Promise<void> => {
      if (out.length > 3000) return
      if (entry.isFile) {
        if (!wanted(entry.name)) return
        const file: File = await new Promise((res, rej) => entry.file(res, rej))
        out.push({ path: path + entry.name, text: await file.text() })
      } else if (entry.isDirectory) {
        if (/^(\.git|node_modules|_Boot|_CompileInfo|_Libraries)$/i.test(entry.name)) return
        const reader = entry.createReader()
        for (;;) {
          const batch: any[] = await new Promise((res, rej) => reader.readEntries(res, rej))
          if (!batch.length) break
          for (const e of batch) await walk(e, path + entry.name + '/')
        }
      }
    }
    for (const e of entries) await walk(e, '')
    return out
  }
  for (const f of Array.from(dt.files ?? [])) if (wanted(f.name)) out.push({ path: f.name, text: await f.text() })
  return out
}
