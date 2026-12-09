// FirstScan's own version of the socket blocks in Beckhoff's Tc2_TcpIp library (TF6310):
// TCP clients and servers, UDP, and the helper blocks that keep a connection up. They have
// the inputs and outputs Beckhoff documents. No Beckhoff code is used.
//
// There is no real network. Every PLC has a small network of its own (a Net): a listener
// on a port, a connection to it, a UDP socket on a port. Host names are not looked at; a
// port is the address. A client and a server in the same program reach each other, two
// PLCs can be given the same Net (see PlcOptions.net), and whoever runs the PLC can play
// the other side through Plc.net.

import { reach, readAt, writeAt } from '../bytes'
import type { Compiler } from '../compiler'
import { Ref, T, strType, type Frame } from '../types'
import { fn, type NativeDef } from './natives'

// what the blocks report in nErrId
const NO_MORE = 0x8001, NOT_FOUND = 0x8002, EXISTS = 0x8003, NOT_CONNECTED = 0x8004, NOT_LISTENING = 0x8005
const WSA = 0x80070000, CONNREFUSED = WSA + 10061, CONNRESET = WSA + 10054, MSGSIZE = WSA + 10040
const MAX_SOCKETS = 256
const MAX_UDP = 8192          // TCPADS_MAXUDP_BUFFSIZE as the library ships it
// TLS
const TLS_INVALID_STATE = 0x8080, TLS_VERIFY_FAIL = 0x8087, TLS_HANDSHAKE_FAIL = 0x8089

/** What was set on a socket made for TLS. No certificate file is read: only that something was given, and the shared secret. */
interface Tls { listener: boolean; identity: string; key: number[] | null; ca: boolean; cert: boolean; noPeerCert: boolean }

interface Datagram { bytes: number[]; host: string; port: number }
interface Sock {
  handle: number
  kind: 'tcp' | 'listener' | 'udp' | 'new'      // new: made for TLS, neither connected nor listening yet
  owner: object
  tls?: Tls
  open: boolean
  localHost: string; localPort: number
  remoteHost: string; remotePort: number
  peer: Sock | null
  rx: number[]              // bytes that have arrived on a connection
  pending: Sock[]           // a listener's connections nobody has accepted yet
  datagrams: Datagram[]     // what has arrived on a UDP socket
  groups: Set<string>
}

/** How the host's side of a TLS connection is set up: a shared secret, or else certificates (which are taken as good). */
export interface HostTls { identity?: string; key?: string | number[] }

/** What stops a TLS connection between a client and a listener; 0 when nothing does. */
function handshake(client: Tls, server: Tls | undefined, noServerCheck: boolean): number {
  if (!server) return TLS_HANDSHAKE_FAIL                    // the other side does not speak TLS
  if (client.key || server.key) {
    // a shared secret: the same bytes under the same name on both sides
    const same = !!client.key && !!server.key && client.identity === server.identity && client.key.join() === server.key.join()
    return same ? 0 : TLS_HANDSHAKE_FAIL
  }
  if (!server.cert) return TLS_HANDSHAKE_FAIL               // a server needs a certificate
  if (!noServerCheck && !client.ca) return TLS_VERIFY_FAIL  // nothing to check the server's certificate against
  if (!server.noPeerCert && !client.cert) return TLS_VERIFY_FAIL    // the server asks for a certificate and the client has none
  return 0
}

/** The other side of a connection, for whoever runs the PLC. */
export class HostConnection {
  constructor(private net: Net, private sock: Sock) {}
  /** Still connected? */
  get open() { return this.sock.open && !!this.sock.peer?.open }
  send(data: string | number[]) { this.net.send(this.sock.handle, typeof data === 'string' ? [...data].map(ch => ch.charCodeAt(0) & 0xff) : data) }
  /** Everything that has arrived since the last read. */
  read(): number[] { return this.sock.rx.splice(0) }
  readText(): string { return String.fromCharCode(...this.read()) }
  close() { this.net.close(this.sock.handle) }
}

/** A network: everything on it shares one set of ports. */
export class Net {
  private socks = new Map<number, Sock>()
  private next = 1
  private host = {}        // the owner of what the host opens

  private make(kind: Sock['kind'], owner: object, localPort: number, localHost = '127.0.0.1'): Sock | null {
    if (this.socks.size >= MAX_SOCKETS) return null
    const s: Sock = { handle: this.next++, kind, owner, open: true, localHost: localHost || '127.0.0.1', localPort, remoteHost: '', remotePort: 0, peer: null, rx: [], pending: [], datagrams: [], groups: new Set() }
    this.socks.set(s.handle, s)
    return s
  }
  get(handle: number): Sock | undefined { const s = this.socks.get(handle); return s?.open ? s : undefined }
  private bound(kind: Sock['kind'], port: number): Sock | undefined { for (const s of this.socks.values()) if (s.open && s.kind === kind && s.localPort === port) return s }
  private freePort(): number { let p = 49152; const used = new Set([...this.socks.values()].filter(s => s.open).map(s => s.localPort)); while (used.has(p)) p++; return p }

