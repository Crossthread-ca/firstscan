// SysFile: the CODESYS system library for files, which TwinCAT has too (TcUnit writes its test
// report through it). The interface is the one in the public CODESYS library documentation.
//
// The files are not on this computer's disk: each PLC has a small file system in memory, which
// the program reads and writes and which the code around the PLC can look into (plc.disk).

import { readAt, writeAt } from '../bytes'
import type { Compiler } from '../compiler'
import { Ref, T, type Frame } from '../types'
import { fn, type NativeDef } from './natives'

// CmpErrors: the runtime system's error numbers that the file functions give
const ERR = { OK: 0, FAILED: 1, PARAMETER: 2, NO_OBJECT: 0x10, INVALID_HANDLE: 0x14, NO_ACCESS_RIGHTS: 0x19 }
const AM = { READ: 0, WRITE: 1, APPEND: 2, READ_PLUS: 3, WRITE_PLUS: 4, APPEND_PLUS: 5 }
const MAX_FILE = 64 * 1024 * 1024

interface Open { path: string; pos: number; read: boolean; write: boolean; append: boolean; eof: boolean }

/** The files of one PLC, in memory. Paths are written with forward slashes. */
export class Files {
  private files = new Map<string, number[]>()
  private open = new Map<number, Open>()
  private nextHandle = 1

  /** 'C:\Logs\a.csv', './a.csv' and 'a.csv' in one form: forward slashes, no './' in front. */
  static path(name: string): string {
    return String(name).trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '')
  }

  /** The names of all files, sorted. */
  list(): string[] { return [...this.files.keys()].sort() }
  has(name: string): boolean { return this.files.has(Files.path(name)) }
  /** A file's bytes; undefined when there is no such file. */
  read(name: string): Uint8Array | undefined { const f = this.files.get(Files.path(name)); return f ? Uint8Array.from(f) : undefined }
  /** A file as text (UTF-8); undefined when there is no such file. */
  text(name: string): string | undefined { const f = this.read(name); return f ? new TextDecoder().decode(f) : undefined }
  /** Puts a file there, for the program to read. */
  write(name: string, content: string | Uint8Array | number[]): void {
    this.files.set(Files.path(name), typeof content === 'string' ? [...new TextEncoder().encode(content)] : Array.from(content, b => b & 0xff))
  }
  delete(name: string): boolean {
    const p = Files.path(name)
    for (const [h, o] of this.open) if (o.path === p) this.open.delete(h)
    return this.files.delete(p)
  }
  /** How many files the program has open. */
  get openCount(): number { return this.open.size }
  /** A restart of the PLC closes what was open; the files stay, as they would on a disk. */
  closeAll(): void { this.open.clear() }

  // ── what the file functions do; an error is its number, negative ──

  openFile(name: string, mode: number): number {
    const path = Files.path(name)
    if (!path || path.endsWith('/')) return -ERR.PARAMETER
    const there = this.files.has(path)
    if (mode === AM.READ || mode === AM.APPEND || mode === AM.READ_PLUS) { if (!there) return -ERR.NO_OBJECT }
    else if (mode === AM.WRITE || mode === AM.WRITE_PLUS) this.files.set(path, [])
    else if (mode === AM.APPEND_PLUS) { if (!there) this.files.set(path, []) }
    else return -ERR.PARAMETER
    const append = mode === AM.APPEND || mode === AM.APPEND_PLUS
    const h = this.nextHandle++
    this.open.set(h, {
      path, pos: append ? this.files.get(path)!.length : 0, eof: false, append,
      read: mode === AM.READ || mode === AM.READ_PLUS || mode === AM.WRITE_PLUS || mode === AM.APPEND_PLUS,
      write: mode !== AM.READ,
    })
    return h
  }
  private handle(h: number): { o: Open; data: number[] } | null {
    const o = this.open.get(h)
    const data = o && this.files.get(o.path)
    return o && data ? { o, data } : null
  }
  close(h: number): number { return this.open.delete(h) ? ERR.OK : -ERR.INVALID_HANDLE }
  writeBytes(h: number, bytes: number[]): number {
    const f = this.handle(h)
    if (!f) return -ERR.INVALID_HANDLE
    if (!f.o.write) return -ERR.NO_ACCESS_RIGHTS
    if (f.o.append) f.o.pos = f.data.length
    if (f.o.pos + bytes.length > MAX_FILE) return -ERR.FAILED
    while (f.data.length < f.o.pos) f.data.push(0)
    for (let i = 0; i < bytes.length; i++) f.data[f.o.pos + i] = bytes[i] & 0xff
    f.o.pos += bytes.length
    f.o.eof = false
    return bytes.length
  }
  readBytes(h: number, n: number): number[] | number {
    const f = this.handle(h)
    if (!f) return -ERR.INVALID_HANDLE
    if (!f.o.read) return -ERR.NO_ACCESS_RIGHTS
    const out = f.data.slice(f.o.pos, f.o.pos + Math.max(0, n))
    f.o.pos += out.length
    // the end counts as reached once a read asked for more than was left
    f.o.eof = out.length < n
    return out
  }
  size(name: string): number { const f = this.files.get(Files.path(name)); return f ? f.length : -ERR.NO_OBJECT }
  sizeOf(h: number): number { const f = this.handle(h); return f ? f.data.length : -ERR.INVALID_HANDLE }
  pos(h: number): number { const f = this.handle(h); return f ? f.o.pos : -ERR.INVALID_HANDLE }
  seek(h: number, to: number): number {
    const f = this.handle(h)
    if (!f) return -ERR.INVALID_HANDLE
    if (!(to >= 0) || to > MAX_FILE) return -ERR.PARAMETER
    f.o.pos = Math.floor(to); f.o.eof = false
    return ERR.OK
  }
  /** 0 at the end, ERR_FAILED before it. */
  eof(h: number): number { const f = this.handle(h); return !f ? -ERR.PARAMETER : f.o.eof ? ERR.OK : -ERR.FAILED }
  rename(from: string, to: string): number {
    const a = Files.path(from), b = Files.path(to)
    const data = this.files.get(a)
    if (!data) return -ERR.NO_OBJECT
    if (!b || this.files.has(b)) return -ERR.FAILED
    this.files.delete(a); this.files.set(b, data)
    for (const o of this.open.values()) if (o.path === a) o.path = b
    return ERR.OK
  }
  copy(to: string, from: string): number {
    const data = this.files.get(Files.path(from))
    if (!data) return -ERR.NO_OBJECT
    if (!Files.path(to)) return -ERR.PARAMETER
    this.files.set(Files.path(to), data.slice())
    return data.length
  }
  truncate(h: number, size: number): number {
    const f = this.handle(h)
    if (!f) return -ERR.INVALID_HANDLE
    if (!(size >= 0) || size > MAX_FILE) return -ERR.PARAMETER
    if (!f.o.write) return -ERR.NO_ACCESS_RIGHTS
    f.data.length = Math.min(f.data.length, size)
    while (f.data.length < size) f.data.push(0)
    return ERR.OK
  }
}

