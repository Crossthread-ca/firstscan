// Turning a set of files (TwinCAT objects or plain .st text) into a project.
// Used by the page when files are opened and by the command line.

import { importTcFile, plcprojFiles, type UnitPart } from './tcxml'

export interface ProjectFile {
  name: string; text: string; readOnly?: boolean
  /** Original file, for messages. */
  path?: string
  parts?: UnitPart[]
  /** Set for a file of a library project the project refers to: that library's namespace. */
  library?: string
}

export interface Incoming { path: string; text: string }
export interface ImportResult { files: ProjectFile[]; notes: string[]; skipped: number }

/** Turn dropped or picked files into project files. A .plcproj among them decides what is built. */
export function importFiles(incoming: Incoming[]): ImportResult {
  const notes: string[] = []
  let skipped = 0
  let list = incoming.filter(f => /\.(TcPOU|TcGVL|TcDUT|TcIO|st|txt|exp)$/i.test(f.path))
  skipped += incoming.length - list.length - incoming.filter(f => /\.plcproj$/i.test(f.path)).length
  const proj = incoming.find(f => /\.plcproj$/i.test(f.path))
  if (proj) {
    const built = plcprojFiles(proj.text).map(p => p.toLowerCase())
    const dir = proj.path.replace(/[^/]*$/, '').toLowerCase()
    const inBuild = (p: string) => { const rel = p.toLowerCase().startsWith(dir) ? p.toLowerCase().slice(dir.length) : p.toLowerCase(); return built.includes(rel) }
    const kept = list.filter(f => !/\.Tc\w+$/i.test(f.path) || inBuild(f.path))
    if (kept.length && kept.length < list.length) notes.push(`${list.length - kept.length} file(s) are excluded from the build in ${proj.path.split('/').pop()} and were left out.`)
    if (kept.length) list = kept
  }
  const files: ProjectFile[] = []
  const names = new Set<string>()
  for (const f of list) {
    const base = f.path.split('/').pop()!
    let name: string, text: string
    let parts: UnitPart[] | undefined
    if (/\.Tc\w+$/i.test(base)) {
      const u = importTcFile(f.text, base)
      if ('error' in u) { notes.push(u.error); skipped++; continue }
      name = u.name; text = u.text; parts = u.parts
      notes.push(...u.warnings)
    } else {
      name = base.replace(/\.[^.]*$/, '')
      text = f.text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
    }
    name = name.replace(/[^A-Za-z0-9_]/g, '_')
    if (!/^[A-Za-z_]/.test(name)) name = '_' + name
    let unique = name
    for (let n = 2; names.has(unique.toLowerCase()); n++) unique = `${name}_${n}`
    names.add(unique.toLowerCase())
    files.push({ name: unique, text, path: f.path, parts })
  }
  return { files, notes, skipped }
}

