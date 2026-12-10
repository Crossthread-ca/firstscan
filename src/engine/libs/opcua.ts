// Tc3_PLCopen_OpcUa: the OPC UA client blocks (TF6100), against OPC UA servers that exist only
// inside the simulation. The interface is the one in Beckhoff's manual "TF6100 OPC UA Client" and
// in the calls of Beckhoff's client sample. No connection leaves the computer.
//
// A server is made by the code around the PLC:
//   const server = plc.opcua.server('opc.tcp://localhost:4840')
//   const ns = server.namespace('urn:my:plant')
//   server.variable(`ns=${ns};s=Tank.Level`, 'Double', 42.5)
//   server.method(`ns=${ns};s=Tank`, `ns=${ns};s=Tank.Fill`, ['Int16'], ['Int32'], ([n]) => [n * 2])
// or it is another simulated PLC, whose variables marked {attribute 'OPC.UA.DA' := '1'} are the nodes:
//   server.expose(otherPlc)

import { fromBytes, readAt, stepPointer, toBytes, writeAt } from '../bytes'
import type { Compiler } from '../compiler'
import type { Plc, Sym } from '../plc'
import { Ref, sizeOf, T, type Frame, type Type } from '../types'
import { fn, type NativeDef } from './natives'

// ───────── values ─────────

export type UaKind = 'Boolean' | 'SByte' | 'Byte' | 'Int16' | 'UInt16' | 'Int32' | 'UInt32' | 'Int64' | 'UInt64' | 'Float' | 'Double' | 'String' | 'DateTime' | 'ByteString'
const KIND_ID: Record<UaKind, number> = { Boolean: 1, SByte: 2, Byte: 3, Int16: 4, UInt16: 5, Int32: 6, UInt32: 7, Int64: 8, UInt64: 9, Float: 10, Double: 11, String: 12, DateTime: 13, ByteString: 15 }
const KIND_OF = Object.fromEntries(Object.entries(KIND_ID).map(([k, v]) => [v, k as UaKind])) as Record<number, UaKind>
const KIND_SIZE: Record<UaKind, number> = { Boolean: 1, SByte: 1, Byte: 1, Int16: 2, UInt16: 2, Int32: 4, UInt32: 4, Int64: 8, UInt64: 8, Float: 4, Double: 8, String: 0, DateTime: 8, ByteString: 0 }

/** One value of a kind as bytes (little-endian). A text is its bytes and a 0. */
function encode(kind: UaKind, v: any): number[] {
  const size = KIND_SIZE[kind]
  if (kind === 'String') return [...new TextEncoder().encode(String(v ?? '')), 0]
  if (kind === 'ByteString') return Array.from(v ?? [], (b: any) => Number(b) & 0xff)
  const dv = new DataView(new ArrayBuffer(8))
  switch (kind) {
    case 'Boolean': dv.setUint8(0, v ? 1 : 0); break
    case 'SByte': dv.setInt8(0, Number(v)); break
    case 'Byte': dv.setUint8(0, Number(v)); break
    case 'Int16': dv.setInt16(0, Number(v), true); break
    case 'UInt16': dv.setUint16(0, Number(v), true); break
    case 'Int32': dv.setInt32(0, Number(v), true); break
    case 'UInt32': dv.setUint32(0, Number(v), true); break
    case 'Int64': case 'DateTime': dv.setBigInt64(0, BigInt(Math.trunc(Number(v))), true); break
    case 'UInt64': dv.setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(Number(v)))), true); break
    case 'Float': dv.setFloat32(0, Number(v), true); break
    case 'Double': dv.setFloat64(0, Number(v), true); break
  }
  return Array.from(new Uint8Array(dv.buffer, 0, size))
}

function decode(kind: UaKind, bytes: number[]): any {
  if (kind === 'String') { const end = bytes.indexOf(0); return new TextDecoder().decode(Uint8Array.from(end < 0 ? bytes : bytes.slice(0, end))) }
  if (kind === 'ByteString') return bytes.slice()
  const dv = new DataView(Uint8Array.from([...bytes, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8)).buffer)
  switch (kind) {
    case 'Boolean': return dv.getUint8(0) !== 0
    case 'SByte': return dv.getInt8(0)
    case 'Byte': return dv.getUint8(0)
    case 'Int16': return dv.getInt16(0, true)
    case 'UInt16': return dv.getUint16(0, true)
    case 'Int32': return dv.getInt32(0, true)
    case 'UInt32': return dv.getUint32(0, true)
    case 'Int64': case 'DateTime': return Number(dv.getBigInt64(0, true))
    case 'UInt64': return Number(dv.getBigUint64(0, true))
    case 'Float': return dv.getFloat32(0, true)
    default: return dv.getFloat64(0, true)
  }
}

// ───────── errors, as the manual lists them ─────────

const ADS = { INVALIDSIZE: 0x705, INVALIDDATA: 0x706 }
const UAC = {
  FAIL: 0xe4dd0001, CONNECT: 0xe4dd0101, SECURITY: 0xe4dd0102, ITEMTYPE: 0xe4dd0105, CONVERSION: 0xe4dd0106, NSNAME_NOTFOUND: 0xe4dd0109,
  CONNECT_NOTFOUND: 0xe4dd0110, INVALIDHDL: 0xe4dd0112, INVALIDNODEID: 0xe4dd0113, INVAL_IDENTIFIER_TYPE: 0xe4dd0114,
  INVAL_NODE_HDL: 0xe4dd0116, READFAILED: 0xe4dd0117, WRITEFAILED: 0xe4dd0118, INVAL_METHOD_HDL: 0xe4dd0119, CALL_FAILED: 0xe4dd011a,
}

// ───────── a server ─────────

interface UaNode {
  ns: number
  /** The identifier as text; a numeric one as its digits. */
  id: string
  /** 1 text, 2 number, 3 GUID, 4 opaque. */
  idType: number
  /** 1 object, 2 variable, 4 method. */
  cls: number
  name: string
  parent?: string
  // a variable
  dataType?: number
  /** How many elements; undefined for a single value. */
  count?: () => number
  /** Bytes of one element; 0 when the value cannot be cut into elements. */
  elemSize?: number
  read?: () => number[]
  write?: (bytes: number[]) => number
  // a method
  inputs?: UaKind[]
  outputs?: UaKind[]
  call?: (args: any[]) => any[]
}

export interface UaHistoryValue { value: number[]; status: number; sourceTime: number; serverTime: number }

const keyOf = (ns: number, idType: number, id: string) => `${ns}|${idType}|${idType === 1 ? id.toLowerCase() : id}`