  /** Results are a handle or a count; an error is its number, negative. */
  listen(owner: object, host: string, port: number): number {
    if (this.bound('listener', port)) return -EXISTS
    return this.make('listener', owner, port, host)?.handle ?? -NO_MORE
  }
  connect(owner: object, host: string, port: number): number {
    const l = this.bound('listener', port)
    if (!l) return -CONNREFUSED
    if (l.tls) return -CONNRESET          // the listener speaks TLS and this client does not
    const c = this.make('tcp', owner, this.freePort()), s = this.make('tcp', l.owner, port, l.localHost)
    if (!c || !s) { if (c) this.socks.delete(c.handle); return -NO_MORE }
    c.peer = s; s.peer = c
    c.remoteHost = host || l.localHost; c.remotePort = port
    s.remoteHost = c.localHost; s.remotePort = c.localPort
    l.pending.push(s)
    return c.handle
  }
  // ── TLS ──
  // Nothing is encrypted here and no certificate file is read. What is kept is what decides whether
  // two sides can talk at all: both must use TLS, a shared secret must be the same on both sides,
  // and with certificates each side must have been given what the other asks for.

  /** A socket that will be a TLS client or a TLS listener once it has its certificates or its shared secret. */
  tlsCreate(owner: object, listener: boolean): number {
    const s = this.make('new', owner, 0)
    if (!s) return -NO_MORE
    s.tls = { listener, identity: '', key: null, ca: false, cert: false, noPeerCert: false }
    return s.handle
  }
  /** One setting of such a socket. Only before it connects or listens. */
  tlsSet(handle: number, what: 'ca' | 'crl' | 'cert' | 'psk', identity = '', key: number[] = []): number {
    const s = this.get(handle)
    if (!s?.tls) return -NOT_FOUND
    if (s.kind !== 'new') return -TLS_INVALID_STATE
    if (what === 'ca') s.tls.ca = true
    else if (what === 'cert') s.tls.cert = true
    else if (what === 'psk') { s.tls.identity = identity; s.tls.key = [...key] }
    return 0
  }
  tlsListen(handle: number, host: string, port: number, noClientCert: boolean): number {
    const s = this.get(handle)
    if (!s?.tls || s.kind !== 'new') return -NOT_FOUND
    if (this.bound('listener', port)) return -EXISTS
    s.kind = 'listener'; s.localPort = port; s.localHost = host || '127.0.0.1'; s.tls.noPeerCert = noClientCert
    return s.handle
  }
  tlsConnect(handle: number, host: string, port: number, noServerCheck: boolean): number {
    const c = this.get(handle)
    if (!c?.tls || c.kind !== 'new') return -NOT_FOUND
    const l = this.bound('listener', port)
    if (!l) return -CONNREFUSED
    const stopped = handshake(c.tls, l.tls, noServerCheck)
    if (stopped) return -stopped
    const s = this.make('tcp', l.owner, port, l.localHost)
    if (!s) return -NO_MORE
    c.kind = 'tcp'; c.localPort = this.freePort()
    c.peer = s; s.peer = c
    c.remoteHost = host || l.localHost; c.remotePort = port
    s.remoteHost = c.localHost; s.remotePort = c.localPort
    l.pending.push(s)
    return c.handle
  }

  /** The next connection a listener has waiting: its handle, 0 when there is none. */
  accept(listener: number): number {
    const l = this.get(listener)
    if (!l || l.kind !== 'listener') return -NOT_LISTENING
    for (;;) { const s = l.pending.shift(); if (!s) return 0; if (s.open) return s.handle }
  }
  send(handle: number, bytes: number[]): number {
    const s = this.get(handle)
    if (!s || s.kind !== 'tcp') return -NOT_FOUND
    if (!s.peer?.open) return -NOT_CONNECTED
    s.peer.rx.push(...bytes)
    return bytes.length
  }
  /** Up to `max` bytes that have arrived. Nothing waiting is 0; a connection the other side closed is an error. */
  receive(handle: number, max: number): number[] | number {
    const s = this.get(handle)
    if (!s || s.kind !== 'tcp') return -NOT_FOUND
    if (s.rx.length) return s.rx.splice(0, Math.max(0, max))
    return s.peer?.open ? [] : -NOT_CONNECTED
  }
  connected(handle: number): boolean { const s = this.get(handle); return !!s && s.kind === 'tcp' && !!s.peer?.open }
  close(handle: number): number {
    const s = this.socks.get(handle)
    if (!s?.open) return -NOT_FOUND
    s.open = false
    for (const p of s.pending) p.open = false
    this.socks.delete(handle)
    return 0
  }
  closeAll(owner: object) { for (const s of [...this.socks.values()]) if (s.owner === owner) this.close(s.handle) }
  /** After an online change the sockets belong to the new program. */
  reown(from: object, to: object) { for (const s of this.socks.values()) if (s.owner === from) s.owner = to }