const all = new WeakMap<object, Files>()
export function filesOf(c: object): Files {
  let f = all.get(c)
  if (!f) { f = new Files(); all.set(c, f) }
  return f
}
/** Two PLCs given the same Files see the same files. */
export function useFiles(c: object, files: Files) { all.set(c, files) }
/** After an online change the new program has the same files, and what was open stays open. */
export function moveFiles(from: object, to: object) { const f = all.get(from); if (f) all.set(to, f) }

/** A result is a count, a handle or 0; an error is its number, negative. */
function op(_fr: Frame, c: Compiler, what: string, a: any, b: any, x: any): number {
  const files = filesOf(c)
  switch (what) {
    case 'open': return files.openFile(String(a ?? ''), Number(b))
    case 'close': return files.close(Number(a))
    // a = handle, b = pointer, x = number of bytes
    case 'write': {
      const n = Number(x)
      if (!(n >= 0)) return -ERR.PARAMETER
      if (n === 0) return files.sizeOf(Number(a)) < 0 ? -ERR.INVALID_HANDLE : 0
      if (!(b instanceof Ref)) return -ERR.PARAMETER
      return files.writeBytes(Number(a), readAt(b, n, m => c.fault(m)))
    }
    case 'read': {
      const n = Number(x)
      if (!(n >= 0)) return -ERR.PARAMETER
      const got = files.readBytes(Number(a), n)
      if (typeof got === 'number') return got
      if (got.length) { if (!(b instanceof Ref)) return -ERR.PARAMETER; writeAt(b, got, m => c.fault(m)) }
      return got.length
    }
    case 'delete': return files.delete(String(a ?? '')) ? ERR.OK : -ERR.NO_OBJECT
    case 'size': return files.size(String(a ?? ''))
    case 'sizeOf': return files.sizeOf(Number(a))
    case 'pos': return files.pos(Number(a))
    case 'seek': return files.seek(Number(a), Number(b))
    case 'eof': return files.eof(Number(a))
    case 'rename': return files.rename(String(a ?? ''), String(b ?? ''))
    case 'copy': return files.copy(String(a ?? ''), String(b ?? ''))
    case 'truncate': return files.truncate(Number(a), Number(b))
  }
  return -ERR.PARAMETER
}

