// An ADS server in front of a simulated PLC: to HMIs, scripts and SCADA systems
// it answers like a TwinCAT runtime on port 851. It also accepts the "register
// a port" handshake of an AMS router, so clients written for a local TwinCAT
// installation connect without changes.

import { createServer, type Socket } from 'node:net'
import type { SimDevice } from '../core'
import { PlcImage, adsTypeName, type Node } from './image'
import { ADS_STATE, ADS_TCP_PORT, CMD, ERR, FrameReader, IG, PORT, TCP_CMD, Writer, cstring, decodeAms, encodeAms, netIdBytes, type AmsPacket } from './protocol'

export interface AdsServerOptions {
  device: SimDevice
  port?: number
  /** Address to listen on. ADS has no sign-in, so the default is this computer only. */
  host?: string
  /** AMS Net ID the server answers as, when a client registers through it. */
  netId?: string
  log?: (line: string) => void
}
export interface RunningAdsServer { port: number; clients(): number; close(): Promise<void> }

interface Notification { handle: number; port: number; ig: number; io: number; len: number; cyclic: boolean; everyMs: number; last: Uint8Array | null; lastSent: number; to: { netId: string; port: number }; from: string }
interface Conn { socket: Socket; reader: FrameReader; notes: Map<number, Notification> }
type Result = { err: number; data?: Uint8Array }

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true)
const u16 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(at, true)