  udpCreate(owner: object, host: string, port: number): number {
    if (port && this.bound('udp', port)) return -EXISTS
    return this.make('udp', owner, port || this.freePort(), host)?.handle ?? -NO_MORE
  }
  udpSend(handle: number, host: string, port: number, bytes: number[]): number {
    const s = this.get(handle)
    if (!s || s.kind !== 'udp') return -NOT_FOUND
    if (bytes.length > MAX_UDP) return -MSGSIZE
    const from = { bytes: [...bytes], host: s.localHost, port: s.localPort }
    // a group address reaches every socket on that port that joined the group; any other address is just the port
    const group = /^2(2[4-9]|3\d)\./.test(host)
    for (const t of this.socks.values()) if (t.open && t.kind === 'udp' && t.localPort === port && (group ? t.groups.has(host) : true)) t.datagrams.push({ ...from, bytes: [...bytes] })
    return bytes.length
  }
  udpReceive(handle: number): Datagram | number {
    const s = this.get(handle)
    if (!s || s.kind !== 'udp') return -NOT_FOUND
    return s.datagrams.shift() ?? 0
  }
  group(handle: number, addr: string, join: boolean): number {
    const s = this.get(handle)
    if (!s || s.kind !== 'udp') return -NOT_FOUND
    if (join) s.groups.add(addr); else s.groups.delete(addr)
    return 0
  }

  // ── for whoever runs the PLC ──

  /** A TLS socket of the host's, set up the way `tls` says. */
  private hostTls(listener: boolean, tls: HostTls): number {
    const h = this.tlsCreate(this.host, listener)
    if (h < 0) return h
    if (tls.key !== undefined) this.tlsSet(h, 'psk', tls.identity ?? '', typeof tls.key === 'string' ? [...tls.key].map(ch => ch.charCodeAt(0) & 0xff) : tls.key)
    else { this.tlsSet(h, 'ca'); this.tlsSet(h, 'cert') }
    return h
  }
  /**
   * Connect to a port the PLC listens on. Null when nothing listens there, or when the two sides
   * do not get through the TLS handshake. Give `tls` to connect to a TLS listener.
   */
  hostConnect(port: number, tls?: HostTls): HostConnection | null {
    let h: number
    if (tls) { const made = this.hostTls(false, tls); h = this.tlsConnect(made, '127.0.0.1', port, false); if (h < 0) this.close(made) }
    else h = this.connect(this.host, '127.0.0.1', port)
    return h > 0 ? new HostConnection(this, this.socks.get(h)!) : null
  }
  /** Listen on a port for the PLC to connect to. `accept` gives the connections that have come in. */
  hostListen(port: number, tls?: HostTls): { accept: () => HostConnection | null; close: () => void } | null {
    let h: number
    if (tls) { const made = this.hostTls(true, tls); h = this.tlsListen(made, '127.0.0.1', port, false); if (h < 0) this.close(made) }
    else h = this.listen(this.host, '127.0.0.1', port)
    if (h < 0) return null
    return {
      accept: () => { const c = this.accept(h); return c > 0 ? new HostConnection(this, this.socks.get(c)!) : null },
      close: () => { this.close(h) },
    }
  }
  /** A UDP socket of the host's. */
  hostUdp(port: number): { sendTo: (port: number, data: string | number[]) => void; read: () => Datagram[]; close: () => void } | null {
    const h = this.udpCreate(this.host, '127.0.0.1', port)
    if (h < 0) return null
    return {
      sendTo: (to, data) => { this.udpSend(h, '127.0.0.1', to, typeof data === 'string' ? [...data].map(ch => ch.charCodeAt(0) & 0xff) : data) },
      read: () => this.socks.get(h)?.datagrams.splice(0) ?? [],
      close: () => { this.close(h) },
    }
  }
}

const nets = new WeakMap<object, Net>()
export function netOf(c: object): Net {
  let n = nets.get(c)
  if (!n) { n = new Net(); nets.set(c, n) }
  return n
}
export function useNet(c: object, net: Net) { nets.set(c, net) }

const quiet = (): never => { throw new Error('net') }

function op(_fr: Frame, c: Compiler, what: string, a: any, b: any, x: any): any {
  const net = netOf(c)
  switch (what) {
    case 'connect': return net.connect(c, String(a), Number(b))
    case 'listen': return net.listen(c, String(a), Number(b))
    case 'accept': return net.accept(Number(a))
    case 'close': return net.close(Number(a))
    case 'closeAll': net.closeAll(c); return 0
    case 'connected': return net.connected(Number(a)) ? 1 : 0
    // a = handle, b = pointer, x = number of bytes
    case 'send': {
      let bytes: number[]
      try { bytes = readAt(b, Math.min(Math.max(0, Number(x)), reach(b)), quiet) } catch { bytes = [] }
      return net.send(Number(a), bytes)
    }
    case 'receive': {
      const room = Math.min(Math.max(0, Number(x)), reach(b))
      const got = net.receive(Number(a), room)
      if (typeof got === 'number') return got
      try { writeAt(b, got, quiet) } catch { return -NOT_FOUND }
      return got.length
    }
    case 'udpCreate': return net.udpCreate(c, String(a), Number(b))
    case 'join': return net.group(Number(a), String(b), true)
    case 'leave': return net.group(Number(a), String(b), false)
    // a socket's own details: a = handle
    case 'localPort': return net.get(Number(a))?.localPort ?? 0
    case 'remotePort': return net.get(Number(a))?.remotePort ?? 0
    case 'localHost': return net.get(Number(a))?.localHost ?? ''
    case 'remoteHost': return net.get(Number(a))?.remoteHost ?? ''
  }
  return 0
}

/** UDP needs more values than fit one call's result, so the last datagram's sender waits here to be asked for. */
const lastFrom = new WeakMap<object, { host: string; port: number }>()