export const SYSFILE_NATIVES: Record<string, NativeDef> = {
  __fs_file: fn('__FS_FILE', ['what', 'a', 'b', 'c'], 'sxxx', T.LINT, (fr, c, what, a, b, x) => op(fr, c, what, a, b, x), 1),
}

/** The general error numbers of the runtime system (CmpErrors), as documented. */
const ERRORS = `    ERR_OK : UDINT := 16#0;
    ERR_FAILED : UDINT := 16#1;
    ERR_PARAMETER : UDINT := 16#2;
    ERR_NOTINITIALIZED : UDINT := 16#3;
    ERR_VERSION : UDINT := 16#4;
    ERR_TIMEOUT : UDINT := 16#5;
    ERR_NOBUFFER : UDINT := 16#6;
    ERR_PENDING : UDINT := 16#A;
    ERR_NUMPENDING : UDINT := 16#B;
    ERR_NOTIMPLEMENTED : UDINT := 16#C;
    ERR_INVALIDID : UDINT := 16#D;
    ERR_OVERFLOW : UDINT := 16#E;
    ERR_BUFFERSIZE : UDINT := 16#F;
    ERR_NO_OBJECT : UDINT := 16#10;
    ERR_NOMEMORY : UDINT := 16#11;
    ERR_DUPLICATE : UDINT := 16#12;
    ERR_MEMORY_OVERWRITE : UDINT := 16#13;
    ERR_INVALID_HANDLE : UDINT := 16#14;
    ERR_END_OF_OBJECT : UDINT := 16#15;
    ERR_NO_CHANGE : UDINT := 16#16;
    ERR_INVALID_INTERFACE : UDINT := 16#17;
    ERR_NOT_SUPPORTED : UDINT := 16#18;
    ERR_NO_ACCESS_RIGHTS : UDINT := 16#19;
    ERR_OUT_OF_LIMITS : UDINT := 16#1A;`

// a function that works on an open file and gives an error number
const byHandle = (name: string, what: string, extra = '', arg = '') => `
FUNCTION ${name} : RTS_IEC_RESULT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;${extra}
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('${what}', hFile${arg});
IF r < 0 THEN ${name} := LINT_TO_UDINT(-r); END_IF
END_FUNCTION
`