/** 'ns=2;s=Tank.Level', 'ns=2;i=1001', or the same as an object. Without ns= the namespace is 1. */
function parseId(id: string | { ns: number; id: string | number }): { ns: number; id: string; idType: number } {
  if (typeof id !== 'string') return { ns: id.ns, id: String(id.id), idType: typeof id.id === 'number' ? 2 : 1 }
  const m = /^(?:ns=(\d+);)?([sigb])=(.*)$/i.exec(id.trim())
  if (!m) return { ns: 1, id: id.trim(), idType: 1 }
  return { ns: m[1] ? +m[1] : 1, id: m[3], idType: ({ s: 1, i: 2, g: 3, b: 4 } as Record<string, number>)[m[2].toLowerCase()] }
}

/** What a PLC type is in OPC UA: the number of its data type, and its size when it is a plain value. */
function uaTypeOf(t: Type): number {
  switch (t.k) {
    case 'bool': return 1
    case 'int': return ({ SINT: 2, USINT: 3, BYTE: 3, INT: 4, UINT: 5, WORD: 5, DINT: 6, UDINT: 7, DWORD: 7, LINT: 8, ULINT: 9, LWORD: 9 } as Record<string, number>)[t.name] ?? 6
    case 'real': return t.bits === 32 ? 10 : 11
    case 'string': return 12
    case 'time': return t.name === 'DT' || t.name === 'DATE' ? 13 : t.name === 'LTIME' ? 9 : 7
    case 'enum': return 6
    case 'array': return uaTypeOf(t.elem)
    default: return 22        // a structure: an ExtensionObject
  }
}

export class UaServer {
  /** The namespaces by index. Index 0 is OPC UA's own. */
  readonly namespaces: string[] = ['http://opcfoundation.org/UA/', 'urn:firstscan:server']
  /** 0 running, 1 failed … (E_UAServerState). */
  state = 0
  serviceLevel = 255
  /** Set to false and nobody can connect, as if the server were switched off. */
  running = true
  /** User names and their passwords. With at least one, a session needs a name and password that match. */
  readonly users = new Map<string, string>()
  /** A session that neither signs nor encrypts is refused. */
  requireSecurity = false
  /** What UA_HistoryUpdate handed over, per node ('ns=2;s=…'). */
  readonly history = new Map<string, UaHistoryValue[]>()
  private nodes = new Map<string, UaNode>()
  private plcs: { plc: Plc; ns: number; all: boolean }[] = []

  constructor(readonly url: string) {}

  /** The index of a namespace; it is added when the server does not have it yet. */
  namespace(uri: string): number {
    const i = this.namespaces.indexOf(uri)
    return i >= 0 ? i : this.namespaces.push(uri) - 1
  }

  private add(id: string | { ns: number; id: string | number }, node: Partial<UaNode>): UaNode {
    const p = parseId(id)
    while (this.namespaces.length <= p.ns) this.namespaces.push(`urn:firstscan:namespace:${this.namespaces.length}`)
    const n: UaNode = { ...p, cls: 1, name: p.id.split('.').pop() || p.id, ...node }
    this.nodes.set(keyOf(p.ns, p.idType, p.id), n)
    return n
  }

  /** A folder or an object: something to browse through and to call methods on. */
  object(id: string, opts: { parent?: string; name?: string } = {}): this {
    this.add(id, { cls: 1, parent: opts.parent && this.keyFor(opts.parent), ...(opts.name ? { name: opts.name } : {}) })
    return this
  }

  /** A variable with a value of one kind; an array of values makes an array. */
  variable(id: string, kind: UaKind, value: any, opts: { parent?: string; name?: string; writable?: boolean } = {}): this {
    const box = { v: value }
    const isArray = Array.isArray(value) && kind !== 'ByteString'
    this.add(id, {
      cls: 2, dataType: KIND_ID[kind], elemSize: KIND_SIZE[kind], parent: opts.parent && this.keyFor(opts.parent), ...(opts.name ? { name: opts.name } : {}),
      count: isArray ? () => (box.v as any[]).length : undefined,
      read: () => (isArray ? (box.v as any[]).flatMap(x => encode(kind, x)) : encode(kind, box.v)),
      write: opts.writable === false ? () => UAC.WRITEFAILED : bytes => {
        const size = KIND_SIZE[kind]
        if (!isArray) { if (size && bytes.length !== size) return UAC.CONVERSION; box.v = decode(kind, bytes); return 0 }
        if (!size || bytes.length % size !== 0 || bytes.length / size > (box.v as any[]).length) return UAC.CONVERSION
        for (let i = 0; i * size < bytes.length; i++) (box.v as any[])[i] = decode(kind, bytes.slice(i * size, (i + 1) * size))
        return 0
      },
    })
    this.boxes.set(this.keyFor(id), box)
    return this
  }
  private boxes = new Map<string, { v: any }>()
  private keyFor(id: string) { const p = parseId(id); return keyOf(p.ns, p.idType, p.id) }

  /** The value of a variable made with variable(), as the code around the PLC sees it. */
  value(id: string): any { return this.boxes.get(this.keyFor(id))?.v }
  /** Changes the value of a variable made with variable(). */
  set(id: string, value: any): void { const b = this.boxes.get(this.keyFor(id)); if (b) b.v = value }

  /** A method of an object. `call` gets the input values and gives the output values. */
  method(objectId: string, methodId: string, inputs: UaKind[], outputs: UaKind[], call: (args: any[]) => any[]): this {
    if (!this.nodes.has(this.keyFor(objectId))) this.object(objectId)
    this.add(methodId, { cls: 4, parent: this.keyFor(objectId), inputs, outputs, call })
    return this
  }

  /**
   * Makes the variables of a simulated PLC nodes of this server, the way TwinCAT's OPC UA server
   * does: those marked {attribute 'OPC.UA.DA' := '1'}, and what is inside them, under the text of
   * their path ('MAIN.nCounter'). With `all`, every variable.
   */
  expose(plc: Plc, opts: { namespace?: string; all?: boolean } = {}): number {
    const ns = this.namespace(opts.namespace ?? 'urn:BeckhoffAutomation:Ua:PLC1')
    this.plcs.push({ plc, ns, all: !!opts.all })
    return ns
  }

  /** The symbol of an exposed PLC behind a path, when it is published. */
  private plcSym(ns: number, path: string): { plc: Plc; sym: Sym } | null {
    for (const p of this.plcs) {
      if (p.ns !== ns) continue
      const sym = p.plc.lookup(path)
      if (!sym) continue
      if (p.all || published(p.plc, path)) return { plc: p.plc, sym }
    }
    return null
  }