export const NET_NATIVES: Record<string, NativeDef> = {
  __fs_net: fn('__FS_NET', ['op', 'a', 'b', 'c'], 'sxxx', T.LINT, (fr, c, what, a, b, x) => Number(op(fr, c, what, a, b, x)) || 0, 1),
  __fs_net_s: fn('__FS_NET_S', ['op', 'a'], 'sx', strType(15), (fr, c, what, a) => String(op(fr, c, what, a, 0, 0)), 1),
  // handle, host, port, pointer, number of bytes
  __fs_net_sendto: fn('__FS_NET_SENDTO', ['h', 'host', 'port', 'p', 'n'], 'isipi', T.LINT, (_fr, c, h: number, host: string, port: number, p: any, n: number) => {
    let bytes: number[]
    try { bytes = readAt(p, Math.min(Math.max(0, n), reach(p)), quiet) } catch { bytes = [] }
    return netOf(c).udpSend(h, host, port, bytes)
  }),
  // handle, pointer, room in bytes
  __fs_net_recvfrom: fn('__FS_NET_RECVFROM', ['h', 'p', 'n'], 'ipi', T.LINT, (fr, c, h: number, p: any, n: number) => {
    const d = netOf(c).udpReceive(h)
    if (typeof d === 'number') return d
    if (d.bytes.length > Math.min(n, reach(p))) return -MSGSIZE
    try { writeAt(p, d.bytes, quiet) } catch { return -MSGSIZE }
    lastFrom.set(fr.self, { host: d.host, port: d.port })
    return d.bytes.length
  }),
  // TLS: what = create | ca | crl | cert | psk | connect | listen. h = handle, s = host or identity, n = port or key length, p = key
  __fs_net_tls: fn('__FS_NET_TLS', ['op', 'h', 's', 'n', 'p', 'flag'], 'sisipb', T.LINT, (_fr, c, what: string, h: number, s: string, n: number, p: any, flag: boolean) => {
    const net = netOf(c)
    switch (what) {
      case 'create': return net.tlsCreate(c, flag)
      case 'ca': case 'crl': case 'cert': return net.tlsSet(h, what)
      case 'psk': {
        let key: number[]
        try { key = readAt(p, Math.min(Math.max(0, n), reach(p)), quiet) } catch { key = [] }
        return net.tlsSet(h, 'psk', s, key)
      }
      case 'connect': return net.tlsConnect(h, s, n, flag)
      case 'listen': return net.tlsListen(h, s, n, flag)
    }
    return 0
  }),
  __fs_net_fromhost: fn('__FS_NET_FROMHOST', [], '', strType(15), fr => lastFrom.get(fr.self)?.host ?? ''),
  __fs_net_fromport: fn('__FS_NET_FROMPORT', [], '', T.UDINT, fr => lastFrom.get(fr.self)?.port ?? 0),
}

void Ref

// ───────── the Structured Text ─────────

const COMMON_IN = (timeout = 'T#5S') => `    bExecute : BOOL;            // a rising edge starts it
    tTimeout : TIME := ${timeout};`
const COMMON_OUT = `    bBusy : BOOL;
    bError : BOOL;
    nErrId : UDINT;`

/** A block that does one thing on a rising edge of bExecute and has the answer on the next call. */
function block(o: { name: string; inputs: string; inout?: string; outputs?: string; vars?: string; start: string; finish?: string; timeout?: string }): string {
  return `
FUNCTION_BLOCK ${o.name}
VAR_INPUT
    sSrvNetId : T_AmsNetId := '';
${o.inputs}
${COMMON_IN(o.timeout)}
END_VAR${o.inout ? `\nVAR_IN_OUT\n${o.inout}\nEND_VAR` : ''}
VAR_OUTPUT
${COMMON_OUT}${o.outputs ? '\n' + o.outputs : ''}
END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _r : LINT;
${o.vars ?? ''}
END_VAR
IF bBusy THEN
    bBusy := FALSE;
    IF _r < 0 THEN
        bError := TRUE;
        nErrId := LINT_TO_UDINT(-_r);
    ELSE
        ${o.finish ?? 'nErrId := 0;'}
    END_IF
ELSIF bExecute AND NOT _last THEN
    bBusy := TRUE;
    bError := FALSE;
    nErrId := 0;
    ${o.start}
END_IF
_last := bExecute;
END_FUNCTION_BLOCK
`
}

