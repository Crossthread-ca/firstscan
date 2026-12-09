// An ADS client, and a gateway device built on it: a Beckhoff controller whose
// variables become tags. The controller is browsed once (symbol and data-type
// tables), then all values are read in bulk a few times a second.

import { connect as tcpConnect, type Socket } from 'node:net'
import type { Device, DeviceInfo, TagInfo, TagKind } from '../core'
import { ADS_STATE, ADS_TCP_PORT, ADST, CMD, FrameReader, IG, PORT, TCP_CMD, Writer, adsError, cstring, decodeAms, encodeAms, netIdBytes } from './protocol'

export interface AdsClientOptions {
  host: string
  port?: number
  /** AMS Net ID of the controller, for example 192.168.1.20.1.1 */
  targetNetId: string
  /** ADS port of the PLC runtime: 851 for the first one. */
  targetPort?: number
  /** Our own AMS Net ID. The controller needs a route for it. Default: this computer's address plus .1.1 */
  localNetId?: string
  timeoutMs?: number
}
export interface RemoteSymbol { name: string; group: number; offset: number; size: number; adsType: number; type: string; comment: string }
export interface RemoteType { name: string; type: string; size: number; offset: number; adsType: number; dims: { lo: number; len: number }[]; subItems: RemoteType[]; comment: string }

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export class AdsClient {
  private socket: Socket | null = null
  private reader = new FrameReader()
  private waiting = new Map<number, { ok: (d: Uint8Array) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private invoke = 1
  private local = '0.0.0.0.1.1'
  private localPort = 30000 + Math.floor(Math.random() * 2000)
  onClose: ((reason: string) => void) | null = null
  connected = false

  constructor(private o: AdsClientOptions) { netIdBytes(o.targetNetId) }

  connect(): Promise<void> {
    return new Promise((ok, fail) => {
      const s = tcpConnect({ host: this.o.host, port: this.o.port ?? ADS_TCP_PORT })
      this.socket = s
      s.setNoDelay(true)
      const timer = setTimeout(() => { s.destroy(); fail(new Error(`No answer from ${this.o.host}:${this.o.port ?? ADS_TCP_PORT} within ${(this.o.timeoutMs ?? 4000) / 1000} s`)) }, this.o.timeoutMs ?? 4000)
      s.once('connect', () => {
        clearTimeout(timer)
        const a = s.localAddress ?? '127.0.0.1'
        const v4 = a.replace(/^::ffff:/, '')
        this.local = this.o.localNetId ?? (/^\d+\.\d+\.\d+\.\d+$/.test(v4) ? `${v4}.1.1` : '127.0.0.1.1.1')
        this.connected = true
        ok()
      })
      s.once('error', e => { clearTimeout(timer); if (!this.connected) fail(new Error(`Cannot reach ${this.o.host}:${this.o.port ?? ADS_TCP_PORT} (${(e as NodeJS.ErrnoException).code ?? e.message})`)) })
      s.on('data', (chunk: Buffer) => {
        try {
          for (const f of this.reader.push(chunk)) {
            if (f.tcpCmd !== TCP_CMD.Ads) continue
            const p = decodeAms(f.payload)
            if (!p || !(p.flags & 1)) continue // only answers; notifications are not used
            const w = this.waiting.get(p.invokeId)
            if (!w) continue
            this.waiting.delete(p.invokeId)
            clearTimeout(w.timer)
            if (p.error) w.fail(new Error(`The controller refused the request: ${adsError(p.error)}`))
            else w.ok(p.data)
          }
        } catch (e) { s.destroy(e as Error) }
      })
      s.on('close', () => {
        const was = this.connected
        this.connected = false
        for (const w of this.waiting.values()) { clearTimeout(w.timer); w.fail(new Error('The connection to the controller was closed')) }
        this.waiting.clear()
        if (was) this.onClose?.('The connection to the controller was closed')
      })
    })
  }
  close() { this.connected = false; this.socket?.destroy() }

  /** Sends one ADS command and gives back the answer after its result code. */
  request(cmd: number, data: Uint8Array, port = this.o.targetPort ?? PORT.Plc1): Promise<Uint8Array> {
    return new Promise((ok, fail) => {
      if (!this.socket || !this.connected) { fail(new Error('Not connected to the controller')); return }
      const id = this.invoke = (this.invoke % 0x7fffffff) + 1
      const timer = setTimeout(() => { this.waiting.delete(id); fail(new Error('The controller did not answer in time. If the address is right, it probably has no route for this computer')) }, this.o.timeoutMs ?? 4000)
      this.waiting.set(id, {
        timer, fail,
        ok: d => {
          if (d.length < 4) { fail(new Error('The controller sent an answer that is too short')); return }
          const result = dv(d).getUint32(0, true)
          if (result) fail(new Error(adsError(result))); else ok(d.subarray(4))
        },
      })
      this.socket.write(encodeAms({ target: this.o.targetNetId, targetPort: port, source: this.local, sourcePort: this.localPort, cmd, flags: 4, error: 0, invokeId: id, data }))
    })
  }

  async deviceInfo() { const d = await this.request(CMD.ReadDeviceInfo, new Uint8Array(0)); return { version: `${d[0]}.${d[1]}.${dv(d).getUint16(2, true)}`, name: cstring(d, 4, 16) } }
  async state() { const d = await this.request(CMD.ReadState, new Uint8Array(0)); return dv(d).getUint16(0, true) }
  async read(group: number, offset: number, length: number) {
    const d = await this.request(CMD.Read, new Writer().u32(group).u32(offset).u32(length).done())
    return d.subarray(4, 4 + dv(d).getUint32(0, true))
  }
  async write(group: number, offset: number, data: Uint8Array) { await this.request(CMD.Write, new Writer().u32(group).u32(offset).u32(data.length).bytes(data).done()) }
  async readWrite(group: number, offset: number, readLength: number, data: Uint8Array) {
    const d = await this.request(CMD.ReadWrite, new Writer().u32(group).u32(offset).u32(readLength).u32(data.length).bytes(data).done())
    return d.subarray(4, 4 + dv(d).getUint32(0, true))
  }

  async uploadInfo() {
    try {
      const d = await this.read(IG.SymUploadInfo2, 0, 24)
      const v = dv(d)
      return { symbols: v.getUint32(0, true), symbolBytes: v.getUint32(4, true), types: v.getUint32(8, true), typeBytes: v.getUint32(12, true) }
    } catch {
      const d = await this.read(IG.SymUploadInfo, 0, 8) // older runtimes
      return { symbols: dv(d).getUint32(0, true), symbolBytes: dv(d).getUint32(4, true), types: 0, typeBytes: 0 }
    }
  }

  async symbols(): Promise<RemoteSymbol[]> {
    const info = await this.uploadInfo()
    const d = await this.read(IG.SymUpload, 0, info.symbolBytes)
    const out: RemoteSymbol[] = []
    for (let at = 0; at + 4 <= d.length;) {
      const len = dv(d).getUint32(at, true)
      if (len < 30 || at + len > d.length) break
      const v = dv(d.subarray(at, at + len))
      const nameLen = v.getUint16(24, true), typeLen = v.getUint16(26, true), commentLen = v.getUint16(28, true)
      const name = cstring(d, at + 30, nameLen), type = cstring(d, at + 30 + nameLen + 1, typeLen), comment = cstring(d, at + 30 + nameLen + 1 + typeLen + 1, commentLen)
      out.push({ group: v.getUint32(4, true), offset: v.getUint32(8, true), size: v.getUint32(12, true), adsType: v.getUint32(16, true), name, type, comment })
      at += len
    }
    return out
  }

  private parseType(d: Uint8Array): RemoteType {
    // d starts after the entry length
    const v = dv(d)
    const nameLen = v.getUint16(28, true), typeLen = v.getUint16(30, true), commentLen = v.getUint16(32, true), nDims = v.getUint16(34, true), nSub = v.getUint16(36, true)
    let at = 38
    const name = cstring(d, at, nameLen); at += nameLen + 1
    const type = cstring(d, at, typeLen); at += typeLen + 1
    const comment = cstring(d, at, commentLen); at += commentLen + 1
    const dims: { lo: number; len: number }[] = []
    for (let i = 0; i < nDims; i++) { dims.push({ lo: v.getInt32(at, true), len: v.getUint32(at + 4, true) }); at += 8 }
    const subItems: RemoteType[] = []
    for (let i = 0; i < nSub && at + 4 <= d.length; i++) {
      const len = v.getUint32(at, true)
      if (len < 42 || at + len > d.length) break
      subItems.push(this.parseType(d.subarray(at + 4, at + len)))
      at += len
    }
    return { name, type, comment, size: v.getUint32(12, true), offset: v.getUint32(16, true), adsType: v.getUint32(20, true), dims, subItems }
  }

  async dataTypes(): Promise<RemoteType[]> {
    const info = await this.uploadInfo()
    if (!info.typeBytes) return []
    const d = await this.read(IG.DtUpload, 0, info.typeBytes)
    const out: RemoteType[] = []
    for (let at = 0; at + 4 <= d.length;) {
      const len = dv(d).getUint32(at, true)
      if (len < 42 || at + len > d.length) break
      out.push(this.parseType(d.subarray(at + 4, at + len)))
      at += len
    }
    return out
  }

  /** Reads many addresses in one request. Gives null where the controller reported an error. */
  async sumRead(items: { group: number; offset: number; size: number }[]): Promise<(Uint8Array | null)[]> {
    if (!items.length) return []
    const w = new Writer()
    let total = 0
    for (const i of items) { w.u32(i.group).u32(i.offset).u32(i.size); total += i.size }
    const d = await this.readWrite(IG.SumRead, items.length, total + items.length * 4, w.done())
    const out: (Uint8Array | null)[] = []
    let at = items.length * 4
    items.forEach((it, i) => { out.push(dv(d).getUint32(i * 4, true) === 0 ? d.subarray(at, at + it.size) : null); at += it.size })
    return out
  }
}

// ───────── a controller as a gateway device ─────────
interface Leaf { name: string; group: number; offset: number; size: number; adsType: number; kind: TagKind; type: string; comment: string }
export interface AdsDeviceOptions extends AdsClientOptions { id: string; name?: string; pollMs?: number }

const TIME_TYPES: Record<string, string> = { TIME: 'TIME', LTIME: 'LTIME', DATE: 'DATE', DATE_AND_TIME: 'DT', DT: 'DT', TIME_OF_DAY: 'TOD', TOD: 'TOD' }

export class AdsDevice implements Device {
  readonly id: string
  tagsVersion = 0
  private client: AdsClient | null = null
  private leaves: Leaf[] = []
  private byName = new Map<string, Leaf>()
  private values = new Map<string, boolean | number | string>()
  private status: DeviceInfo['status'] = 'stopped'
  private detail = 'Not connected yet'
  private wanted = true
  private busy = false
  private nextTry = 0
  private nextPoll = 0
  private about = ''

  constructor(private o: AdsDeviceOptions) { this.id = o.id; netIdBytes(o.targetNetId) }

  info(): DeviceInfo {
    return { id: this.id, name: this.o.name ?? `Controller ${this.o.targetNetId}`, kind: `Beckhoff controller over ADS · ${this.o.host}:${this.o.port ?? ADS_TCP_PORT}`, status: this.status, detail: this.detail, tags: this.leaves.length }
  }
  tags(): Omit<TagInfo, 'path' | 'device'>[] {
    return this.leaves.map(l => ({ name: l.name, type: l.type, kind: l.kind, writable: true, comment: l.comment || undefined, unit: unitFrom(l.comment) }))
  }
  read(name: string) { return this.values.get(name) ?? null }

  write(name: string, value: unknown) {
    const l = this.byName.get(name)
    if (!l) throw new Error(`${name} cannot be written`)
    if (!this.client?.connected) throw new Error('The controller is not connected')
    const data = encodeValue(l, value)
    this.client.write(l.group, l.offset, data).catch(e => { this.detail = `Writing ${name} failed: ${(e as Error).message}` })
  }

  start() { this.wanted = true; this.nextTry = 0 }
  stop() { this.wanted = false; this.client?.close(); this.client = null; this.status = 'stopped'; this.detail = 'Disconnected on request' }
  reset() { this.client?.close(); this.client = null; this.nextTry = 0 }

  tick(now: number) {
    if (!this.wanted || this.busy) return
    if (!this.client) {
      if (now < this.nextTry) return
      this.busy = true
      this.open().catch(e => { this.fail((e as Error).message); this.nextTry = Date.now() + 5000 }).finally(() => { this.busy = false })
      return
    }
    if (now < this.nextPoll) return
    this.nextPoll = now + (this.o.pollMs ?? 250)
    this.busy = true
    this.poll().catch(e => this.fail((e as Error).message)).finally(() => { this.busy = false })
  }

  private fail(message: string) {
    this.client?.close()
    this.client = null
    this.status = 'fault'
    this.detail = message
    this.nextTry = Date.now() + 5000
  }

  private async open() {
    const c = new AdsClient(this.o)
    await c.connect()
    c.onClose = reason => { if (this.client === c) this.fail(reason) }
    try {
      const info = await c.deviceInfo()
      this.about = `${info.name} ${info.version}`
      const [symbols, types] = [await c.symbols(), await c.dataTypes()]
      this.browse(symbols, types)
    } catch (e) { c.close(); throw e }
    this.client = c
    this.nextPoll = 0
  }

  /** Turns the controller's tables into a flat list of plain values. */
  private browse(symbols: RemoteSymbol[], types: RemoteType[]) {
    const byType = new Map(types.map(t => [t.name.toLowerCase(), t]))
    const leaves: Leaf[] = []
    const add = (name: string, type: string, adsType: number, size: number, group: number, offset: number, comment: string, depth: number) => {
      if (leaves.length >= 5000 || depth > 8) return
      const base = type.replace(/\(.*$/, '').trim().toUpperCase()
      const kind: TagKind | null = adsType === ADST.Bit ? 'bool' : adsType === ADST.String || adsType === ADST.WString ? 'string'
        : adsType === ADST.Real32 || adsType === ADST.Real64 ? 'real' : TIME_TYPES[base] ? 'time'
          : [ADST.Int8, ADST.UInt8, ADST.Int16, ADST.UInt16, ADST.Int32, ADST.UInt32, ADST.Int64, ADST.UInt64].includes(adsType as any) ? 'int' : null
      const t = byType.get(type.toLowerCase())
      if (t && t.dims.length) {
        const count = t.dims.reduce((n, d) => n * d.len, 1)
        const each = count ? t.size / count : 0
        const el = byType.get(t.type.toLowerCase())
        for (let i = 0; i < Math.min(count, 64); i++) {
          const idx: number[] = []
          let rest = i
          for (let d = t.dims.length - 1; d >= 0; d--) { idx.unshift(t.dims[d].lo + (rest % t.dims[d].len)); rest = Math.floor(rest / t.dims[d].len) }
          add(`${name}[${idx.join(',')}]`, t.type, el ? el.adsType : scalarAdsType(t.type, each, t.adsType), each, group, offset + i * each, '', depth + 1)
        }
        return
      }
      if (t && t.subItems.length) { for (const s of t.subItems) add(`${name}.${s.name}`, s.type, s.adsType, s.size, group, offset + s.offset, s.comment, depth + 1); return }
      if (t && t.type && !kind) { add(name, t.type, scalarAdsType(t.type, size, t.adsType), size, group, offset, comment, depth + 1); return }
      if (t && t.type && kind && adsType !== ADST.BigType && !TIME_TYPES[base] && t.type.toUpperCase() !== base) { leaves.push({ name, group, offset, size, adsType, kind, type: t.type, comment }); return } // an enum or alias of a plain type
      if (!kind) return
      leaves.push({ name, group, offset, size, adsType, kind, type: kind === 'time' ? TIME_TYPES[base] : type, comment })
    }
    for (const s of symbols) add(s.name, s.type, s.adsType, s.size, s.group, s.offset, s.comment, 0)
    this.leaves = leaves
    this.byName = new Map(leaves.map(l => [l.name, l]))
    this.values.clear()
    this.tagsVersion++
  }

  private async poll() {
    const c = this.client
    if (!c) return
    const running = (await c.state()) === ADS_STATE.Run
    for (let i = 0; i < this.leaves.length; i += 400) {
      const part = this.leaves.slice(i, i + 400)
      const data = await c.sumRead(part)
      part.forEach((l, k) => { const d = data[k]; if (d) this.values.set(l.name, decodeValue(l, d)); else this.values.delete(l.name) })
    }
    this.status = running ? 'running' : 'stopped'
    this.detail = `${this.about} · ${running ? 'PLC in Run' : 'PLC is not in Run'} · ${this.leaves.length} values read every ${this.o.pollMs ?? 250} ms`
  }
}

function unitFrom(comment?: string): string | undefined {
  const m = /,\s*(%|m3\/h|m3|bar|mbar|kPa|°C|degrees C|rpm|Hz|kW|A|V|s|ms|mm|m|l\/min|kg)\s*$/.exec(comment ?? '')
  return m ? m[1] : undefined
}

/** For an array or alias of a plain type the tables give no ADS type of the element: work it out from the name and size. */
function scalarAdsType(type: string, size: number, fallback: number): number {
  const b = type.replace(/\(.*$/, '').trim().toUpperCase()
  const known: Record<string, number> = {
    BOOL: ADST.Bit, BIT: ADST.Bit, SINT: ADST.Int8, USINT: ADST.UInt8, BYTE: ADST.UInt8, INT: ADST.Int16, UINT: ADST.UInt16, WORD: ADST.UInt16,
    DINT: ADST.Int32, UDINT: ADST.UInt32, DWORD: ADST.UInt32, LINT: ADST.Int64, ULINT: ADST.UInt64, LWORD: ADST.UInt64, REAL: ADST.Real32, LREAL: ADST.Real64,
    TIME: ADST.UInt32, DATE: ADST.UInt32, DT: ADST.UInt32, DATE_AND_TIME: ADST.UInt32, TOD: ADST.UInt32, TIME_OF_DAY: ADST.UInt32, LTIME: ADST.UInt64,
    STRING: ADST.String, WSTRING: ADST.WString,
  }
  void size
  return known[b] ?? fallback
}

function decodeValue(l: Leaf, b: Uint8Array): boolean | number | string {
  const v = dv(b)
  switch (l.adsType) {
    case ADST.Bit: return b[0] !== 0
    case ADST.Int8: return v.getInt8(0)
    case ADST.UInt8: return v.getUint8(0)
    case ADST.Int16: return v.getInt16(0, true)
    case ADST.UInt16: return v.getUint16(0, true)
    case ADST.Int32: return v.getInt32(0, true)
    case ADST.UInt32: return v.getUint32(0, true)
    case ADST.Int64: return Number(v.getBigInt64(0, true))
    case ADST.UInt64: return Number(v.getBigUint64(0, true))
    case ADST.Real32: return v.getFloat32(0, true)
    case ADST.Real64: return v.getFloat64(0, true)
    case ADST.WString: { let s = ''; for (let i = 0; i + 1 < b.length; i += 2) { const c = v.getUint16(i, true); if (!c) break; s += String.fromCharCode(c) } return s }
    default: return cstring(b)
  }
}

function encodeValue(l: Leaf, value: unknown): Uint8Array {
  const b = new Uint8Array(l.size)
  const v = dv(b)
  const n = Number(value)
  switch (l.adsType) {
    case ADST.Bit: b[0] = value ? 1 : 0; break
    case ADST.Int8: case ADST.UInt8: v.setUint8(0, n & 0xff); break
    case ADST.Int16: case ADST.UInt16: v.setUint16(0, n & 0xffff, true); break
    case ADST.Int32: case ADST.UInt32: v.setUint32(0, n >>> 0, true); break
    case ADST.Int64: v.setBigInt64(0, BigInt(Math.trunc(n)), true); break
    case ADST.UInt64: v.setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(n))), true); break
    case ADST.Real32: v.setFloat32(0, n, true); break
    case ADST.Real64: v.setFloat64(0, n, true); break
    case ADST.WString: { const s = String(value); for (let i = 0; i < s.length && i * 2 + 3 < b.length; i++) v.setUint16(i * 2, s.charCodeAt(i), true); break }
    default: { const s = String(value); for (let i = 0; i < s.length && i < b.length - 1; i++) b[i] = s.charCodeAt(i) & 0xff }
  }
  return b
}