  private plcNode(ns: number, path: string): UaNode | undefined {
    const hit = this.plcSym(ns, path)
    if (!hit) return undefined
    const { sym } = hit
    const t = sym.type.k === 'ref' ? sym.type.to : sym.type
    const name = sym.name
    if (sym.kind !== 'var' || t.k === 'fb' || t.k === 'void') return { ns, id: sym.path, idType: 1, cls: 1, name }
    const elem = t.k === 'array' ? t.elem : t
    return {
      ns, id: sym.path, idType: 1, cls: 2, name, dataType: uaTypeOf(t),
      count: t.k === 'array' ? () => t.size : undefined, elemSize: elem.k === 'string' ? 0 : sizeOf(elem),
      read: () => toBytes(t, sym.get()),
      write: bytes => {
        if (sym.constant) return UAC.WRITEFAILED
        const size = sizeOf(t)
        if (bytes.length > size) return UAC.CONVERSION
        // a text may be shorter than the variable; anything else has to fit exactly or fill whole elements
        const whole = bytes.length === size ? bytes : [...bytes, ...toBytes(t, sym.get()).slice(bytes.length)]
        if (bytes.length !== size && t.k !== 'string' && !(t.k === 'array' && elem.k !== 'string' && bytes.length % sizeOf(elem) === 0)) return UAC.CONVERSION
        fromBytes(t, t.k === 'string' ? [...bytes, 0].slice(0, size) : whole, sym.get(), x => sym.set?.(x))
        return 0
      },
    }
  }

  find(ns: number, idType: number, id: string): UaNode | undefined {
    return this.nodes.get(keyOf(ns, idType, id)) ?? (idType === 1 ? this.plcNode(ns, id) : undefined)
  }

  /** What lies under a node; under no node, the top: objects and variables without a parent, and the exposed PLCs' programs and lists. */
  children(parent: UaNode | null): UaNode[] {
    const out: UaNode[] = []
    const pk = parent ? keyOf(parent.ns, parent.idType, parent.id) : undefined
    for (const n of this.nodes.values()) if (n.parent === pk) out.push(n)
    for (const p of this.plcs) {
      if (parent && parent.ns !== p.ns) continue
      const syms = parent ? p.plc.lookup(parent.id)?.children?.() ?? [] : p.plc.symbols()
      for (const s of syms) {
        // a program or a list shows when something in it is published
        const show = p.all || published(p.plc, s.path) || (!parent && (s.children?.() ?? []).some(c => published(p.plc, c.path)))
        if (!show) continue
        const node = this.plcNode(p.ns, s.path) ?? { ns: p.ns, id: s.path, idType: 1, cls: 1, name: s.name }
        out.push(node)
      }
    }
    return out
  }
}

/** Is the variable at this path of a PLC published: marked 'OPC.UA.DA' := '1' itself, or inside something that is? */
function published(plc: Plc, path: string): boolean {
  const parts = path.match(/[^.\[\]]+|\[[^\]]*\]/g) ?? []
  let cur = ''
  for (const part of parts) {
    cur = part.startsWith('[') ? cur + part : cur ? `${cur}.${part}` : part
    const s = plc.lookup(cur)
    if (s?.attrs?.some(a => /'OPC\.UA\.DA'\s*:=\s*'1'/i.test(a))) return true
  }
  return false
}

/** Every OPC UA server a PLC can reach, by address. */
export class OpcUa {
  private servers = new Map<string, UaServer>()
  private static key(url: string) { return url.trim().toLowerCase().replace(/\/+$/, '').replace('//localhost', '//127.0.0.1') }
  /** The server at an address ('opc.tcp://localhost:4840'); it is made when there is none yet. */
  server(url: string): UaServer {
    const k = OpcUa.key(url)
    let s = this.servers.get(k)
    if (!s) this.servers.set(k, s = new UaServer(url))
    return s
  }
  at(url: string): UaServer | undefined { return this.servers.get(OpcUa.key(url)) }
  list(): UaServer[] { return [...this.servers.values()] }
}

// ───────── the client side of one PLC ─────────

interface Session { server: UaServer; nodes: Map<number, UaNode>; methods: Map<number, UaNode> }
interface Client { sessions: Map<number, Session>; next: number }

const worlds = new WeakMap<object, OpcUa>()
const clients = new WeakMap<object, Client>()
export function opcuaOf(c: object): OpcUa { let w = worlds.get(c); if (!w) worlds.set(c, w = new OpcUa()); return w }
/** Two PLCs given the same OpcUa reach the same servers. */
export function useOpcUa(c: object, world: OpcUa) { worlds.set(c, world) }
/** After an online change the new program has the same servers and the same sessions. */
export function moveOpcUa(from: object, to: object) { const w = worlds.get(from); if (w) worlds.set(to, w); const cl = clients.get(from); if (cl) clients.set(to, cl) }
/** A restart of the PLC ends its sessions; the servers stay. */
export function closeSessions(c: object) { clients.delete(c) }
const clientOf = (c: object): Client => { let cl = clients.get(c); if (!cl) clients.set(c, cl = { sessions: new Map(), next: 1 }); return cl }

const INFO_SIZE = 24        // ST_UAMethodArgInfo: two DINT, three UDINT, one DINT
const u32 = (b: number[], at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
const i32 = (b: number[], at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)
const put32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]

/** The node a ST_UANodeID names, or the error. */
function nodeOf(s: Session, id: any): UaNode | number {
  const idType = Number(id?.eidentifiertype ?? 0)
  if (idType < 1 || idType > 4) return UAC.INVAL_IDENTIFIER_TYPE
  return s.server.find(Number(id?.nnamespaceindex ?? 0), idType, String(id?.sidentifier ?? '')) ?? UAC.INVALIDNODEID
}

/** The part of a value an index range asks for. Only one range, for an array with one dimension. */
function slice(node: UaNode, bytes: number[], info: any): number[] | number {
  const n = Number(info?.nindexrangecount ?? 0)
  if (!n) return bytes
  if (n > 1 || !node.count || !node.elemSize) return ADS.INVALIDDATA
  const r = info.stindexrange?.[0]
  const from = Number(r?.nstartindex ?? 0), to = Number(r?.nendindex ?? 0)
  if (from > to || to >= node.count()) return ADS.INVALIDDATA
  return bytes.slice(from * node.elemSize, (to + 1) * node.elemSize)
}