export const TCPIP_LIB = `
TYPE ST_SockAddr :
STRUCT
    nPort : UDINT;
    sAddr : STRING(15);
END_STRUCT
END_TYPE

TYPE T_HSOCKET :
STRUCT
    handle : UDINT;             // 0 means: no socket
    localAddr : ST_SockAddr;
    remoteAddr : ST_SockAddr;
END_STRUCT
END_TYPE

TYPE ST_TlsConnectFlags :
STRUCT
    bNoServerCertCheck : BOOL;
    bIgnoreCnMismatch : BOOL;
END_STRUCT
END_TYPE

TYPE ST_TlsListenFlags :
STRUCT
    bNoClientCert : BOOL;
END_STRUCT
END_TYPE

TYPE E_SocketAcceptMode : (eACCEPT_ALL, eACCEPT_SEL_HOST, eACCEPT_SEL_PORT, eACCEPT_SEL_HOST_PORT); END_TYPE
TYPE E_SocketConnectionState : (eSOCKET_DISCONNECTED, eSOCKET_CONNECTED, eSOCKET_SUSPENDED); END_TYPE
TYPE E_SocketConnectionlessState : (eSOCKET_CLOSED, eSOCKET_CREATED, eSOCKET_TRANSIENT); END_TYPE

// A server: where it listens. F_CreateServerHnd fills it in.
TYPE T_HSERVER :
STRUCT
    {attribute 'hide'} sLocalHost : STRING(15);
    {attribute 'hide'} nLocalPort : UDINT;
    {attribute 'hide'} nMode : DWORD;
    {attribute 'hide'} bEnable : BOOL;
    {attribute 'hide'} hListener : UDINT;
END_STRUCT
END_TYPE

VAR_GLOBAL CONSTANT
    LISTEN_MODE_CLOSEALL : DWORD := 16#00000001;
    LISTEN_MODE_USEOPENED : DWORD := 16#00000002;
    CONNECT_MODE_ENABLEDBG : DWORD := 16#80000000;
    TCPADS_MAXUDP_BUFFSIZE : UDINT := 16#2000;
    TCPADS_TLS_HOSTNAME_SIZE : UDINT := 255;
    TCPADS_TLS_CERTIFICATE_PATH_SIZE : UDINT := 255;
    TCPADS_TLS_KEY_PASSWORD_SIZE : UDINT := 255;
    TCPADS_TLS_PSK_IDENTITY_SIZE : UDINT := 255;
    TCPADS_TLS_MAX_PSK_KEY_SIZE : UDINT := 128;
    DEFAULT_TLSCONNECTFLAGS : ST_TlsConnectFlags := (bNoServerCertCheck := FALSE, bIgnoreCnMismatch := FALSE);
    DEFAULT_TLSLISTENFLAGS : ST_TlsListenFlags := (bNoClientCert := FALSE);
    TCPADSERROR_TLS_INVALID_STATE : UDINT := 16#8080;
    TCPADSERROR_TLS_CA_NOTFOUND : UDINT := 16#8081;
    TCPADSERROR_TLS_CERT_NOTFOUND : UDINT := 16#8082;
    TCPADSERROR_TLS_KEY_NOTFOUND : UDINT := 16#8083;
    TCPADSERROR_TLS_CA_INVALID : UDINT := 16#8084;
    TCPADSERROR_TLS_CERT_INVALID : UDINT := 16#8085;
    TCPADSERROR_TLS_KEY_INVALID : UDINT := 16#8086;
    TCPADSERROR_TLS_VERIFY_FAIL : UDINT := 16#8087;
    TCPADSERROR_TLS_SETUP : UDINT := 16#8088;
    TCPADSERROR_TLS_HANDSHAKE_FAIL : UDINT := 16#8089;
    TCPADSERROR_TLS_CIPHER_INVALID : UDINT := 16#808A;
    TCPADSERROR_TLS_VERSION_INVALID : UDINT := 16#808B;
    TCPADSERROR_NOMOREENTRIES : UDINT := 16#8001;
    TCPADSERROR_NOTFOUND : UDINT := 16#8002;
    TCPADSERROR_ALREADYEXISTS : UDINT := 16#8003;
    TCPADSERROR_NOTCONNECTED : UDINT := 16#8004;
    TCPADSERROR_NOTLISTENING : UDINT := 16#8005;
    TCPADSERROR_HOST_NOT_FOUND : UDINT := 16#8006;
END_VAR

FUNCTION __FS_HSOCKET : T_HSOCKET
VAR_INPUT
    h : UDINT;
END_VAR
__FS_HSOCKET.handle := h;
__FS_HSOCKET.localAddr.nPort := LINT_TO_UDINT(__FS_NET('localPort', h));
__FS_HSOCKET.localAddr.sAddr := __FS_NET_S('localHost', h);
__FS_HSOCKET.remoteAddr.nPort := LINT_TO_UDINT(__FS_NET('remotePort', h));
__FS_HSOCKET.remoteAddr.sAddr := __FS_NET_S('remoteHost', h);
END_FUNCTION

FUNCTION __FS_SOCKTEXT : STRING
VAR_INPUT
    hSocket : T_HSOCKET;
    bLocal : BOOL;
    bRemote : BOOL;
END_VAR
__FS_SOCKTEXT := CONCAT('Handle:0x', DWORD_TO_HEXSTR(hSocket.handle, 1, FALSE));
IF bLocal THEN
    __FS_SOCKTEXT := CONCAT(CONCAT(CONCAT(CONCAT(__FS_SOCKTEXT, ' Local:'), hSocket.localAddr.sAddr), ':'), UDINT_TO_STRING(hSocket.localAddr.nPort));
END_IF
IF bRemote THEN
    __FS_SOCKTEXT := CONCAT(CONCAT(CONCAT(CONCAT(__FS_SOCKTEXT, ' Remote:'), hSocket.remoteAddr.sAddr), ':'), UDINT_TO_STRING(hSocket.remoteAddr.nPort));
END_IF
END_FUNCTION

FUNCTION HSOCKET_TO_STRING : STRING
VAR_INPUT
    hSocket : T_HSOCKET;
END_VAR
HSOCKET_TO_STRING := __FS_SOCKTEXT(hSocket, TRUE, TRUE);
END_FUNCTION

FUNCTION HSOCKET_TO_STRINGEX : STRING
VAR_INPUT
    hSocket : T_HSOCKET;
    bLocal : BOOL;
    bRemote : BOOL;
END_VAR
HSOCKET_TO_STRINGEX := __FS_SOCKTEXT(hSocket, bLocal, bRemote);
END_FUNCTION

FUNCTION SOCKETADDR_TO_STRING : STRING
VAR_INPUT
    stSockAddr : ST_SockAddr;
END_VAR
SOCKETADDR_TO_STRING := CONCAT(CONCAT(stSockAddr.sAddr, ':'), UDINT_TO_STRING(stSockAddr.nPort));
END_FUNCTION

FUNCTION F_CreateServerHnd : BOOL
VAR_IN_OUT
    hServer : T_HSERVER;
END_VAR
VAR_INPUT
    sSrvNetID : T_AmsNetID := '';
    sLocalHost : STRING(15) := '';
    nLocalPort : UDINT := 0;
    nMode : DWORD := LISTEN_MODE_CLOSEALL;
    bEnable : BOOL := TRUE;
END_VAR
hServer.sLocalHost := sLocalHost;
hServer.nLocalPort := nLocalPort;
hServer.nMode := nMode;
hServer.bEnable := bEnable;
F_CreateServerHnd := TRUE;
END_FUNCTION
${block({
  name: 'FB_SocketConnect',
  timeout: 'T#45S',
  inputs: `    sRemoteHost : T_IPv4Addr := '';
    nRemotePort : UDINT;`,
  outputs: '    hSocket : T_HSOCKET;',
  start: `_r := __FS_NET('connect', sRemoteHost, nRemotePort);`,
  finish: 'hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r));',
})}${block({
  name: 'FB_SocketClose',
  inputs: '    hSocket : T_HSOCKET;',
  start: `_r := __FS_NET('close', hSocket.handle);`,
})}${block({
  name: 'FB_SocketCloseAll',
  inputs: '',
  start: `_r := __FS_NET('closeAll');`,
})}${block({
  name: 'FB_SocketListen',
  inputs: `    sLocalHost : T_IPv4Addr := '';
    nLocalPort : UDINT;`,
  outputs: '    hListener : T_HSOCKET;',
  start: `_r := __FS_NET('listen', sLocalHost, nLocalPort);`,
  finish: 'hListener := __FS_HSOCKET(LINT_TO_UDINT(_r));',
})}${block({
  name: 'FB_SocketAccept',
  inputs: '    hListener : T_HSOCKET;',
  outputs: `    bAccepted : BOOL;           // a connection came in; its socket is in hSocket
    hSocket : T_HSOCKET;`,
  start: `bAccepted := FALSE;
    _r := __FS_NET('accept', hListener.handle);`,
  finish: `bAccepted := _r > 0;
        IF bAccepted THEN hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r)); END_IF`,
})}${block({
  name: 'FB_SocketSend',
  inputs: `    hSocket : T_HSOCKET;
    cbLen : UDINT;
    pSrc : POINTER TO BYTE;`,
  start: `_r := __FS_NET('send', hSocket.handle, pSrc, cbLen);`,
})}${block({
  name: 'FB_SocketReceive',
  inputs: `    hSocket : T_HSOCKET;
    cbLen : UDINT;              // the room in the buffer
    pDest : POINTER TO BYTE;`,
  outputs: '    nRecBytes : UDINT;          // 0 when nothing has arrived',
  start: `nRecBytes := 0;
    _r := __FS_NET('receive', hSocket.handle, pDest, cbLen);`,
  finish: 'nRecBytes := LINT_TO_UDINT(_r);',
})}${block({
  name: 'FB_SocketUdpCreate',
  inputs: `    sLocalHost : T_IPv4Addr := '';
    nLocalPort : UDINT;`,
  outputs: '    hSocket : T_HSOCKET;',
  start: `_r := __FS_NET('udpCreate', sLocalHost, nLocalPort);`,
  finish: 'hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r));',
})}${block({
  name: 'FB_SocketUdpSendTo',
  inputs: `    hSocket : T_HSOCKET;
    sRemoteHost : T_IPv4Addr;
    nRemotePort : UDINT;
    cbLen : UDINT;
    pSrc : POINTER TO BYTE;`,
  start: `_r := __FS_NET_SENDTO(hSocket.handle, sRemoteHost, nRemotePort, pSrc, cbLen);`,
})}${block({
  name: 'FB_SocketUdpReceiveFrom',
  inputs: `    hSocket : T_HSOCKET;
    cbLen : UDINT;
    pDest : POINTER TO BYTE;`,
  outputs: `    sRemoteHost : T_IPv4Addr := '';
    nRemotePort : UDINT;
    nRecBytes : UDINT;`,
  vars: `    {attribute 'hide'} _host : T_IPv4Addr;
    {attribute 'hide'} _port : UDINT;`,
  start: `nRecBytes := 0;
    _r := __FS_NET_RECVFROM(hSocket.handle, pDest, cbLen);
    IF _r > 0 THEN _host := __FS_NET_FROMHOST(); _port := __FS_NET_FROMPORT(); END_IF`,
  finish: `nRecBytes := LINT_TO_UDINT(_r);
        IF _r > 0 THEN sRemoteHost := _host; nRemotePort := _port; END_IF`,
})}${block({
  name: 'FB_SocketUdpAddMulticastAddress',
  inputs: `    hSocket : T_HSOCKET;
    sMulticastAddr : STRING(15);`,
  start: `_r := __FS_NET('join', hSocket.handle, sMulticastAddr);`,
})}${block({
  name: 'FB_SocketUdpDropMulticastAddress',
  inputs: `    hSocket : T_HSOCKET;
    sMulticastAddr : STRING(15);`,
  start: `_r := __FS_NET('leave', hSocket.handle, sMulticastAddr);`,
})}
// ───────── TLS ─────────
// Make a socket with FB_TlsSocketCreate, give it certificates or a shared secret, then connect it or
// let it listen. From there the plain blocks send, receive, accept and close.
${block({
  name: 'FB_TlsSocketCreate',
  inputs: '    bListener : BOOL := FALSE;',
  outputs: '    hSocket : T_HSOCKET;',
  start: `_r := __FS_NET_TLS('create', 0, '', 0, 0, bListener);`,
  finish: 'hSocket.handle := LINT_TO_UDINT(_r);',
})}${block({
  name: 'FB_TlsSocketAddCa',
  inputs: `    hSocket : T_HSOCKET;
    sCaPath : STRING(TCPADS_TLS_CERTIFICATE_PATH_SIZE) := '';`,
  start: `IF sCaPath = '' THEN _r := -16#8081; ELSE _r := __FS_NET_TLS('ca', hSocket.handle, '', 0, 0, FALSE); END_IF`,
})}${block({
  name: 'FB_TlsSocketAddCrl',
  inputs: `    hSocket : T_HSOCKET;
    sCrlPath : STRING(TCPADS_TLS_CERTIFICATE_PATH_SIZE) := '';`,
  start: `_r := __FS_NET_TLS('crl', hSocket.handle, '', 0, 0, FALSE);`,
})}${block({
  name: 'FB_TlsSocketSetCert',
  inputs: `    hSocket : T_HSOCKET;
    sCertPath : STRING(TCPADS_TLS_CERTIFICATE_PATH_SIZE) := '';
    sKeyPath : STRING(TCPADS_TLS_CERTIFICATE_PATH_SIZE) := '';
    sKeyPwd : STRING(TCPADS_TLS_KEY_PASSWORD_SIZE) := '';`,
  start: `IF sCertPath = '' THEN _r := -16#8082; ELSIF sKeyPath = '' THEN _r := -16#8083; ELSE _r := __FS_NET_TLS('cert', hSocket.handle, '', 0, 0, FALSE); END_IF`,
})}${block({
  name: 'FB_TlsSocketSetPsk',
  inputs: `    hSocket : T_HSOCKET;
    sIdentity : STRING(TCPADS_TLS_PSK_IDENTITY_SIZE) := '';
    pskKey : PVOID := 0;
    pskKeyLen : UDINT := 0;`,
  start: `IF pskKey = 0 OR pskKeyLen = 0 OR pskKeyLen > TCPADS_TLS_MAX_PSK_KEY_SIZE THEN _r := -16#8088; ELSE _r := __FS_NET_TLS('psk', hSocket.handle, sIdentity, pskKeyLen, pskKey, FALSE); END_IF`,
})}${block({
  name: 'FB_TlsSocketConnect',
  timeout: 'T#45S',
  inputs: `    sRemoteHost : STRING(TCPADS_TLS_HOSTNAME_SIZE) := '';
    nRemotePort : UDINT := 0;
    flags : ST_TlsConnectFlags := DEFAULT_TLSCONNECTFLAGS;`,
  inout: '    hSocket : T_HSOCKET;',
  vars: '    {attribute \'hide\'} _h : UDINT;',
  start: `_h := hSocket.handle;
    _r := __FS_NET_TLS('connect', _h, sRemoteHost, nRemotePort, 0, flags.bNoServerCertCheck);`,
  finish: 'hSocket := __FS_HSOCKET(_h);',
})}${block({
  name: 'FB_TlsSocketListen',
  inputs: `    sLocalHost : T_IPv4Addr := '';
    nLocalPort : UDINT := 0;
    flags : ST_TlsListenFlags := DEFAULT_TLSLISTENFLAGS;`,
  inout: '    hListener : T_HSOCKET;',
  vars: '    {attribute \'hide\'} _h : UDINT;',
  start: `_h := hListener.handle;
    _r := __FS_NET_TLS('listen', _h, sLocalHost, nLocalPort, 0, flags.bNoClientCert);`,
  finish: 'hListener := __FS_HSOCKET(_h);',
})}
// Keeps a connection to a server: connects while bEnable is TRUE, tries again every
// tReconnect when it fails or is lost, and closes when bEnable drops.
FUNCTION_BLOCK FB_ClientServerConnection
VAR_INPUT
    sSrvNetID : T_AmsNetID := '';
    nMode : DWORD := 0;
    sRemoteHost : T_IPv4Addr := '';
    nRemotePort : UDINT;
    bEnable : BOOL;
    tReconnect : TIME := T#45S;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrId : UDINT;
    hSocket : T_HSOCKET;
    eState : E_SocketConnectionState := eSOCKET_DISCONNECTED;