export const SYSFILE_LIB = `
// SysTypes. In CODESYS a handle and a size are declared as POINTER TO BYTE and used as numbers;
// here they are numbers, so that RTS_INVALID_HANDLE can be the -1 it is.
TYPE RTS_IEC_HANDLE : LINT; END_TYPE
TYPE RTS_IEC_RESULT : UDINT; END_TYPE
TYPE RTS_IEC_SIZE : ULINT; END_TYPE

VAR_GLOBAL CONSTANT
    RTS_INVALID_HANDLE : RTS_IEC_HANDLE := -1;
END_VAR

// CmpErrors
VAR_GLOBAL CONSTANT
${ERRORS}
END_VAR

// How a file is opened. The modes with PLUS read and write.
//   AM_READ         an existing file, to read
//   AM_WRITE        a new file, to write: what was in it is gone
//   AM_APPEND       an existing file, to write at its end
//   AM_READ_PLUS    an existing file, to read and write
//   AM_WRITE_PLUS   a new file, to read and write
//   AM_APPEND_PLUS  to read, and to write at its end; the file is made when it is not there
TYPE ACCESS_MODE : (AM_READ, AM_WRITE, AM_APPEND, AM_READ_PLUS, AM_WRITE_PLUS, AM_APPEND_PLUS);
END_TYPE

// Opens a file. Gives its handle, or RTS_INVALID_HANDLE; pResult may point at where the error number goes.
FUNCTION SysFileOpen : RTS_IEC_HANDLE
VAR_INPUT
    szFile : STRING(255);
    am : ACCESS_MODE;
    pResult : POINTER TO RTS_IEC_RESULT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('open', szFile, am);
IF r < 0 THEN
    SysFileOpen := RTS_INVALID_HANDLE;
    IF pResult <> 0 THEN pResult^ := LINT_TO_UDINT(-r); END_IF
ELSE
    SysFileOpen := r;
    IF pResult <> 0 THEN pResult^ := ERR_OK; END_IF
END_IF
END_FUNCTION
${byHandle('SysFileClose', 'close')}
// Writes bytes where the file stands. Gives how many were written; 0 when it failed.
FUNCTION SysFileWrite : ULINT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;
    pbyBuffer : POINTER TO BYTE;
    ulSize : ULINT;
    pResult : POINTER TO RTS_IEC_RESULT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('write', hFile, pbyBuffer, ulSize);
IF r < 0 THEN
    IF pResult <> 0 THEN pResult^ := LINT_TO_UDINT(-r); END_IF
ELSE
    SysFileWrite := LINT_TO_ULINT(r);
    IF pResult <> 0 THEN pResult^ := ERR_OK; END_IF
END_IF
END_FUNCTION

// Reads bytes from where the file stands. Gives how many were read: fewer than asked for at the end of the file.
FUNCTION SysFileRead : ULINT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;
    pbyBuffer : POINTER TO BYTE;
    ulSize : ULINT;
    pResult : POINTER TO RTS_IEC_RESULT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('read', hFile, pbyBuffer, ulSize);
IF r < 0 THEN
    IF pResult <> 0 THEN pResult^ := LINT_TO_UDINT(-r); END_IF
ELSE
    SysFileRead := LINT_TO_ULINT(r);
    IF pResult <> 0 THEN pResult^ := ERR_OK; END_IF
END_IF
END_FUNCTION

FUNCTION SysFileDelete : RTS_IEC_RESULT
VAR_INPUT
    szFileName : STRING(255);
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('delete', szFileName);
IF r < 0 THEN SysFileDelete := LINT_TO_UDINT(-r); END_IF
END_FUNCTION

FUNCTION SysFileRename : RTS_IEC_RESULT
VAR_INPUT
    szOldFileName : STRING(255);
    szNewFileName : STRING(255);
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('rename', szOldFileName, szNewFileName);
IF r < 0 THEN SysFileRename := LINT_TO_UDINT(-r); END_IF
END_FUNCTION

FUNCTION SysFileCopy : RTS_IEC_RESULT
VAR_INPUT
    szDestFileName : STRING(255);
    szSourceFileName : STRING(255);
    pulCopied : POINTER TO ULINT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('copy', szDestFileName, szSourceFileName);
IF r < 0 THEN
    SysFileCopy := LINT_TO_UDINT(-r);
ELSIF pulCopied <> 0 THEN
    pulCopied^ := LINT_TO_ULINT(r);
END_IF
END_FUNCTION

FUNCTION SysFileGetSize : ULINT
VAR_INPUT
    szFileName : STRING(255);
    pResult : POINTER TO RTS_IEC_RESULT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('size', szFileName);
IF r < 0 THEN
    IF pResult <> 0 THEN pResult^ := LINT_TO_UDINT(-r); END_IF
ELSE
    SysFileGetSize := LINT_TO_ULINT(r);
    IF pResult <> 0 THEN pResult^ := ERR_OK; END_IF
END_IF
END_FUNCTION

FUNCTION SysFileGetSizeByHandle : ULINT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;
    pResult : POINTER TO RTS_IEC_RESULT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('sizeOf', hFile);
IF r < 0 THEN
    IF pResult <> 0 THEN pResult^ := LINT_TO_UDINT(-r); END_IF
ELSE
    SysFileGetSizeByHandle := LINT_TO_ULINT(r);
    IF pResult <> 0 THEN pResult^ := ERR_OK; END_IF
END_IF
END_FUNCTION

// Where the file stands, counted from its start.
FUNCTION SysFileGetPos : RTS_IEC_RESULT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;
    pulPos : POINTER TO ULINT;
END_VAR
VAR
    r : LINT;
END_VAR
r := __FS_FILE('pos', hFile);
IF r < 0 THEN
    SysFileGetPos := LINT_TO_UDINT(-r);
ELSIF pulPos <> 0 THEN
    pulPos^ := LINT_TO_ULINT(r);
END_IF
END_FUNCTION
${byHandle('SysFileSetPos', 'seek', '\n    ulOffset : ULINT;', ', ulOffset')}
// ERR_OK once a read went past the end of the file; ERR_FAILED before that.
${byHandle('SysFileEOF', 'eof').trim()}

// Nothing is held back here, so there is nothing to flush.
FUNCTION SysFileFlush : RTS_IEC_RESULT
VAR_INPUT
    hFile : RTS_IEC_HANDLE;
END_VAR
IF __FS_FILE('sizeOf', hFile) < 0 THEN SysFileFlush := ERR_INVALID_HANDLE; END_IF
END_FUNCTION
${byHandle('SysFileTruncate', 'truncate', '\n    ulSizeNew : ULINT;', ', ulSizeNew')}
`