export async function startAdsServer(o: AdsServerOptions): Promise<RunningAdsServer> {
  const dev = o.device
  const netId = o.netId ?? '127.0.0.1.1.1'
  netIdBytes(netId)
  let image = new PlcImage(dev.plc)
  let generation = dev.generation
  const handles = new Map<number, Node>()
  let nextHandle = 1, nextNote = 1, nextPort = 32768
  const conns = new Set<Conn>()
  /** Goes up when the symbols change, as TwinCAT does after a download. */
  let symbolVersion = 1

  const img = () => {
    if (dev.generation !== generation) { generation = dev.generation; image = new PlcImage(dev.plc); handles.clear(); symbolVersion = (symbolVersion % 255) + 1 }
    return image
  }
  const state = () => new Writer().u16(dev.isRunning ? ADS_STATE.Run : ADS_STATE.Stop).u16(0).done()
  const nodeByName = (data: Uint8Array) => img().find(cstring(data))

  function read(port: number, ig: number, io: number, len: number): Result {
    if (port !== PORT.Plc1) return { err: ERR.ServiceNotSupported }
    const im = img()
    switch (ig) {
      case IG.PlcData: { const d = im.read(io, len); return d ? { err: 0, data: d } : { err: ERR.InvalidOffset } }
      case IG.SymValueByHandle: { const n = handles.get(io); if (!n) return { err: ERR.SymbolNotFound }; return { err: 0, data: im.read(n.offset, Math.min(len, n.size))! } }
      case IG.SymVersion: return { err: 0, data: new Uint8Array([symbolVersion]) }
      case IG.SymUploadInfo: { const t = im.tables(); return { err: 0, data: new Writer().u32(im.top.length).u32(t.symbols.length).done() } }
      case IG.SymUploadInfo2: { const t = im.tables(); return { err: 0, data: new Writer().u32(im.top.length).u32(t.symbols.length).u32(t.typeCount).u32(t.types.length).u32(0).u32(0).done() } }
      case IG.SymUpload: return { err: 0, data: im.tables().symbols }
      case IG.DtUpload: return { err: 0, data: im.tables().types }
      case IG.DeviceData: return { err: 0, data: state() }
      default: return { err: ERR.InvalidGroup }
    }
  }

  function write(port: number, ig: number, io: number, data: Uint8Array): number {
    if (port !== PORT.Plc1) return ERR.ServiceNotSupported
    const im = img()
    switch (ig) {
      case IG.PlcData:
        if (io + data.length > im.size) return ERR.InvalidOffset
        return im.write(io, data) ? 0 : ERR.InvalidAccess
      case IG.SymValueByHandle: { const n = handles.get(io); if (!n) return ERR.SymbolNotFound; return im.write(n.offset, data.subarray(0, n.size)) ? 0 : ERR.InvalidAccess }
      case IG.SymReleaseHandle: if (data.length >= 4) handles.delete(u32(data, 0)); return 0
      default: return ERR.InvalidGroup
    }
  }

  function readWrite(port: number, ig: number, io: number, rlen: number, w: Uint8Array): Result {
    if (port !== PORT.Plc1) return { err: ERR.ServiceNotSupported }
    const im = img()
    switch (ig) {
      case IG.SymHandleByName: {
        const n = nodeByName(w)
        if (!n) return { err: ERR.SymbolNotFound }
        const h = nextHandle++
        handles.set(h, n)
        // asked with room to spare, TwinCAT adds the size and the type name after the handle
        const type = adsTypeName(n.type)
        if (rlen >= 14 + type.length + 1) return { err: 0, data: new Writer().u32(h).u32(n.size).u32(0).u16(type.length).cstr(type).done() }
        return { err: 0, data: new Writer().u32(h).done() }
      }
      case IG.SymValueByName: { const n = nodeByName(w); if (!n) return { err: ERR.SymbolNotFound }; return { err: 0, data: im.read(n.offset, Math.min(rlen, n.size))! } }
      case IG.SymInfoByName: case IG.SymInfoByNameEx: { const n = nodeByName(w); return n ? { err: 0, data: im.symbolEntry(n) } : { err: ERR.SymbolNotFound } }
      case IG.DtInfoByNameEx: { const e = im.typeEntry(cstring(w)); return e ? { err: 0, data: e } : { err: ERR.SymbolNotFound } }
      case IG.SumRead: {
        if (w.length < io * 12) return { err: ERR.InvalidSize }
        const errs = new Writer(), datas = new Writer()
        for (let i = 0; i < io; i++) {
          const len = u32(w, i * 12 + 8)
          const r = read(port, u32(w, i * 12), u32(w, i * 12 + 4), len)
          errs.u32(r.err)
          const d = new Uint8Array(len)
          if (r.data) d.set(r.data.subarray(0, len))
          datas.bytes(d)
        }
        return { err: 0, data: new Writer().bytes(errs.done()).bytes(datas.done()).done() }
      }
      case IG.SumWrite: {
        if (w.length < io * 12) return { err: ERR.InvalidSize }
        const errs = new Writer()
        let at = io * 12
        for (let i = 0; i < io; i++) {
          const len = u32(w, i * 12 + 8)
          errs.u32(write(port, u32(w, i * 12), u32(w, i * 12 + 4), w.subarray(at, at + len)))
          at += len
        }
        return { err: 0, data: errs.done() }
      }
      case IG.SumReadWrite: {
        if (w.length < io * 16) return { err: ERR.InvalidSize }
        const heads = new Writer(), datas = new Writer()
        let at = io * 16
        for (let i = 0; i < io; i++) {
          const wl = u32(w, i * 16 + 12)
          const r = readWrite(port, u32(w, i * 16), u32(w, i * 16 + 4), u32(w, i * 16 + 8), w.subarray(at, at + wl))
          at += wl
          heads.u32(r.err).u32(r.data?.length ?? 0)
          if (r.data) datas.bytes(r.data)
        }
        return { err: 0, data: new Writer().bytes(heads.done()).bytes(datas.done()).done() }
      }
      default: return { err: ERR.InvalidGroup }
    }
  }

  function handle(conn: Conn, p: AmsPacket): { headerError?: number; data: Uint8Array } {
    if (p.targetPort !== PORT.Plc1 && p.targetPort !== PORT.System) return { headerError: ERR.TargetPortNotFound, data: new Uint8Array(0) }
    const d = p.data
    switch (p.cmd) {
      case CMD.ReadDeviceInfo: {
        const name = new Uint8Array(16)
        const text = p.targetPort === PORT.System ? 'FirstScan' : 'FirstScan PLC'
        for (let i = 0; i < text.length; i++) name[i] = text.charCodeAt(i)
        return { data: new Writer().u32(0).u8(3).u8(1).u16(4024).bytes(name).done() }
      }
      case CMD.ReadState: return { data: new Writer().u32(0).bytes(p.targetPort === PORT.System ? new Writer().u16(ADS_STATE.Run).u16(0).done() : state()).done() }
      case CMD.Read: {
        if (d.length < 12) return { data: new Writer().u32(ERR.InvalidSize).u32(0).done() }
        const r = read(p.targetPort, u32(d, 0), u32(d, 4), u32(d, 8))
        return { data: new Writer().u32(r.err).u32(r.data?.length ?? 0).bytes(r.data ?? new Uint8Array(0)).done() }
      }
      case CMD.Write: {
        if (d.length < 12) return { data: new Writer().u32(ERR.InvalidSize).done() }
        const len = u32(d, 8)
        return { data: new Writer().u32(write(p.targetPort, u32(d, 0), u32(d, 4), d.subarray(12, 12 + len))).done() }
      }
      case CMD.ReadWrite: {
        if (d.length < 16) return { data: new Writer().u32(ERR.InvalidSize).u32(0).done() }
        const wl = u32(d, 12)
        const r = readWrite(p.targetPort, u32(d, 0), u32(d, 4), u32(d, 8), d.subarray(16, 16 + wl))
        return { data: new Writer().u32(r.err).u32(r.data?.length ?? 0).bytes(r.data ?? new Uint8Array(0)).done() }
      }
      case CMD.WriteControl: {
        if (p.targetPort !== PORT.Plc1 || d.length < 2) return { data: new Writer().u32(ERR.ServiceNotSupported).done() }
        const want = u16(d, 0)
        if (want === ADS_STATE.Run) dev.start()
        else if (want === ADS_STATE.Stop) dev.stop()
        else if (want === ADS_STATE.Reset) dev.reset()
        else return { data: new Writer().u32(ERR.ServiceNotSupported).done() }
        return { data: new Writer().u32(0).done() }
      }
      case CMD.AddNotification: {
        if (d.length < 24) return { data: new Writer().u32(ERR.InvalidSize).u32(0).done() }
        const ig = u32(d, 0), io = u32(d, 4), len = u32(d, 8), mode = u32(d, 12), cycle = u32(d, 20)
        const probe = read(p.targetPort, ig, io, len)
        if (probe.err) return { data: new Writer().u32(probe.err).u32(0).done() }
        if (conn.notes.size >= 5000) return { data: new Writer().u32(ERR.InvalidSize).u32(0).done() }
        const h = nextNote++
        conn.notes.set(h, { handle: h, port: p.targetPort, ig, io, len, cyclic: mode === 3, everyMs: Math.max(10, cycle / 10000), last: null, lastSent: 0, to: { netId: p.source, port: p.sourcePort }, from: p.target })
        return { data: new Writer().u32(0).u32(h).done() }
      }
      case CMD.DeleteNotification: {
        const ok = d.length >= 4 && conn.notes.delete(u32(d, 0))
        return { data: new Writer().u32(ok ? 0 : ERR.NotifyHandleInvalid).done() }
      }
      default: return { data: new Writer().u32(ERR.ServiceNotSupported).done() }
    }
  }

  const send = (conn: Conn, bytes: Uint8Array) => { if (!conn.socket.destroyed) conn.socket.write(bytes) }

  // changed values are pushed to those who subscribed
  const noteTimer = setInterval(() => {
    const now = Date.now()
    for (const conn of conns) {
      const due: { n: Notification; data: Uint8Array }[] = []
      for (const n of conn.notes.values()) {
        if (now - n.lastSent < n.everyMs) continue
        const r = read(n.port, n.ig, n.io, n.len)
        if (r.err || !r.data) continue
        const same = n.last !== null && n.last.length === r.data.length && n.last.every((b, i) => b === r.data![i])
        if (!n.cyclic && same) continue
        n.last = r.data
        n.lastSent = now
        due.push({ n, data: r.data })
      }
      // one packet per subscriber address, all samples under one time stamp
      const groups = new Map<string, typeof due>()
      for (const x of due) { const k = `${x.n.to.netId}:${x.n.to.port}:${x.n.port}`; groups.set(k, [...(groups.get(k) ?? []), x]) }
      const stamp = BigInt(now + 11644473600000) * 10000n
      for (const list of groups.values()) {
        const body = new Writer().u32(1).u32(Number(stamp & 0xffffffffn)).u32(Number(stamp >> 32n)).u32(list.length)
        for (const x of list) body.u32(x.n.handle).u32(x.data.length).bytes(x.data)
        const b = body.done()
        const first = list[0].n
        send(conn, encodeAms({ target: first.to.netId, targetPort: first.to.port, source: first.from, sourcePort: first.port, cmd: CMD.Notification, flags: 4, error: 0, invokeId: 0, data: new Writer().u32(b.length).bytes(b).done() }))
      }
    }
  }, 20)

  const server = createServer(socket => {
    const conn: Conn = { socket, reader: new FrameReader(), notes: new Map() }
    conns.add(conn)
    socket.setNoDelay(true)
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const f of conn.reader.push(chunk)) {
          if (f.tcpCmd === TCP_CMD.PortConnect) {
            // the client asks the "router" for an address of its own
            const out = new Uint8Array(14)
            const v = new DataView(out.buffer)
            v.setUint16(0, TCP_CMD.PortConnect, true); v.setUint32(2, 8, true)
            out.set(netIdBytes(netId), 6); v.setUint16(12, nextPort++, true)
            if (nextPort > 65000) nextPort = 32768
            send(conn, out)
          } else if (f.tcpCmd === TCP_CMD.PortClose) socket.end()
          else if (f.tcpCmd === TCP_CMD.Ads) {
            const p = decodeAms(f.payload)
            if (!p || (p.flags & 1)) continue // not a request
            const r = handle(conn, p)
            send(conn, encodeAms({ target: p.source, targetPort: p.sourcePort, source: p.target, sourcePort: p.targetPort, cmd: p.cmd, flags: 5, error: r.headerError ?? 0, invokeId: p.invokeId, data: r.data }))
          }
        }
      } catch (e) {
        o.log?.(`ADS: closing a connection after a bad frame (${(e as Error).message})`)
        socket.destroy()
      }
    })
    const gone = () => { conns.delete(conn) }
    socket.on('close', gone)
    socket.on('error', gone)
  })
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(o.port ?? ADS_TCP_PORT, o.host ?? '127.0.0.1', () => ok()) })
  return {
    port: (server.address() as any).port,
    clients: () => conns.size,
    close: () => new Promise<void>(ok => { clearInterval(noteTimer); for (const c of conns) c.socket.destroy(); server.close(() => ok()) }),
  }
}