END_VAR
VAR
    {attribute 'hide'} _r : LINT;
    {attribute 'hide'} _tried : BOOL;
    {attribute 'hide'} _wait : TON;
END_VAR
bBusy := FALSE;
IF bEnable THEN
    IF eState = eSOCKET_CONNECTED THEN
        IF __FS_NET('connected', hSocket.handle) = 0 THEN
            // the other side has gone
            __FS_NET('close', hSocket.handle);
            hSocket.handle := 0;
            eState := eSOCKET_DISCONNECTED;
            _tried := TRUE;
            _wait(IN := FALSE);
        END_IF
    ELSE
        _wait(IN := _tried, PT := tReconnect);
        IF NOT _tried OR _wait.Q THEN
            _wait(IN := FALSE);
            _tried := TRUE;
            _r := __FS_NET('connect', sRemoteHost, nRemotePort);
            IF _r > 0 THEN
                hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r));
                eState := eSOCKET_CONNECTED;
                bError := FALSE;
                nErrId := 0;
            ELSE
                bError := TRUE;
                nErrId := LINT_TO_UDINT(-_r);
            END_IF
        ELSE
            bBusy := TRUE;
        END_IF
    END_IF
ELSE
    IF eState <> eSOCKET_DISCONNECTED THEN
        __FS_NET('close', hSocket.handle);
        hSocket.handle := 0;
        eState := eSOCKET_DISCONNECTED;
    END_IF
    _tried := FALSE;
    _wait(IN := FALSE);
    bError := FALSE;
    nErrId := 0;