/** Results are a handle, a count or 0; an error is its number, negative. */
function op(_fr: Frame, c: Compiler, what: string, a: any[]): number {
  const fail = (m: string): never => c.fault(m)
  const cl = clientOf(c)
  if (what === 'connect') {
    // a[0] = address, a[1] = the session's connect information
    const server = opcuaOf(c).at(String(a[0] ?? ''))
    if (!server || !server.running) return -UAC.CONNECT_NOTFOUND
    const info = a[1] ?? {}
    if (server.requireSecurity && Number(info.esecuritymode) === 1) return -UAC.SECURITY
    if (server.users.size) {
      const tok = info.stuseridenttokentype ?? {}
      if (Number(tok.euseridenttokentype) !== 1 || server.users.get(String(tok.stokenparam1 ?? '')) !== String(tok.stokenparam2 ?? '')) return -UAC.CONNECT
    }
    const h = cl.next++
    cl.sessions.set(h, { server, nodes: new Map(), methods: new Map() })
    return h
  }
  const s = cl.sessions.get(Number(a[0]))
  if (!s) return -UAC.INVALIDHDL
  // a server that was switched off answers nothing
  if (what !== 'disconnect' && what !== 'status' && !s.server.running) return -UAC.FAIL
  switch (what) {
    case 'disconnect': cl.sessions.delete(Number(a[0])); return 0
    // a[1]: 0 the connection, 1 the server's state, 2 its service level
    case 'status': return a[1] === 0 ? (s.server.running ? 0 : 1) : a[1] === 1 ? (s.server.running ? s.server.state : 6) : s.server.serviceLevel
    case 'nsindex': { const i = s.server.namespaces.indexOf(String(a[1] ?? '')); return i < 0 ? -UAC.NSNAME_NOTFOUND : i }
    case 'node': {
      const n = nodeOf(s, a[1])
      if (typeof n === 'number') return -n
      const h = cl.next++
      s.nodes.set(h, n)
      return h
    }
    case 'nodeRelease': return s.nodes.delete(Number(a[1])) ? 0 : -UAC.INVAL_NODE_HDL
    // a[1] node handle, a[2] additional information, a[3] pointer, a[4] bytes of room, a[5] bytes into the pointer
    case 'read': {
      const node = s.nodes.get(Number(a[1]))
      if (!node) return -UAC.INVAL_NODE_HDL
      const attr = Number(a[2]?.eattributeid ?? 0)
      if (attr !== 0 && attr !== 13) return -UAC.ITEMTYPE
      if (!node.read) return -UAC.READFAILED
      const part = slice(node, node.read(), a[2])
      if (typeof part === 'number') return -part
      const room = Number(a[4])
      // a text is cut to the room there is; anything else has to fit
      const bytes = node.dataType === 12 && part.length > room && room > 0 ? [...part.slice(0, room - 1), 0] : part
      if (bytes.length > room) return -ADS.INVALIDSIZE
      if (!(a[3] instanceof Ref)) return -ADS.INVALIDDATA
      if (bytes.length) writeAt(stepPointer(a[3], Number(a[5] ?? 0), fail), bytes, fail)
      return bytes.length
    }
    case 'write': {
      const node = s.nodes.get(Number(a[1]))
      if (!node) return -UAC.INVAL_NODE_HDL
      const attr = Number(a[2]?.eattributeid ?? 0)
      if (attr !== 0 && attr !== 13) return -UAC.ITEMTYPE
      if (!node.write || !node.read) return -UAC.WRITEFAILED
      const n = Number(a[4])
      if (!(a[3] instanceof Ref) || !(n > 0)) return -ADS.INVALIDDATA
      let bytes = readAt(a[3], n, fail)
      const ranges = Number(a[2]?.nindexrangecount ?? 0)
      if (ranges) {
        // into a part of an array: the rest keeps its values
        if (ranges > 1 || !node.count || !node.elemSize) return -ADS.INVALIDDATA
        const r = a[2].stindexrange?.[0], from = Number(r?.nstartindex ?? 0), to = Number(r?.nendindex ?? 0)
        if (from > to || to >= node.count() || bytes.length !== (to - from + 1) * node.elemSize) return -ADS.INVALIDDATA
        const all = node.read()
        for (let i = 0; i < bytes.length; i++) all[from * node.elemSize + i] = bytes[i]
        bytes = all
      }
      const r = node.write(bytes)
      return r ? -r : 0
    }
    case 'method': {
      const obj = nodeOf(s, a[1]), m = nodeOf(s, a[2])
      if (typeof obj === 'number') return -obj
      if (typeof m === 'number') return -m
      if (m.cls !== 4 || !m.call) return -UAC.INVALIDNODEID
      const h = cl.next++
      s.methods.set(h, m)
      return h
    }
    case 'methodRelease': return s.methods.delete(Number(a[1])) ? 0 : -UAC.INVAL_METHOD_HDL
    // a[1] method handle; a[2] number of inputs, a[3] pointer to their information, a[4] its size, a[5] pointer to their
    // data, a[6] its size; a[7] number of outputs, a[8] pointer to their information, a[9] its size, a[10] the buffer for
    // count + information + data, a[11] its size
    case 'call': {
      const m = s.methods.get(Number(a[1]))
      if (!m || !m.call) return -UAC.INVAL_METHOD_HDL
      const nIn = Number(a[2]), nOut = Number(a[7])
      if (nIn !== (m.inputs?.length ?? 0) || nOut !== (m.outputs?.length ?? 0)) return -ADS.INVALIDDATA
      if (nIn && Number(a[4]) < nIn * INFO_SIZE) return -ADS.INVALIDSIZE
      const info = nIn ? readAt(a[3], nIn * INFO_SIZE, fail) : []
      const data = nIn && Number(a[6]) > 0 ? readAt(a[5], Number(a[6]), fail) : []
      const args: any[] = []
      let at = 0
      for (let i = 0; i < nIn; i++) {
        const kind = m.inputs![i], len = i32(info, i * INFO_SIZE + 20)
        const given = i32(info, i * INFO_SIZE)
        if (given !== -1 && given !== KIND_ID[kind]) return -UAC.CONVERSION
        if (len <= 0 || at + len > data.length || (KIND_SIZE[kind] && len % KIND_SIZE[kind] !== 0)) return -ADS.INVALIDSIZE
        const part = data.slice(at, at + len), size = KIND_SIZE[kind]
        args.push(size && len > size ? Array.from({ length: len / size }, (_, k) => decode(kind, part.slice(k * size, (k + 1) * size))) : decode(kind, part))
        at += len
      }
      let results: any[]
      try { results = m.call(args) ?? [] } catch { return -UAC.CALL_FAILED }
      if (!nOut) return 0
      if (Number(a[9]) < nOut * INFO_SIZE) return -ADS.INVALIDSIZE
      const want = readAt(a[8], nOut * INFO_SIZE, fail)
      const out: number[] = [...put32(nOut), 0, 0, 0, 0]
      const values: number[] = []
      for (let i = 0; i < nOut; i++) {
        const kind = m.outputs![i], len = i32(want, i * INFO_SIZE + 20)
        const asked = i32(want, i * INFO_SIZE)
        if (asked !== -1 && asked !== KIND_ID[kind]) return -UAC.CONVERSION
        const v = results[i]
        let bytes = Array.isArray(v) && kind !== 'ByteString' ? v.flatMap(x => encode(kind, x)) : encode(kind, v)
        if (kind === 'String') bytes = [...bytes.slice(0, Math.max(0, len - 1)), ...new Array(Math.max(0, len - Math.min(bytes.length, len - 1))).fill(0)].slice(0, len)
        if (bytes.length !== len) return -ADS.INVALIDSIZE
        const isArray = Array.isArray(v) && kind !== 'ByteString'
        out.push(...put32(KIND_ID[kind]), ...put32(isArray ? 1 : -1), ...put32(isArray ? (v as any[]).length : 0), 0, 0, 0, 0, 0, 0, 0, 0, ...put32(len))
        values.push(...bytes)
      }
      out.push(...values)
      if (out.length > Number(a[11])) return -ADS.INVALIDSIZE
      if (!(a[10] instanceof Ref)) return -ADS.INVALIDDATA
      writeAt(a[10], out, fail)
      return out.length
    }
    // a[1] what to browse, a[2] the array for the results, a[3] where to go on
    case 'browse': {
      const desc = a[1] ?? {}, start = desc.ststartingnodeid ?? {}
      let parent: UaNode | null = null
      if (String(start.sidentifier ?? '') !== '') {
        const n = nodeOf(s, start)
        if (typeof n === 'number') return -n
        parent = n
      }
      const dir = Number(desc.edirection ?? 0), mask = Number(desc.enodeclass ?? 0)
      let found = dir === 1 ? [] : s.server.children(parent)
      if (mask && mask !== 255) found = found.filter(n => (n.cls & mask) !== 0)
      const list: any[] = Array.isArray(a[2]) ? a[2] : []
      const from = Number(a[3] ?? 0)
      const page = found.slice(from, from + list.length)
      page.forEach((n, i) => {
        const r = list[i]
        if (!r) return
        r.bisforward = true
        r.streferencetypeid = { ...r.streferencetypeid, nnamespaceindex: 0, sidentifier: n.cls === 2 ? '47' : '35', eidentifiertype: 2 }       // HasComponent, Organizes
        r.stnodeid = { ...r.stnodeid, nserverindex: 0, snamespaceuri: s.server.namespaces[n.ns] ?? '', stnodeid: { ...r.stnodeid?.stnodeid, nnamespaceindex: n.ns, sidentifier: n.id, eidentifiertype: n.idType } }
        r.stbrowsename = n.name
        r.stdisplayname = { ...r.stdisplayname, slocale: '', stext: n.name }
        r.enodeclass = n.cls
      })
      // the count in the low half; whether more wait behind it in bit 40
      return page.length + (from + page.length < found.length ? 2 ** 40 : 0)
    }
    // a[1] node handle, a[2] insert, a[3] replace, a[4] how many, a[5] the data values, a[6] the array for their errors
    case 'history': {
      const node = s.nodes.get(Number(a[1]))
      if (!node) return -UAC.INVAL_NODE_HDL
      const values: any[] = Array.isArray(a[5]) ? a[5] : [], errors: any[] = Array.isArray(a[6]) ? a[6] : []
      const n = Number(a[4])
      if (n < 1 || n > values.length || n > errors.length) return -ADS.INVALIDDATA
      const key = `ns=${node.ns};${'sigb'[node.idType - 1]}=${node.id}`
      const kept = s.server.history.get(key) ?? []
      s.server.history.set(key, kept)
      for (let i = 0; i < n; i++) {
        const dv = values[i] ?? {}
        const size = Number(dv._size ?? 0)
        const at = kept.findIndex(k => k.sourceTime === Number(dv._source ?? 0))
        const value: UaHistoryValue = { value: (dv._data ?? []).slice(0, size), status: Number(dv._status ?? 0), sourceTime: Number(dv._source ?? 0), serverTime: Number(dv._server ?? 0) }
        // insert refuses a time that is there already; replace needs one that is
        if (at >= 0 && a[2] && !a[3]) { errors[i] = UAC.FAIL; continue }
        if (at < 0 && a[3] && !a[2]) { errors[i] = UAC.FAIL; continue }
        if (at >= 0) kept[at] = value; else kept.push(value)
        errors[i] = 0
      }
      return 0
    }
  }
  return -UAC.FAIL
}

