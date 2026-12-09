// ADS, the Beckhoff Automation Device Specification protocol: constants and the
// AMS frames it travels in. Byte order is little-endian throughout.

export const ADS_TCP_PORT = 48898
export const AMS_TCP_HEADER = 6
export const AMS_HEADER = 32

export const CMD = { ReadDeviceInfo: 1, Read: 2, Write: 3, ReadState: 4, WriteControl: 5, AddNotification: 6, DeleteNotification: 7, Notification: 8, ReadWrite: 9 } as const
/** AMS/TCP commands that are not ADS: registering with a router. */
export const TCP_CMD = { Ads: 0x0000, PortClose: 0x0001, PortConnect: 0x1000, RouterNote: 0x1001 } as const
export const IG = {
  SymHandleByName: 0xf003, SymValueByName: 0xf004, SymValueByHandle: 0xf005, SymReleaseHandle: 0xf006, SymInfoByName: 0xf007,
  SymVersion: 0xf008, SymInfoByNameEx: 0xf009, SymUpload: 0xf00b, SymUploadInfo: 0xf00c, DtUpload: 0xf00e, SymUploadInfo2: 0xf00f,
  DtInfoByNameEx: 0xf011, SumRead: 0xf080, SumWrite: 0xf081, SumReadWrite: 0xf082, DeviceData: 0xf100, PlcData: 0x4040,
} as const
export const ERR = {
  None: 0, TargetPortNotFound: 6, ServiceNotSupported: 0x701, InvalidGroup: 0x702, InvalidOffset: 0x703, InvalidAccess: 0x704,
  InvalidSize: 0x705, InvalidData: 0x706, SymbolNotFound: 0x710, NotifyHandleInvalid: 0x714,
} as const
export const ADST = { Void: 0, Int16: 2, Int32: 3, Real32: 4, Real64: 5, Int8: 16, UInt8: 17, UInt16: 18, UInt32: 19, Int64: 20, UInt64: 21, String: 30, WString: 31, Bit: 33, BigType: 65 } as const
export const ADS_STATE = { Invalid: 0, Reset: 2, Run: 5, Stop: 6, Config: 15 } as const
export const PORT = { System: 10000, Plc1: 851 } as const

const ERROR_TEXT: Record<number, string> = {
  6: 'the target port does not exist (is the PLC program downloaded and is the port 851?)',
  7: 'the target machine was not found: the controller has no route for this computer, or the AMS Net ID is wrong',
  0x701: 'the service is not supported', 0x702: 'invalid index group', 0x703: 'invalid index offset', 0x704: 'reading or writing is not permitted',
  0x705: 'the size does not fit', 0x706: 'invalid data', 0x707: 'the device is not ready', 0x710: 'symbol not found', 0x712: 'the device is in the wrong state',
  0x714: 'the notification handle is invalid', 0x745: 'timeout',
}
export const adsError = (code: number) => ERROR_TEXT[code] ?? `ADS error 0x${code.toString(16)}`

export function netIdBytes(id: string): number[] {
  const parts = id.trim().split('.').map(Number)
  if (parts.length !== 6 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) throw new Error(`"${id}" is not an AMS Net ID. It has six numbers, like 192.168.1.20.1.1`)
  return parts
}
export const netIdString = (b: Uint8Array, at = 0) => Array.from(b.subarray(at, at + 6)).join('.')

export interface AmsPacket {
  target: string; targetPort: number
  source: string; sourcePort: number
  cmd: number
  /** 4 = request, 5 = response */
  flags: number
  error: number
  invokeId: number
  data: Uint8Array
}

/** An AMS packet with its AMS/TCP header in front. */
export function encodeAms(p: AmsPacket): Uint8Array {
  const out = new Uint8Array(AMS_TCP_HEADER + AMS_HEADER + p.data.length)
  const v = new DataView(out.buffer)
  v.setUint32(2, AMS_HEADER + p.data.length, true)
  out.set(netIdBytes(p.target), 6); v.setUint16(12, p.targetPort, true)
  out.set(netIdBytes(p.source), 14); v.setUint16(20, p.sourcePort, true)
  v.setUint16(22, p.cmd, true); v.setUint16(24, p.flags, true)
  v.setUint32(26, p.data.length, true); v.setUint32(30, p.error, true); v.setUint32(34, p.invokeId, true)
  out.set(p.data, 38)
  return out
}

export function decodeAms(payload: Uint8Array): AmsPacket | null {
  if (payload.length < AMS_HEADER) return null
  const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const len = v.getUint32(20, true)
  return {
    target: netIdString(payload, 0), targetPort: v.getUint16(6, true), source: netIdString(payload, 8), sourcePort: v.getUint16(14, true),
    cmd: v.getUint16(16, true), flags: v.getUint16(18, true), error: v.getUint32(24, true), invokeId: v.getUint32(28, true),
    data: payload.subarray(AMS_HEADER, AMS_HEADER + len),
  }
}

/** Cuts a TCP byte stream into AMS/TCP frames. */
export class FrameReader {
  private buf = new Uint8Array(0)
  push(chunk: Uint8Array): { tcpCmd: number; payload: Uint8Array }[] {
    const joined = new Uint8Array(this.buf.length + chunk.length)
    joined.set(this.buf); joined.set(chunk, this.buf.length)
    this.buf = joined
    const out: { tcpCmd: number; payload: Uint8Array }[] = []
    for (;;) {
      if (this.buf.length < AMS_TCP_HEADER) break
      const v = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength)
      const len = v.getUint32(2, true)
      if (len > 64_000_000) throw new Error('An ADS frame claims to be larger than 64 MB')
      if (this.buf.length < AMS_TCP_HEADER + len) break
      out.push({ tcpCmd: v.getUint16(0, true), payload: this.buf.slice(AMS_TCP_HEADER, AMS_TCP_HEADER + len) })
      this.buf = this.buf.slice(AMS_TCP_HEADER + len)
    }
    return out
  }
}

/** Small helper to build little-endian byte strings. */
export class Writer {
  private parts: Uint8Array[] = []
  length = 0
  private add(n: number, f: (v: DataView) => void) { const b = new Uint8Array(n); f(new DataView(b.buffer)); this.parts.push(b); this.length += n; return this }
  u8(x: number) { return this.add(1, v => v.setUint8(0, x)) }
  u16(x: number) { return this.add(2, v => v.setUint16(0, x, true)) }
  u32(x: number) { return this.add(4, v => v.setUint32(0, x >>> 0, true)) }
  i32(x: number) { return this.add(4, v => v.setInt32(0, x | 0, true)) }
  bytes(b: Uint8Array) { this.parts.push(b); this.length += b.length; return this }
  /** Text followed by a zero byte. */
  cstr(s: string) { const b = new Uint8Array(s.length + 1); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; return this.bytes(b) }
  done(): Uint8Array { const out = new Uint8Array(this.length); let at = 0; for (const p of this.parts) { out.set(p, at); at += p.length } return out }
}
export const cstring = (b: Uint8Array, at = 0, max = b.length - at) => { let s = ''; for (let i = at; i < at + max && i < b.length && b[i] !== 0; i++) s += String.fromCharCode(b[i]); return s }