END_IF
END_FUNCTION_BLOCK

// One connection of a server: listens (through hServer) while bEnable is TRUE and takes the
// next client that connects.
FUNCTION_BLOCK FB_ServerClientConnection
VAR_INPUT
    eMode : E_SocketAcceptMode := eACCEPT_ALL;
    sRemoteHost : T_IPv4Addr := '';
    nRemotePort : UDINT := 0;
    bEnable : BOOL;
    tReconnect : TIME := T#1S;
END_VAR
VAR_IN_OUT
    hServer : T_HSERVER;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrID : UDINT;
    hSocket : T_HSOCKET;
    eState : E_SocketConnectionState := eSOCKET_DISCONNECTED;
END_VAR
VAR
    {attribute 'hide'} _r : LINT;
END_VAR
bBusy := FALSE;
IF bEnable AND hServer.bEnable THEN
    IF hServer.hListener = 0 THEN
        _r := __FS_NET('listen', hServer.sLocalHost, hServer.nLocalPort);
        IF _r > 0 THEN
            hServer.hListener := LINT_TO_UDINT(_r);
            bError := FALSE;
            nErrID := 0;
        ELSE
            bError := TRUE;
            nErrID := LINT_TO_UDINT(-_r);
        END_IF
    END_IF
    IF eState = eSOCKET_CONNECTED THEN
        IF __FS_NET('connected', hSocket.handle) = 0 THEN
            __FS_NET('close', hSocket.handle);
            hSocket.handle := 0;
            eState := eSOCKET_DISCONNECTED;
        END_IF
    ELSIF hServer.hListener <> 0 THEN
        _r := __FS_NET('accept', hServer.hListener);
        IF _r > 0 THEN
            hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r));
            eState := eSOCKET_CONNECTED;
        ELSE
            bBusy := TRUE;
        END_IF
    END_IF