export const OPCUA_NATIVES: Record<string, NativeDef> = {
  __fs_ua: fn('__FS_UA', ['what', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'], 'sxxxxxxxxxxxx', T.LINT, (fr, c, what, ...a) => op(fr, c, what, a), 1),
}

// ───────── the blocks ─────────

const OUT = `    Done : BOOL;
    Busy : BOOL;
    Error : BOOL;
    ErrorID : DWORD;`

/** A block that does one thing on a rising edge of Execute and has the answer on the next call. */
function ua(o: { name: string; inputs: string; inout?: string; before?: string; after?: string; vars?: string; start: string; finish?: string }): string {
  return `
FUNCTION_BLOCK ${o.name}
VAR_INPUT
    Execute : BOOL;             // a rising edge starts it
${o.inputs}
    Timeout : TIME := DEFAULT_ADS_TIMEOUT;
END_VAR${o.inout ? `\nVAR_IN_OUT\n${o.inout}\nEND_VAR` : ''}
VAR_OUTPUT
${o.before ? o.before + '\n' : ''}${OUT}${o.after ? '\n' + o.after : ''}
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _r : LINT;
${o.vars ?? ''}
END_VAR
IF Busy THEN
    Busy := FALSE;
    IF _r < 0 THEN
        Error := TRUE;
        ErrorID := LINT_TO_UDINT(-_r);
    ELSE
        Done := TRUE;
        ${o.finish ?? ''}
    END_IF
ELSIF Execute AND NOT _last THEN
    Busy := TRUE;
    Done := FALSE;
    Error := FALSE;
    ErrorID := 0;
    ${o.start}
END_IF
_last := Execute;
END_FUNCTION_BLOCK
`
}

export const OPCUA_LIB = `
// The settings of the library. nMaxIndexRange is used by Beckhoff's types and has no value in the manual: 3 is FirstScan's.
VAR_GLOBAL CONSTANT
    nMaxNodeIDsInList : UINT := 10;
    nMaxIndexRange : UINT := 3;
    sNetId : T_AmsNetId := '127.0.0.1.1.1';
END_VAR

TYPE E_UAAttributeID : (eUAAI_NodeID := 1, eUAAI_NodeClass := 2, eUAAI_BrowseName := 3, eUAAI_DisplayName := 4, eUAAI_Description := 5, eUAAI_WriteMask := 6,
    eUAAI_UserWriteMask := 7, eUAAI_IsAbstract := 8, eUAAI_Symmetric := 9, eUAAI_InverseName := 10, eUAAI_ContainsNoLoops := 11, eUAAI_EventNotifier := 12,
    eUAAI_Value := 13, eUAAI_DataType := 14, eUAAI_ValueRank := 15, eUAAI_ArrayDimensions := 16) DINT;
END_TYPE
TYPE E_UABrowseDirection : (eUABD_Forward := 0, eUABD_Inverse := 1, eUABD_Both := 2) DINT; END_TYPE
TYPE E_UABrowseResultMask : (eUABRM_ReferenceTypeId := 1, eUABRM_IsForward := 2, eUABRM_ReferenceTypeInfo := 3, eUABRM_NodeClass := 4, eUABRM_BrowseName := 8,
    eUABRM_DisplayName := 16, eUABRM_TypeDefinition := 32, eUABRM_TargetInfo := 60, eUABRM_All := 63) DINT;
END_TYPE
{attribute 'qualified_only'}
TYPE E_UAConnectionStatus : (Connected := 0, ConnectionError := 1, Shutdown := 2) DINT; END_TYPE
TYPE E_UADataType : (eUAType_Undefinied := -1, eUAType_Null := 0, eUAType_Boolean := 1, eUAType_SByte := 2, eUAType_Byte := 3, eUAType_Int16 := 4, eUAType_UInt16 := 5,
    eUAType_Int32 := 6, eUAType_UInt32 := 7, eUAType_Int64 := 8, eUAType_UInt64 := 9, eUAType_Float := 10, eUAType_Double := 11, eUAType_String := 12,
    eUAType_DateTime := 13, eUAType_Guid := 14, eUAType_ByteString := 15, eUAType_XmlElement := 16, eUAType_NodeId := 17, eUAType_ExpandedNodeId := 18,
    eUAType_StatusCode := 19, eUAType_QualifiedName := 20, eUAType_LocalizedText := 21, eUAType_ExtensionObject := 22, eUAType_DataValue := 23,
    eUAType_Variant := 24, eUAType_DiagnosticInfo := 25) DINT;
END_TYPE
TYPE E_UAIdentifierType : (eUAIdentifierType_String := 1, eUAIdentifierType_Numeric := 2, eUAIdentifierType_GUID := 3, eUAIdentifierType_Opaque := 4) DINT; END_TYPE
TYPE E_UANodeClassMask : (eUANCM_Unspecified := 0, eUANCM_Object := 1, eUANCM_Variable := 2, eUANCM_Method := 4, eUANCM_ObjectType := 8, eUANCM_VariableType := 16,
    eUANCM_ReferenceType := 32, eUANCM_DataType := 64, eUANCM_View := 128, eUANCM_All := 255) DINT;
END_TYPE
TYPE E_UASecurityMsgMode : (eUASecurityMsgMode_BestAvailable := 0, eUASecurityMsgMode_None := 1, eUASecurityMsgMode_Sign := 2, eUASecurityMsgMode_Sign_Encrypt := 3) DINT; END_TYPE
// The manual ends at Basic256; Beckhoff's sample uses Basic256Sha256, whose number here is the next one.
TYPE E_UASecurityPolicy : (eUASecurityPolicy_BestAvailable := 0, eUASecurityPolicy_None := 1, eUASecurityPolicy_Basic128 := 2, eUASecurityPolicy_Basic128Rsa15 := 3,
    eUASecurityPolicy_Basic256 := 4, eUASecurityPolicy_Basic256Sha256 := 5) DINT;
END_TYPE
{attribute 'qualified_only'}
TYPE E_UAServerState : (Running := 0, Failed := 1, NoConfiguration := 2, Suspended := 3, Shutdown := 4, Test := 5, CommunicationFault := 6, Unknown := 7) DINT; END_TYPE
TYPE E_UATransportProfile : (eUATransportProfileUri_UATcp := 1, eUATransportProfileUri_WSHttpBinary := 2, eUATransportProfileUri_WSHttpXmlOrBinary := 3,
    eUATransportProfileUri_WSHttpXml := 4) DINT;
END_TYPE
TYPE E_UAUserIdentityTokenType : (eUAUITT_Anonymous := 0, eUAUITT_Username := 1, eUAUITT_x509 := 2, eUAUITT_IssuedToeken := 3) DINT; END_TYPE
{attribute 'qualified_only'}
TYPE UAHAUpdateStatusCode : (HistorianRaw := 0, HistorianCalculated := 1, HistorianInterpolated := 2, Reserved := 3, HistorianPartial := 4, HistorianExtraData := 8,
    HistorianMultiValue := 16) UDINT;
END_TYPE

TYPE ST_UANodeID :
STRUCT
    nNamespaceIndex : UINT;
    nReserved : ARRAY[1..2] OF BYTE;
    sIdentifier : STRING(255);
    eIdentifierType : E_UAIdentifierType;
END_STRUCT
END_TYPE

TYPE ST_UAExpandedNodeID :
STRUCT
    nServerIndex : UDINT;
    sNamespaceURI : STRING(255);
    stNodeID : ST_UANodeID;
END_STRUCT
END_TYPE

TYPE ST_UALocalizedText :
STRUCT
    sLocale : STRING(6);
    sText : STRING(255);
END_STRUCT
END_TYPE

TYPE ST_UABrowseDescription :
STRUCT
    stStartingNodeId : ST_UANodeID;                             // nothing: the top
    eDirection : E_UABrowseDirection := eUABD_Forward;
    stReferenceTypeId : ST_UANodeID;
    bIncludeSubtypes : BOOL := TRUE;
    eNodeClass : E_UANodeClassMask := eUANCM_All;
    eResultMask : E_UABrowseResultMask := eUABRM_All;
END_STRUCT
END_TYPE

TYPE ST_UAReferenceDescription :
STRUCT
    stReferenceTypeId : ST_UANodeID;
    bIsForward : BOOL;
    stNodeId : ST_UAExpandedNodeID;
    stBrowseName : STRING(255);
    stDisplayName : ST_UALocalizedText;
    eNodeClass : E_UANodeClassMask;
    stTypeDefinition : ST_UAExpandedNodeID;
END_STRUCT
END_TYPE

TYPE ST_UAUserIdentityTokenType :
STRUCT
    eUserIdentTokenType : E_UAUserIdentityTokenType;
    sTokenParam1 : STRING(255);                                 // the user's name
    sTokenParam2 : STRING(255);                                 // the password
END_STRUCT
END_TYPE

TYPE ST_UASessionConnectInfo :
STRUCT
    sApplicationName : STRING(255);
    eSecurityMode : E_UASecurityMsgMode;
    eSecurityPolicyUri : E_UASecurityPolicy;
    eTransportProfileUri : E_UATransportProfile;
    stUserIdentTokenType : ST_UAUserIdentityTokenType;
    tSessionTimeout : TIME;
    tConnectTimeout : TIME;
END_STRUCT
END_TYPE

TYPE ST_UAIndexRange :
STRUCT
    nStartIndex : UDINT;
    nEndIndex : UDINT;
END_STRUCT
END_TYPE

TYPE ST_UANodeAdditionalInfo :
STRUCT
    eAttributeID : E_UAAttributeID := eUAAI_Value;
    nIndexRangeCount : UINT;
    nReserved : ARRAY[1..2] OF BYTE;
    stIndexRange : ARRAY[1..nMaxIndexRange] OF ST_UAIndexRange;
END_STRUCT
END_TYPE

TYPE ST_UAMethodArgInfo :
STRUCT
    DataType : E_UADataType := -1;
    ValueRank : DINT := 2147483647;
    ArrayDimensions : ARRAY[1..3] OF UDINT := [0, 0, 0];
    nLenData : DINT;
END_STRUCT
END_TYPE

// What UA_ReadList puts in front of the values, one for each node. Beckhoff's sample declares an
// array of it and reads none of its members, and the manual does not show them: these are FirstScan's.
TYPE ST_UAReadListReturnInfo :
STRUCT
    nErrorID : DWORD;
    cbData_R : UDINT;
    nTimeStamp : ULINT;
END_STRUCT
END_TYPE

// One value for the history of a node, with its time. Declare it with the size of the value:
// aValues : ARRAY[1..50] OF UAHADataValue(ValueSize := SIZEOF(LREAL));
FUNCTION_BLOCK UAHADataValue
VAR
    {attribute 'hide'} _size : UDINT;
    {attribute 'hide'} _data : ARRAY[0..255] OF BYTE;
    {attribute 'hide'} _status : UAHAUpdateStatusCode;
    {attribute 'hide'} _source : ULINT;
    {attribute 'hide'} _server : ULINT;
END_VAR
METHOD FB_init : BOOL
VAR_INPUT
    bInitRetains : BOOL;
    bInCopyCode : BOOL;
    ValueSize : UDINT;
END_VAR
_size := MIN(ValueSize, 256);
END_METHOD
// The address of the variable that holds the value; the value is copied in at once.
PROPERTY Value : PVOID
SET
IF Value <> 0 AND _size > 0 THEN MEMCPY(ADR(_data), Value, _size); END_IF
END_SET
END_PROPERTY
PROPERTY StatusCode : UAHAUpdateStatusCode
GET
StatusCode := _status;
END_GET
SET
_status := StatusCode;
END_SET
END_PROPERTY
PROPERTY SourceTimeStamp : ULINT
GET
SourceTimeStamp := _source;
END_GET
SET
_source := SourceTimeStamp;
END_SET
END_PROPERTY
PROPERTY ServerTimeStamp : ULINT
GET
ServerTimeStamp := _server;
END_GET
SET
_server := ServerTimeStamp;
END_SET
END_PROPERTY
END_FUNCTION_BLOCK
${ua({
  name: 'UA_Connect',
  inputs: `    ServerUrl : STRING(255);
    SessionConnectInfo : ST_UASessionConnectInfo;`,
  before: '    ConnectionHdl : DWORD;',
  start: `ConnectionHdl := 0;
    _r := __FS_UA('connect', ServerUrl, SessionConnectInfo);`,
  finish: 'ConnectionHdl := LINT_TO_UDINT(_r);',
})}${ua({
  name: 'UA_Disconnect',
  inputs: '    ConnectionHdl : DWORD;',
  start: `_r := __FS_UA('disconnect', ConnectionHdl);`,
})}${ua({
  name: 'UA_ConnectGetStatus',
  inputs: `    ConnectionHdl : DWORD;
    GetServiceLevel : BOOL;`,
  after: `    ConnectionStatus : E_UAConnectionStatus;
    ServerState : E_UAServerState;
    ServiceLevel : BYTE;`,
  start: `_r := __FS_UA('status', ConnectionHdl, 0);`,
  finish: `ConnectionStatus := LINT_TO_DINT(_r);
        ServerState := LINT_TO_DINT(__FS_UA('status', ConnectionHdl, 1));
        IF GetServiceLevel THEN ServiceLevel := LINT_TO_BYTE(__FS_UA('status', ConnectionHdl, 2)); END_IF`,
})}${ua({
  name: 'UA_GetNamespaceIndex',
  inputs: `    ConnectionHdl : DWORD;
    NamespaceUri : STRING(255);`,
  before: '    NamespaceIndex : UINT;',
  start: `_r := __FS_UA('nsindex', ConnectionHdl, NamespaceUri);`,
  finish: 'NamespaceIndex := LINT_TO_UINT(_r);',
})}${ua({
  name: 'UA_NodeGetHandle',
  inputs: `    ConnectionHdl : DWORD;
    NodeID : ST_UANodeID;`,
  before: '    NodeHdl : DWORD;',
  start: `NodeHdl := 0;
    _r := __FS_UA('node', ConnectionHdl, NodeID);`,
  finish: 'NodeHdl := LINT_TO_UDINT(_r);',
})}${ua({
  name: 'UA_NodeReleaseHandle',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdl : DWORD;`,
  start: `_r := __FS_UA('nodeRelease', ConnectionHdl, NodeHdl);`,
})}${ua({
  name: 'UA_NodeGetHandleList',
  inputs: `    ConnectionHdl : DWORD;
    NodeIDCount : UINT;
    NodeIDs : ARRAY[1..nMaxNodeIDsInList] OF ST_UANodeID;`,
  before: `    NodeHdls : ARRAY[1..nMaxNodeIDsInList] OF DWORD;
    NodeErrorIDs : ARRAY[1..nMaxNodeIDsInList] OF DWORD;
    cbData_R : UDINT;`,
  vars: '    {attribute \'hide\'} _i : UINT;\n    {attribute \'hide\'} _one : LINT;',
  // the block fails when it was asked for nothing or for too much; a node that is not there is told in NodeErrorIDs
  start: `_r := 0;
    IF NodeIDCount < 1 OR NodeIDCount > nMaxNodeIDsInList THEN
        _r := -16#706;
    ELSE
        FOR _i := 1 TO NodeIDCount DO
            _one := __FS_UA('node', ConnectionHdl, NodeIDs[_i]);
            IF _one < 0 THEN
                NodeHdls[_i] := 0; NodeErrorIDs[_i] := LINT_TO_UDINT(-_one);
                IF _one = -16#E4DD0112 THEN _r := _one; END_IF
            ELSE
                NodeHdls[_i] := LINT_TO_UDINT(_one); NodeErrorIDs[_i] := 0;
            END_IF
        END_FOR
    END_IF`,
  finish: 'cbData_R := UINT_TO_UDINT(NodeIDCount) * 4;',
})}${ua({
  name: 'UA_NodeReleaseHandleList',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdlCount : UINT;
    NodeHdls : ARRAY[1..nMaxNodeIDsInList] OF DWORD;`,
  before: '    NodeErrorIDs : ARRAY[1..nMaxNodeIDsInList] OF DWORD;',
  vars: '    {attribute \'hide\'} _i : UINT;\n    {attribute \'hide\'} _one : LINT;',
  start: `_r := 0;
    IF NodeHdlCount < 1 OR NodeHdlCount > nMaxNodeIDsInList THEN
        _r := -16#706;
    ELSE
        FOR _i := 1 TO NodeHdlCount DO
            _one := __FS_UA('nodeRelease', ConnectionHdl, NodeHdls[_i]);
            IF _one < 0 THEN
                NodeErrorIDs[_i] := LINT_TO_UDINT(-_one);
                IF _one = -16#E4DD0112 THEN _r := _one; END_IF
            ELSE
                NodeErrorIDs[_i] := 0;
            END_IF
        END_FOR
    END_IF`,
})}${ua({
  name: 'UA_Read',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdl : DWORD;
    stNodeAddInfo : ST_UANodeAdditionalInfo;
    pVariable : PVOID;
    cbData : UDINT;`,
  after: '    cbData_R : UDINT;',
  start: `cbData_R := 0;
    _r := __FS_UA('read', ConnectionHdl, NodeHdl, stNodeAddInfo, pVariable, cbData, 0);`,
  finish: 'cbData_R := LINT_TO_UDINT(_r);',
})}${ua({
  name: 'UA_Write',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdl : DWORD;
    stNodeAddInfo : ST_UANodeAdditionalInfo;
    pVariable : PVOID;
    cbData : UDINT;`,
  start: `_r := __FS_UA('write', ConnectionHdl, NodeHdl, stNodeAddInfo, pVariable, cbData);`,
})}${ua({
  // The memory at pVariable: one ST_UAReadListReturnInfo for each node, then the values one after the other.
  name: 'UA_ReadList',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdlCount : UINT;
    NodeHdls : ARRAY[1..nMaxNodeIDsInList] OF DWORD;
    stNodeAddInfo : ARRAY[1..nMaxNodeIDsInList] OF ST_UANodeAdditionalInfo;
    pVariable : PVOID;
    cbData : ARRAY[1..nMaxNodeIDsInList] OF UDINT;
    cbDataTotal : UDINT;`,
  after: '    cbData_R : UDINT;',
  vars: `    {attribute 'hide'} _i : UINT;
    {attribute 'hide'} _one : LINT;
    {attribute 'hide'} _at : UDINT;
    {attribute 'hide'} _info : ST_UAReadListReturnInfo;
    {attribute 'hide'} _pInfo : POINTER TO ST_UAReadListReturnInfo;`,
  start: `cbData_R := 0;
    _r := 0;
    IF NodeHdlCount < 1 OR NodeHdlCount > nMaxNodeIDsInList OR pVariable = 0 THEN
        _r := -16#706;
    ELSE
        _at := UINT_TO_UDINT(NodeHdlCount) * SIZEOF(ST_UAReadListReturnInfo);
        FOR _i := 1 TO NodeHdlCount DO
            IF _at + cbData[_i] > cbDataTotal THEN _r := -16#705; EXIT; END_IF
            _one := __FS_UA('read', ConnectionHdl, NodeHdls[_i], stNodeAddInfo[_i], pVariable, cbData[_i], _at);
            _info.nErrorID := 0; _info.cbData_R := 0; _info.nTimeStamp := F_GetSystemTime();
            IF _one < 0 THEN
                _info.nErrorID := LINT_TO_UDINT(-_one);
                IF _one = -16#E4DD0112 THEN _r := _one; EXIT; END_IF
            ELSE
                _info.cbData_R := LINT_TO_UDINT(_one);
            END_IF
            MEMCPY(pVariable + (_i - 1) * SIZEOF(ST_UAReadListReturnInfo), ADR(_info), SIZEOF(_info));
            _at := _at + cbData[_i];
        END_FOR
        IF _r = 0 THEN _r := UDINT_TO_LINT(_at); END_IF
    END_IF`,
  finish: 'cbData_R := LINT_TO_UDINT(_r);',
})}${ua({
  name: 'UA_MethodGetHandle',
  inputs: `    ConnectionHdl : DWORD;
    ObjectNodeID : ST_UANodeID;
    MethodNodeID : ST_UANodeID;`,
  before: '    MethodHdl : DWORD;',
  start: `MethodHdl := 0;
    _r := __FS_UA('method', ConnectionHdl, ObjectNodeID, MethodNodeID);`,
  finish: 'MethodHdl := LINT_TO_UDINT(_r);',
})}${ua({
  name: 'UA_MethodReleaseHandle',
  inputs: `    ConnectionHdl : DWORD;
    MethodHdl : DWORD;`,
  start: `_r := __FS_UA('methodRelease', ConnectionHdl, MethodHdl);`,
})}${ua({
  // The inputs come as their descriptions and their bytes, one after the other. The outputs go to one
  // piece of memory: how many, four bytes left free, a description for each, then the values without gaps.
  name: 'UA_MethodCall',
  inputs: `    ConnectionHdl : DWORD;
    MethodHdl : DWORD;
    nNumberOfInputArguments : UDINT;
    pInputArgInfo : POINTER TO ST_UAMethodArgInfo;
    cbInputArgInfo : UDINT;
    pInputArgData : PVOID;
    cbInputArgData : UDINT;
    pInputWriteData : PVOID;
    cbInputWriteData : UDINT;
    nNumberOfOutputArguments : UDINT;
    pOutputArgInfo : POINTER TO ST_UAMethodArgInfo;
    cbOutputArgInfo : UDINT;
    pOutputArgInfoAndData : PVOID;
    cbOutputArgInfoAndData : UDINT;`,
  before: '    cbRead_R : UDINT;',
  start: `cbRead_R := 0;
    _r := __FS_UA('call', ConnectionHdl, MethodHdl, nNumberOfInputArguments, pInputArgInfo, cbInputArgInfo, pInputArgData, cbInputArgData,
                  nNumberOfOutputArguments, pOutputArgInfo, cbOutputArgInfo, pOutputArgInfoAndData, cbOutputArgInfoAndData);`,
  finish: 'cbRead_R := LINT_TO_UDINT(_r);',
})}${ua({
  // What lies under a node, into ReferenceDescriptions. When there is more than fits,
  // ContinuationPointOut is not 0: give it as ContinuationPointIn for the next part.
  name: 'UA_Browse',
  inputs: `    ConnectionHdl : DWORD;
    BrowseDescription : ST_UABrowseDescription;
    ContinuationPointIn : DWORD;`,
  inout: '    ReferenceDescriptions : ARRAY[*] OF ST_UAReferenceDescription;',
  after: `    ContinuationPointOut : DWORD;
    cbBrowseResultCount : UDINT;`,
  vars: '    {attribute \'hide\'} _n : LINT;',
  start: `ContinuationPointOut := 0;
    cbBrowseResultCount := 0;
    _r := __FS_UA('browse', ConnectionHdl, BrowseDescription, ReferenceDescriptions, ContinuationPointIn);`,
  finish: `_n := _r MOD 1099511627776;
        cbBrowseResultCount := LINT_TO_UDINT(_n);
        IF _r >= 1099511627776 THEN ContinuationPointOut := ContinuationPointIn + LINT_TO_UDINT(_n); END_IF`,
})}${ua({
  // Hands values with their times to the server's history of a node.
  name: 'UA_HistoryUpdate',
  inputs: `    ConnectionHdl : DWORD;
    NodeHdl : DWORD;
    PerformInsert : BOOL;
    PerformReplace : BOOL;
    DataValueCount : UINT;`,
  inout: `    DataValues : ARRAY[*] OF UAHADataValue;
    ValueErrorIDs : ARRAY[*] OF DWORD;`,
  start: `_r := __FS_UA('history', ConnectionHdl, NodeHdl, PerformInsert, PerformReplace, DataValueCount, DataValues, ValueErrorIDs);`,
})}`