ELSE
    IF eState <> eSOCKET_DISCONNECTED THEN
        __FS_NET('close', hSocket.handle);
        hSocket.handle := 0;
        eState := eSOCKET_DISCONNECTED;
    END_IF
    IF NOT hServer.bEnable AND hServer.hListener <> 0 THEN
        __FS_NET('close', hServer.hListener);
        hServer.hListener := 0;
    END_IF
END_IF
END_FUNCTION_BLOCK

// Keeps a UDP socket open while bEnable is TRUE.
FUNCTION_BLOCK FB_ConnectionlessSocket
VAR_INPUT
    sSrvNetID : T_AmsNetID := '';
    nMode : DWORD := 0;
    sLocalHost : T_IPv4Addr := '';
    nLocalPort : UDINT;
    bEnable : BOOL;
    tReconnect : TIME := T#45S;
END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrId : UDINT;
    hSocket : T_HSOCKET;
    eState : E_SocketConnectionlessState := eSOCKET_CLOSED;
END_VAR
VAR
    {attribute 'hide'} _r : LINT;
END_VAR
bBusy := FALSE;
IF bEnable THEN
    IF eState = eSOCKET_CLOSED AND NOT bError THEN
        _r := __FS_NET('udpCreate', sLocalHost, nLocalPort);
        IF _r > 0 THEN
            hSocket := __FS_HSOCKET(LINT_TO_UDINT(_r));
            eState := eSOCKET_CREATED;
        ELSE
            bError := TRUE;
            nErrId := LINT_TO_UDINT(-_r);
        END_IF
    END_IF
ELSE
    IF eState <> eSOCKET_CLOSED THEN
        __FS_NET('close', hSocket.handle);
        hSocket.handle := 0;
        eState := eSOCKET_CLOSED;
    END_IF
    bError := FALSE;
    nErrId := 0;
END_IF
END_FUNCTION_BLOCK
`
