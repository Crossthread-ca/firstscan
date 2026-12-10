// FirstScan's own version of the MQTT client in Beckhoff's Tc3_IotBase library:
// FB_IotMqttClient, FB_IotMqttMessageQueue and FB_IotMqttMessage, with the inputs, outputs
// and methods Beckhoff documents. No Beckhoff code is used.
//
// There is no network here. Every PLC has a small broker of its own, and every client in
// the PLC connects to it, whatever host name it is given. A program that publishes and
// subscribes therefore works as it does against a real broker, and whoever runs the PLC
// (a test, the playground, the gateway) can listen to the broker and publish to it:
// see Plc.mqtt.

import type { Compiler } from '../compiler'
import { reach, readAt, writeAt } from '../bytes'
import { Ref, T, strType, type Frame, type Obj } from '../types'
import { fn, native, type NativeDef } from './natives'

export interface MqttMessage {
  topic: string
  /** The payload as bytes. */
  payload: number[]
  /** The payload as text, up to its first zero byte. */
  text: string
  qos: number
  retain: boolean
  /** The client id of the PLC block that published it, or "host" when it came from outside the PLC. */
  from: string
  /** What MQTT 5 adds to a message. */
  props?: Mqtt5Props
}

/** The properties MQTT 5 lets a message carry. */
export interface Mqtt5Props {
  contentType?: string
  responseTopic?: string
  correlation?: number[]
  /** Name and value pairs, in the order they were added. */
  user?: [string, string][]
  expiry?: number
  utf8?: boolean
  /** The subscription identifiers of the subscriptions it arrived through. */
  subIds?: number[]
}

interface Sub { filter: string; qos: number; subId?: number; noLocal?: boolean; retainAsPublished?: boolean }
interface Client { id: string; prefix: string; subs: Sub[]; inbox: MqttMessage[]; connected: boolean }

const MAX_RECENT = 200

/** The broker of one PLC. */
export class Broker {
  clients = new Set<Client>()
  retained = new Map<string, MqttMessage>()
  /** The last messages published, oldest first. */
  recent: MqttMessage[] = []
  private listeners = new Set<(m: MqttMessage) => void>()

  /** Called for every message that is published, from the PLC or from the host. Gives a function that stops it. */
  onPublish(cb: (m: MqttMessage) => void): () => void {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  /** Publish from outside the PLC. `props` are MQTT 5 properties for the clients that read them. */
  publish(topic: string, payload: string | number[], opts: { retain?: boolean; qos?: number; props?: Mqtt5Props } = {}) {
    const bytes = typeof payload === 'string' ? [...payload].map(ch => ch.charCodeAt(0) & 0xff) : payload.map(b => b & 0xff)
    this.deliver({ topic, payload: bytes, text: textOf(bytes), qos: opts.qos ?? 0, retain: !!opts.retain, from: 'host', props: opts.props })
  }

  /** `sender` is the client that published it, for subscriptions that do not want their own messages back. */
  deliver(m: MqttMessage, sender?: object) {
    if (m.retain) { if (m.payload.length) this.retained.set(m.topic, m); else this.retained.delete(m.topic) }
    this.recent.push(m)
    if (this.recent.length > MAX_RECENT) this.recent.splice(0, this.recent.length - MAX_RECENT)
    for (const c of this.clients) {
      if (!c.connected) continue
      const subs = c.subs.filter(s => matches(s.filter, m.topic) && !(s.noLocal && c === sender))
      if (!subs.length) continue
      const ids = subs.map(s => s.subId ?? 0).filter(id => id > 0)
      c.inbox.push({
        ...m, qos: Math.min(m.qos, Math.max(...subs.map(s => s.qos))), retain: subs.some(s => s.retainAsPublished) && m.retain,
        props: m.props || ids.length ? { ...m.props, subIds: ids } : undefined,
      })
    }
    for (const cb of this.listeners) cb(m)
  }

  /** Forget the clients and what was retained, as after a cold start. The listeners stay. */
  clear() { this.clients.clear(); this.retained.clear(); this.recent = [] }
}

const brokers = new WeakMap<object, Broker>()
export function brokerOf(c: object): Broker {
  let b = brokers.get(c)
  if (!b) { b = new Broker(); brokers.set(c, b) }
  return b
}
/** Give a PLC a broker that another PLC also uses: then the two can publish to each other. */
export function useBroker(c: object, b: Broker) { brokers.set(c, b) }
/** After an online change the new program talks to the same broker. */
export function moveBroker(from: object, to: object) { const b = brokers.get(from); if (b) brokers.set(to, b) }

const textOf = (bytes: number[]) => { const end = bytes.indexOf(0); return String.fromCharCode(...(end < 0 ? bytes : bytes.slice(0, end))) }

/** Does a topic fit a subscription? "+" stands for one level, "#" for the rest. */
export function matches(filter: string, topic: string): boolean {
  const f = filter.split('/'), t = topic.split('/')
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return i === f.length - 1 && !(i === 0 && topic.startsWith('$'))
    if (i >= t.length) return false
    if (f[i] === '+') { if (i === 0 && topic.startsWith('$')) return false; continue }
    if (f[i] !== t[i]) return false
  }
  return f.length === t.length
}

// ───────── payloads ─────────
// A payload is the bytes at pPayload, in the layout bytes.ts describes. A STRING that
// receives a payload takes it as text, whether or not the sender ended it with a zero byte.

const quiet = (): never => { throw new Error('mqtt') }

/** The n bytes at a pointer, or as many of them as there are. */
function payloadAt(p: any, n: number): number[] {
  try { return readAt(p, Math.min(Math.max(0, n), reach(p)), quiet) } catch { return [] }
}
/** Puts a payload where a pointer points. FALSE when it does not fit. */
function payloadTo(p: any, room: number, bytes: number[], endWithZero: boolean): boolean {
  if (!(p instanceof Ref)) return false
  const all = endWithZero ? [...bytes, 0] : bytes
  if (all.length > room || bytes.length > reach(p)) return false
  if (typeof p.v === 'string') { p.v = textOf(bytes); return true }
  try { writeAt(p, all.slice(0, reach(p)), quiet) } catch { return false }
  return true
}

// ───────── the blocks ─────────

interface Queue { items: MqttMessage[]; overwrite: boolean }
const MAX_QUEUE = 1000
const E_FAIL = -2147467259
const NO_MESSAGE: MqttMessage = { topic: '', payload: [], text: '', qos: 0, retain: false, from: '' }

const client = (self: Obj): Client => native(self, () => ({ id: '', prefix: '', subs: [], inbox: [], connected: false }))
const queue = (self: Obj): Queue => native(self, () => ({ items: [], overwrite: false }))
const message = (self: Obj): { m: MqttMessage } => native(self, () => ({ m: NO_MESSAGE }))

function op(fr: Frame, c: Compiler, what: string, a: any, b: any, x: any, y: any, z: any): any {
  switch (what) {
    // ── the client ── a = connect?, b = client id, x = topic prefix
    case 'execute': {
      const cl = client(fr.self), broker = brokerOf(c)
      cl.id = String(b); cl.prefix = String(x)
      if (a && !cl.connected) { cl.connected = true; broker.clients.add(cl) }
      else if (!a && cl.connected) { cl.connected = false; cl.subs = []; cl.inbox = []; broker.clients.delete(cl) }
      else if (a) broker.clients.add(cl)          // still known after an online change
      return cl.connected ? 1 : 0
    }
    case 'pending': return client(fr.self).inbox.length
    // hands the oldest received message to a queue (a) or keeps it as "the current one" for OnMqttMessage
    case 'next': {
      const cl = client(fr.self), m = cl.inbox.shift()
      if (!m) return 0
      const out = { ...m, topic: cl.prefix && m.topic.startsWith(cl.prefix) ? m.topic.slice(cl.prefix.length) : m.topic }
      if (a && typeof a === 'object') {
        const q = queue(a)
        if (q.items.length >= MAX_QUEUE) { if (!q.overwrite) return 1; q.items.shift() }
        q.items.push(out)
        return 1
      }
      ;(cl as Client & { current?: MqttMessage }).current = out
      return 2
    }
    case 'currentTopic': return (client(fr.self) as Client & { current?: MqttMessage }).current?.topic ?? ''
    case 'currentSize': return (client(fr.self) as Client & { current?: MqttMessage }).current?.payload.length ?? 0
    case 'currentQos': return (client(fr.self) as Client & { current?: MqttMessage }).current?.qos ?? 0
    case 'currentPayload': { const m = (client(fr.self) as Client & { current?: MqttMessage }).current; return new Ref({ v: m ? [...m.payload] : [] }, 'v', { k: 'array', dims: [{ lo: 0, hi: Math.max(0, (m?.payload.length ?? 1) - 1) }], elem: T.BYTE, size: Math.max(1, m?.payload.length ?? 1) }) }
    // a = topic, b = pointer, x = size, y = qos, z = retain
    case 'publish': {
      const cl = client(fr.self)
      if (!cl.connected) return 0
      const bytes = payloadAt(b, Number(x))
      brokerOf(c).deliver({ topic: cl.prefix + String(a), payload: bytes, text: textOf(bytes), qos: Number(y) || 0, retain: !!z, from: cl.id || 'plc' }, cl)
      return 1
    }
    case 'subscribe': {
      const cl = client(fr.self)
      if (!cl.connected) return 0
      const filter = cl.prefix + String(a)
      cl.subs = cl.subs.filter(s => s.filter !== filter)
      cl.subs.push({ filter, qos: Number(b) || 0 })
      for (const m of brokerOf(c).retained.values()) if (matches(filter, m.topic)) cl.inbox.push({ ...m, retain: true })
      return 1
    }
    case 'unsubscribe': {
      const cl = client(fr.self)
      if (!cl.connected) return 0
      const filter = cl.prefix + String(a)
      cl.subs = cl.subs.filter(s => s.filter !== filter)
      return 1
    }
    // ── the queue ──
    case 'queued': return queue(fr.self).items.length
    case 'getOverwrite': return queue(fr.self).overwrite ? 1 : 0
    case 'setOverwrite': queue(fr.self).overwrite = !!a; return 0
    case 'resetQueue': queue(fr.self).items = []; return 1
    // a = the message block that gets the oldest entry
    case 'dequeue': {
      const m = queue(fr.self).items.shift()
      if (!m || !a || typeof a !== 'object') return 0
      message(a).m = m
      return 1
    }
    // ── a message ──
    case 'topicSize': return message(fr.self).m.topic.length
    case 'payloadSize': return message(fr.self).m.payload.length
    case 'qos': return message(fr.self).m.qos
    case 'compareTopic': return message(fr.self).m.topic === String(a) ? 1 : 0
    case 'getTopic': {
      const topic = message(fr.self).m.topic
      if (!(a instanceof Ref) || typeof a.v !== 'string' || topic.length + 1 > Number(b)) return 0
      a.v = topic
      return 1
    }
    case 'getPayload': return payloadTo(a, Number(b), message(fr.self).m.payload, !!x) ? 1 : 0
  }
  void E_FAIL
  return 0
}

// ───────── MQTT 5 ─────────

/** What a block for publish properties has put in its MqttPublishProperties structure. */
function publishProps(p: any): Mqtt5Props {
  const o = p instanceof Ref ? p.v : null
  if (!o || typeof o !== 'object') return {}
  const n = Math.min(Number(o.nuser) || 0, (o.anames as string[] | undefined)?.length ?? 0)
  const user: [string, string][] = []
  for (let i = 0; i < n; i++) user.push([String(o.anames[i]), String(o.avalues[i])])
  const out: Mqtt5Props = {}
  if (o.scontenttype) out.contentType = String(o.scontenttype)
  if (o.bpayloadutf8) out.utf8 = true
  if (o.nmsgexpiryinterval) out.expiry = Number(o.nmsgexpiryinterval)
  if (user.length) out.user = user
  return out
}

/** Text into the string a pointer points at, when it fits in `size` bytes with the zero that ends it. */
function putText(p: any, size: number, text: string): boolean {
  if (!(p instanceof Ref) || typeof p.v !== 'string') return false
  if (text.length + 1 > size) { p.v = ''; return false }
  p.v = text
  return true
}

function op5(fr: Frame, c: Compiler, what: string, a: any, b: any, x: any, y: any, z: any, f: any, g: any, h: any, i: any): any {
  switch (what) {
    // a = topic, b = payload, x = size, y = qos, z = retain, f = publish properties, g = response topic, h = correlation data, i = its size
    case 'publish': {
      const cl = client(fr.self)
      if (!cl.connected) return 0
      const bytes = payloadAt(b, Number(x)), props = publishProps(f)
      if (g) props.responseTopic = String(g)
      if (h instanceof Ref && Number(i) > 0) props.correlation = payloadAt(h, Number(i))
      brokerOf(c).deliver({ topic: cl.prefix + String(a), payload: bytes, text: textOf(bytes), qos: Number(y) || 0, retain: !!z, from: cl.id || 'plc', props }, cl)
      return 1
    }
    // a = topic, b = qos, x = subscribe properties
    case 'subscribe': {
      const cl = client(fr.self)
      if (!cl.connected) return 0
      const filter = cl.prefix + String(a)
      const o = x instanceof Ref && x.v && typeof x.v === 'object' ? x.v : {}
      const existed = cl.subs.some(s => s.filter === filter)
      cl.subs = cl.subs.filter(s => s.filter !== filter)
      cl.subs.push({ filter, qos: Number(b) || 0, subId: Number(o.nsubid) || 0, noLocal: !!o.bnolocal, retainAsPublished: !!o.bretainaspublished })
      // retained messages: 0 always, 1 only for a subscription that is new, 2 never
      const handling = Number(o.nretainhandling) || 0
      if (handling === 0 || (handling === 1 && !existed)) {
        const ids = Number(o.nsubid) > 0 ? [Number(o.nsubid)] : []
        for (const m of brokerOf(c).retained.values()) if (matches(filter, m.topic)) cl.inbox.push({ ...m, retain: true, props: m.props || ids.length ? { ...m.props, subIds: ids } : undefined })
      }
      return 1
    }
    // ── a received message: fr.self is the FB_IotMqtt5Message ──
    case 'count': {
      const p = message(fr.self).m.props
      switch (String(a)) {
        case 'user': return p?.user?.length ?? 0
        case 'subIds': return p?.subIds?.length ?? 0
        case 'corr': return p?.correlation?.length ?? 0
        case 'expiry': return p?.expiry ?? 0
        case 'utf8': return p?.utf8 ? 1 : 0
        case 'userNamed': return p?.user?.some(u => u[0] === String(b)) ? 1 : 0
      }
      return 0
    }
    case 'subId': return message(fr.self).m.props?.subIds?.[Number(a)] ?? 0
    case 'contentType': return message(fr.self).m.props?.contentType ?? ''
    case 'responseTopic': return message(fr.self).m.props?.responseTopic ?? ''
    case 'userName': return message(fr.self).m.props?.user?.[Number(a)]?.[0] ?? ''
    case 'userValue': return message(fr.self).m.props?.user?.[Number(a)]?.[1] ?? ''
    case 'userNamed': return message(fr.self).m.props?.user?.find(u => u[0] === String(a))?.[1] ?? ''
    // a = pointer, b = room in bytes
    case 'corr': { const d = message(fr.self).m.props?.correlation; return d && d.length && payloadTo(a, Number(b), d, false) ? 1 : 0 }
    // a = pointer to a string, b = its size, x = the text
    case 'put': return putText(a, Number(b), String(x)) ? 1 : 0
    // FB_IotDataBuffer: a = pointer, b = size
    case 'setData': { native<{ bytes: number[] }>(fr.self, () => ({ bytes: [] })).bytes = payloadAt(a, Number(b)); return 1 }
  }
  return 0
}

const ARGS = ['op', 'a', 'b', 'c', 'd', 'e']
const ARGS5 = ['op', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
export const MQTT_NATIVES: Record<string, NativeDef> = {
  __fs_mq5: fn('__FS_MQ5', ARGS5, 'sxxxxxxxxx', T.DINT, (fr, c, what, a, b, x, y, z, f, g, h, i) => Number(op5(fr, c, what, a, b, x, y, z, f, g, h, i)) || 0, 1),
  __fs_mq5_s: fn('__FS_MQ5_S', ARGS5, 'sxxxxxxxxx', strType(255), (fr, c, what, a, b, x, y, z, f, g, h, i) => String(op5(fr, c, what, a, b, x, y, z, f, g, h, i)), 1),
  __fs_mq: fn('__FS_MQ', ARGS, 'sxxxxx', T.DINT, (fr, c, what, a, b, x, y, z) => Number(op(fr, c, what, a, b, x, y, z)) || 0, 1),
  __fs_mq_s: fn('__FS_MQ_S', ARGS, 'sxxxxx', strType(255), (fr, c, what, a, b, x, y, z) => String(op(fr, c, what, a, b, x, y, z)), 1),
  __fs_mq_p: fn('__FS_MQ_P', ARGS, 'sxxxxx', { k: 'pointer', to: T.BYTE }, (fr, c, what, a, b, x, y, z) => op(fr, c, what, a, b, x, y, z), 1),
}

export const MQTT_LIB = `
{attribute 'qualified_only'}
TYPE TcIotMqttQos : (AtMostOnceDelivery := 0, AtLeastOnceDelivery := 1, ExactlyOnceDelivery := 2) DINT; END_TYPE

TYPE ETcIotMqttClientState : (
    MQTT_ERR_SUCCESS := 0, MQTT_ERR_NOMEM := 1, MQTT_ERR_PROTOCOL := 2, MQTT_ERR_INVAL := 3, MQTT_ERR_NO_CONN := 4,
    MQTT_ERR_CONN_REFUSED := 5, MQTT_ERR_NOT_FOUND := 6, MQTT_ERR_CONN_LOST := 7, MQTT_ERR_TLS := 8, MQTT_ERR_PAYLOAD_SIZE := 9,
    MQTT_ERR_NOT_SUPPORTED := 10, MQTT_ERR_AUTH := 11, MQTT_ERR_ACL_DENIED := 12, MQTT_ERR_UNKNOWN := 13, MQTT_ERR_ERRNO := 14,
    MQTT_ERR_EAI := 15, MQTT_ERR_PROXY := 16, MQTT_ERR_TLS_CA_NOTFOUND := 17, MQTT_ERR_TLS_CERT_NOTFOUND := 18,
    MQTT_ERR_TLS_KEY_NOTFOUND := 19, MQTT_ERR_TLS_CA_INVALID := 20, MQTT_ERR_TLS_CERT_INVALID := 21, MQTT_ERR_TLS_KEY_INVALID := 22,
    MQTT_ERR_TLS_VERIFY_FAIL := 23, MQTT_ERR_TLS_SETUP := 24, MQTT_ERR_TLS_HANDSHAKE_FAIL := 25, MQTT_ERR_TLS_CIPHER_INVALID := 26,
    MQTT_ERR_TLS_VERSION_INVALID := 27, MQTT_ERR_TLS_PSK_INVALID := 28, MQTT_ERR_TLS_CRL_NOTFOUND := 29, MQTT_ERR_TLS_CRL_INVALID := 30,
    MQTT_ERR_FINALIZE_DISCONNECT := 31, MQTT_ERR_BIND := 32, MQTT_ERR_BIND_ADDR_INUSE := 33, MQTT_ERR_BIND_ADDR_INVALID := 34,
    MQTT_ERR_CREATE := 35, MQTT_ERR_CREATE_TYPE := 36, MQTT_ERR_CONN := 37, MQTT_ERR_CONN_TIMEDOUT := 38,
    MQTT_ERR_CONN_HOSTUNREACH := 39, MQTT_ERR_TLS_CERT_EXPIRED := 40, MQTT_ERR_TLS_CN_MISMATCH := 41) DINT;
END_TYPE

TYPE ST_IotMqttWill :
STRUCT
    sTopic : STRING(255);
    pPayload : PVOID;
    nPayloadSize : UDINT;
    eQoS : TcIotMqttQos := TcIotMqttQos.ExactlyOnceDelivery;
    bRetain : BOOL;
END_STRUCT
END_TYPE

TYPE ST_IotMqttTls :
STRUCT
    sCA : STRING(255);
    sCAPath : STRING(255);
    sCert : STRING(255);
    sKeyFile : STRING(255);
    sKeyPwd : STRING(255);
    sCrl : STRING(255);
    sCiphers : STRING(255);
    sVersion : STRING(80) := 'tlsv1.2';
    bNoServerCertCheck : BOOL := FALSE;
    sPskIdentity : STRING(255);
    aPskKey : ARRAY[1..64] OF BYTE;
    nPskKeyLen : USINT;
    sAzureSas : STRING(511);
END_STRUCT
END_TYPE

INTERFACE I_IotMqttMessageQueue
END_INTERFACE

// One received message, as FB_IotMqttMessageQueue.Dequeue hands it out.
FUNCTION_BLOCK FB_IotMqttMessage

PROPERTY eQoS : TcIotMqttQos
GET
eQoS := __FS_MQ('qos');
END_GET
END_PROPERTY

PROPERTY nPayloadSize : UDINT
GET
nPayloadSize := DINT_TO_UDINT(__FS_MQ('payloadSize'));
END_GET
END_PROPERTY

PROPERTY nTopicSize : UINT
GET
nTopicSize := DINT_TO_UINT(__FS_MQ('topicSize'));
END_GET
END_PROPERTY

METHOD CompareTopic : BOOL
VAR_IN_OUT CONSTANT
    sTopic : STRING;
END_VAR
CompareTopic := __FS_MQ('compareTopic', sTopic) <> 0;
END_METHOD

METHOD GetTopic : BOOL
VAR_INPUT
    pTopic : POINTER TO STRING;
    nTopicSize : UINT;              // the room in the buffer, in bytes
END_VAR
GetTopic := __FS_MQ('getTopic', pTopic, nTopicSize) <> 0;
END_METHOD

METHOD GetPayload : BOOL
VAR_INPUT
    pPayload : PVOID;
    nPayloadSize : UDINT;           // the room in the buffer, in bytes
    bSetNullTermination : BOOL;     // TRUE adds the zero byte that ends a string
END_VAR
GetPayload := __FS_MQ('getPayload', pPayload, nPayloadSize, bSetNullTermination) <> 0;
END_METHOD
END_FUNCTION_BLOCK

// Collects the messages a client receives, oldest first.
FUNCTION_BLOCK FB_IotMqttMessageQueue IMPLEMENTS I_IotMqttMessageQueue

PROPERTY nQueuedMessages : UDINT
GET
nQueuedMessages := DINT_TO_UDINT(__FS_MQ('queued'));
END_GET
END_PROPERTY

PROPERTY bOverwriteOldestEntry : BOOL
GET
bOverwriteOldestEntry := __FS_MQ('getOverwrite') <> 0;
END_GET
SET
__FS_MQ('setOverwrite', bOverwriteOldestEntry);
END_SET
END_PROPERTY

METHOD Dequeue : BOOL
VAR_IN_OUT
    fbMessage : FB_IotMqttMessage;
END_VAR
Dequeue := __FS_MQ('dequeue', fbMessage) <> 0;
END_METHOD

METHOD ResetQueue : BOOL
ResetQueue := __FS_MQ('resetQueue') <> 0;
END_METHOD
END_FUNCTION_BLOCK

// The client. Call Execute every cycle; publish and subscribe once bConnected is TRUE.
// Here it always connects, at once, to the broker inside the simulated PLC.
FUNCTION_BLOCK FB_IotMqttClient
VAR_INPUT
    sClientId : STRING(255);
    sHostName : STRING(255) := '127.0.0.1';
    nHostPort : UINT := 1883;
    sTopicPrefix : STRING(255);                 // put in front of every topic this client publishes or subscribes to
    nKeepAlive : UINT := 60;
    sUserName : STRING(255);
    sUserPassword : STRING(255);
    stWill : ST_IotMqttWill;
    stTLS : ST_IotMqttTls;
    ipMessageQueue : I_IotMqttMessageQueue;     // where received messages go; without it, OnMqttMessage is called
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
    eConnectionState : ETcIotMqttClientState;
    bConnected : BOOL;
END_VAR
VAR
    nMessagesRcv : UDINT;                       // for a block that EXTENDS this one to count in OnMqttMessage
    {attribute 'hide'} _n : DINT;
    {attribute 'hide'} _topic : STRING(255);
END_VAR

METHOD Execute
VAR_INPUT
    bConnect : BOOL;
END_VAR
bConnected := __FS_MQ('execute', bConnect, sClientId, sTopicPrefix) <> 0;
bError := FALSE;
hrErrorCode := 0;
IF bConnected THEN
    eConnectionState := MQTT_ERR_SUCCESS;
    // hand on what has arrived since the last call
    _n := __FS_MQ('pending');
    WHILE _n > 0 DO
        IF __FS_MQ('next', ipMessageQueue) = 2 THEN
            _topic := __FS_MQ_S('currentTopic');
            THIS^.OnMqttMessage(topic := _topic, payload := __FS_MQ_P('currentPayload'), length := DINT_TO_UDINT(__FS_MQ('currentSize')),
                          qos := __FS_MQ('currentQos'), repeated := FALSE);
        END_IF
        _n := _n - 1;
    END_WHILE
ELSE
    eConnectionState := MQTT_ERR_NO_CONN;
END_IF
END_METHOD

METHOD Publish : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
VAR_INPUT
    pPayload : PVOID;
    nPayloadSize : UDINT;
    eQoS : TcIotMqttQos;
    bRetain : BOOL;
    bQueue : BOOL;
END_VAR
Publish := __FS_MQ('publish', sTopic, pPayload, nPayloadSize, eQoS, bRetain) <> 0;
IF NOT Publish THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD Subscribe : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
VAR_INPUT
    eQoS : TcIotMqttQos;
END_VAR
Subscribe := __FS_MQ('subscribe', sTopic, eQoS) <> 0;
IF NOT Subscribe THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD Unsubscribe : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
Unsubscribe := __FS_MQ('unsubscribe', sTopic) <> 0;
END_METHOD

// Called for each received message when there is no message queue. A block that EXTENDS this
// one can have its own version of it.
METHOD OnMqttMessage : HRESULT
VAR_IN_OUT CONSTANT
    topic : STRING;
END_VAR
VAR_INPUT
    payload : PVOID;
    length : UDINT;
    qos : TcIotMqttQos;
    repeated : BOOL;
END_VAR
OnMqttMessage := 0;
END_METHOD

METHOD ActivateExponentialBackoff
VAR_INPUT
    tMqttBackoffMinTime : TIME;
    tMqttBackoffMaxTime : TIME;
END_VAR
END_METHOD

METHOD DeactivateExponentialBackoff
END_METHOD

METHOD GetTimeSinceLastBrokerMessage : UDINT
GetTimeSinceLastBrokerMessage := 0;
END_METHOD
END_FUNCTION_BLOCK

// ───────── MQTT 5 ─────────
// The same broker, with what version 5 adds to a message: user properties, a content type,
// a response topic with correlation data, subscription identifiers.

// What the property blocks hand to Publish, Request, Response, Subscribe and Unsubscribe.
TYPE MqttPublishProperties :
STRUCT
    {attribute 'hide'} sContentType : STRING(255);
    {attribute 'hide'} bPayloadUtf8 : BOOL;
    {attribute 'hide'} bTopicAlias : BOOL;
    {attribute 'hide'} nMsgExpiryInterval : UDINT;
    {attribute 'hide'} nUser : UINT;
    {attribute 'hide'} aNames : ARRAY[0..31] OF STRING(255);
    {attribute 'hide'} aValues : ARRAY[0..31] OF STRING(255);
END_STRUCT
END_TYPE

TYPE MqttSubscribeProperties :
STRUCT
    {attribute 'hide'} nSubId : UDINT;
    {attribute 'hide'} bNoLocal : BOOL;
    {attribute 'hide'} bRetainAsPublished : BOOL;
    {attribute 'hide'} nRetainHandling : BYTE;
END_STRUCT
END_TYPE

TYPE MqttUnsubscribeProperties :
STRUCT
    {attribute 'hide'} nUser : UINT;
END_STRUCT
END_TYPE

// Bytes kept for later: the payload of a last will, correlation data.
FUNCTION_BLOCK FB_IotDataBuffer
METHOD SetData : BOOL
VAR_INPUT
    pData : PVOID;
    nSize : UDINT;
END_VAR
SetData := __FS_MQ5('setData', pData, nSize) <> 0;
END_METHOD
END_FUNCTION_BLOCK

// Name and value pairs that travel with a message. At most 32 here.
FUNCTION_BLOCK FB_IotMqtt5UserProperties
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
END_VAR
VAR
    {attribute 'hide'} _names : ARRAY[0..31] OF STRING(255);
    {attribute 'hide'} _values : ARRAY[0..31] OF STRING(255);
    {attribute 'hide'} _count : UINT;
END_VAR

PROPERTY nUserPropertyCnt : UINT
GET
nUserPropertyCnt := _count;
END_GET
END_PROPERTY

METHOD AddUserProperty : HRESULT
VAR_IN_OUT CONSTANT
    sName : STRING;
    sValue : STRING;
END_VAR
IF _count > 31 THEN
    bError := TRUE; hrErrorCode := -2147467259; AddUserProperty := hrErrorCode;
ELSE
    _names[_count] := sName;
    _values[_count] := sValue;
    _count := _count + 1;
    AddUserProperty := 0;
END_IF
END_METHOD

METHOD ClearUserProperties : HRESULT
_count := 0;
bError := FALSE; hrErrorCode := 0;
ClearUserProperties := 0;
END_METHOD

METHOD GetUserPropertyByIdx : HRESULT
VAR_INPUT
    nIdx : UINT;                    // 0 is the first
    pName : POINTER TO STRING;
    nNameSize : UDINT;
    pValue : POINTER TO STRING;
    nValueSize : UDINT;
END_VAR
IF nIdx >= _count OR __FS_MQ5('put', pName, nNameSize, _names[MIN(nIdx, 31)]) = 0 OR __FS_MQ5('put', pValue, nValueSize, _values[MIN(nIdx, 31)]) = 0 THEN
    GetUserPropertyByIdx := -2147467259;
ELSE
    GetUserPropertyByIdx := 0;
END_IF
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_IotMqtt5PublishProperties EXTENDS FB_IotMqtt5UserProperties
VAR_INPUT
    sContentType : STRING(255);
    bPayloadUtf8 : BOOL;
    bTopicAlias : BOOL;
    nMsgExpiryInterval : UDINT;     // seconds
END_VAR
VAR
    {attribute 'hide'} _props : MqttPublishProperties;
    {attribute 'hide'} _i : UINT;
END_VAR

PROPERTY nSubIdCnt : UINT
GET
nSubIdCnt := 0;
END_GET
END_PROPERTY

// What to hand to Publish, Request and Response as pProps.
PROPERTY pPublishProperties : POINTER TO MqttPublishProperties
GET
_props.sContentType := sContentType;
_props.bPayloadUtf8 := bPayloadUtf8;
_props.bTopicAlias := bTopicAlias;
_props.nMsgExpiryInterval := nMsgExpiryInterval;
_props.nUser := _count;
_i := 0;
WHILE _i < _count DO
    _props.aNames[_i] := _names[_i];
    _props.aValues[_i] := _values[_i];
    _i := _i + 1;
END_WHILE
pPublishProperties := ADR(_props);
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_IotMqtt5SubscribeProperties EXTENDS FB_IotMqtt5UserProperties
VAR_INPUT
    nSubId : UDINT;                 // comes back with every message that arrives through this subscription
    bNoLocal : BOOL;                // do not send this client its own messages
    bRetainAsPublished : BOOL;
    nRetainHandling : BYTE;         // retained messages on subscribing: 0 always, 1 only when the subscription is new, 2 never
END_VAR
VAR
    {attribute 'hide'} _props : MqttSubscribeProperties;
END_VAR

PROPERTY pSubscribeProperties : POINTER TO MqttSubscribeProperties
GET
_props.nSubId := nSubId;
_props.bNoLocal := bNoLocal;
_props.bRetainAsPublished := bRetainAsPublished;
_props.nRetainHandling := nRetainHandling;
pSubscribeProperties := ADR(_props);
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_IotMqtt5UnsubscribeProperties EXTENDS FB_IotMqtt5UserProperties
VAR
    {attribute 'hide'} _props : MqttUnsubscribeProperties;
END_VAR

PROPERTY pUnsubscribeProperties : POINTER TO MqttUnsubscribeProperties
GET
_props.nUser := _count;
pUnsubscribeProperties := ADR(_props);
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// What the broker said when the connection was made. The broker here is the one inside the PLC.
FUNCTION_BLOCK FB_IotMqtt5ConnAckProperties EXTENDS FB_IotMqtt5UserProperties
VAR_OUTPUT
    bPropertiesAvailable : BOOL;
    bRetainAvailable : BOOL;
    bServerKeepAlive : BOOL;
    bSessionPresent : BOOL;
    bSharedSubAvailable : BOOL;
    bSubIdAvailable : BOOL;
    bWildcardSubAvailable : BOOL;
    nAuthDataSize : UINT;
    nMaxPackateSize : UDINT;        // spelled as in the library
    nMaxQoS : BYTE;
    nReasonCode : BYTE;
    nReceiveMax : UINT;
    nResponseInfoSize : UINT;
    nSessionExpiryInterval : UDINT;
    nTopicAliasMax : UINT;
    sAssignedClientId : STRING(255);
    sAuthMethod : STRING(255);
    sReasonString : STRING(255);
    sServerReference : STRING(255);
END_VAR

// what the broker inside the PLC can do
{attribute 'hide'}
METHOD __Connected
VAR_INPUT
    bOn : BOOL;
    sId : STRING(255);
END_VAR
bPropertiesAvailable := bOn;
bRetainAvailable := bOn;
bSubIdAvailable := bOn;
bWildcardSubAvailable := bOn;
bSharedSubAvailable := FALSE;
nMaxQoS := 2;
nReasonCode := 0;
sAssignedClientId := sId;
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_IotMqtt5DisconnectProperties EXTENDS FB_IotMqtt5UserProperties
VAR_OUTPUT
    bPropertiesAvailable : BOOL;
    nReasonCode : BYTE;
    nSessionExpire : UDINT;
    sReasonString : STRING(255);
    sServerReference : STRING(255);
END_VAR

{attribute 'hide'}
METHOD __Disconnected
VAR_INPUT
    bOn : BOOL;
END_VAR
bPropertiesAvailable := bOn;
nReasonCode := 0;
IF bOn THEN sReasonString := 'Disconnected by the client'; ELSE sReasonString := ''; END_IF
END_METHOD
END_FUNCTION_BLOCK

TYPE ST_IotMqtt5Will :
STRUCT
    sTopic : STRING(255);
    fbPayload : FB_IotDataBuffer;
    eQoS : TcIotMqttQos := TcIotMqttQos.ExactlyOnceDelivery;
    bRetain : BOOL;
    sContentType : STRING(255);
    sResponseTopic : STRING(255);
    nMsgExpiryInterval : UDINT;
    nDelay : UDINT;
    bPayloadUtf8 : BOOL;
    fbCorrelationData : FB_IotDataBuffer;
    fbUserProperties : FB_IotMqtt5UserProperties;
END_STRUCT
END_TYPE

TYPE ST_IotMqtt5Tls :
STRUCT
    sCA : STRING(255);
    sCert : STRING(255);
    sKeyFile : STRING(255);
    sKeyPwd : STRING(255);
    sCrl : STRING(255);
    sCiphers : STRING(255);
    sVersion : STRING(80) := 'tlsv1.2';
    bNoServerCertCheck : BOOL := FALSE;
    sPskIdentity : STRING(255);
    aPskKey : ARRAY[1..64] OF BYTE;
    nPskKeyLen : USINT;
    sAzureSas : STRING(511);
END_STRUCT
END_TYPE

TYPE ST_IotMqtt5Auth :
STRUCT
    sAuthMethod : STRING(255);
    aAuthData : ARRAY[0..4095] OF BYTE;
    nAuthDataSize : UINT;
END_STRUCT
END_TYPE

TYPE ST_IotMqtt5Connect :
STRUCT
    nSessionExpire : UDINT;
    nMaxPacketSize : UDINT;
    nReceiveMax : UINT;
    nTopicAliasMax : UINT;
    bReqResponseInfo : BOOL;
    bIgnoreProblemInfo : BOOL;
END_STRUCT
END_TYPE

// One received message with what MQTT 5 adds to it.
FUNCTION_BLOCK FB_IotMqtt5Message EXTENDS FB_IotMqttMessage
VAR
    {attribute 'hide'} _n : DINT;
    {attribute 'hide'} _i : DINT;
END_VAR

PROPERTY bPayloadUtf8 : BOOL
GET
bPayloadUtf8 := __FS_MQ5('count', 'utf8') <> 0;
END_GET
END_PROPERTY

PROPERTY bTopicAlias : BOOL
GET
bTopicAlias := FALSE;
END_GET
END_PROPERTY

PROPERTY nCorrelationDataSize : UINT
GET
nCorrelationDataSize := DINT_TO_UINT(__FS_MQ5('count', 'corr'));
END_GET
END_PROPERTY

PROPERTY nMsgExpiryInterval : UDINT
GET
nMsgExpiryInterval := DINT_TO_UDINT(__FS_MQ5('count', 'expiry'));
END_GET
END_PROPERTY

PROPERTY nSubIdCnt : UINT
GET
nSubIdCnt := DINT_TO_UINT(__FS_MQ5('count', 'subIds'));
END_GET
END_PROPERTY

PROPERTY nUserPropertyCnt : UINT
GET
nUserPropertyCnt := DINT_TO_UINT(__FS_MQ5('count', 'user'));
END_GET
END_PROPERTY

PROPERTY nUserPropertyCntLost : UINT
GET
nUserPropertyCntLost := 0;
END_GET
END_PROPERTY

PROPERTY sContentType : STRING(255)
GET
sContentType := __FS_MQ5_S('contentType');
END_GET
END_PROPERTY

METHOD GetContentType : HRESULT
VAR_INPUT
    pContentType : POINTER TO STRING;
    nContentTypeSize : UDINT;
END_VAR
GetContentType := SEL(__FS_MQ5('put', pContentType, nContentTypeSize, __FS_MQ5_S('contentType')) <> 0, -2147467259, 0);
END_METHOD

METHOD GetCorrelationData : HRESULT
VAR_INPUT
    pCorrelationData : PVOID;
    nCorrelationDataSize : UDINT;   // the room in the buffer, in bytes
END_VAR
GetCorrelationData := SEL(__FS_MQ5('corr', pCorrelationData, nCorrelationDataSize) <> 0, -2147467259, 0);
END_METHOD

METHOD GetResponseTopic : HRESULT
VAR_INPUT
    pResponseTopic : POINTER TO STRING;
    nResponseTopicSize : UDINT;
END_VAR
IF __FS_MQ5_S('responseTopic') = '' OR __FS_MQ5('put', pResponseTopic, nResponseTopicSize, __FS_MQ5_S('responseTopic')) = 0 THEN
    GetResponseTopic := -2147467259;
ELSE
    GetResponseTopic := 0;
END_IF
END_METHOD

// The subscription identifiers this message arrived through, into an array of any size.
METHOD GetSubIds : HRESULT
VAR_IN_OUT
    aSubIds : ARRAY[*] OF UDINT;
END_VAR
_n := __FS_MQ5('count', 'subIds');
_i := 0;
GetSubIds := 0;
WHILE _i < _n DO
    IF LOWER_BOUND(aSubIds, 1) + _i > UPPER_BOUND(aSubIds, 1) THEN
        GetSubIds := -2147467259;       // more than the array holds
        _i := _n;
    ELSE
        aSubIds[LOWER_BOUND(aSubIds, 1) + _i] := DINT_TO_UDINT(__FS_MQ5('subId', _i));
        _i := _i + 1;
    END_IF
END_WHILE
END_METHOD

METHOD GetUserPropertyByIdx : HRESULT
VAR_INPUT
    nIdx : UINT;                    // 0 is the first
    pName : POINTER TO STRING;
    nNameSize : UDINT;
    pValue : POINTER TO STRING;
    nValueSize : UDINT;
END_VAR
IF nIdx >= __FS_MQ5('count', 'user') OR __FS_MQ5('put', pName, nNameSize, __FS_MQ5_S('userName', nIdx)) = 0 OR __FS_MQ5('put', pValue, nValueSize, __FS_MQ5_S('userValue', nIdx)) = 0 THEN
    GetUserPropertyByIdx := -2147467259;
ELSE
    GetUserPropertyByIdx := 0;
END_IF
END_METHOD

METHOD GetUserPropertyValueByName : HRESULT
VAR_IN_OUT CONSTANT
    sName : STRING;
END_VAR
VAR_INPUT
    pValue : POINTER TO STRING;
    nValueSize : UDINT;
END_VAR
IF __FS_MQ5('count', 'userNamed', sName) = 0 OR __FS_MQ5('put', pValue, nValueSize, __FS_MQ5_S('userNamed', sName)) = 0 THEN
    GetUserPropertyValueByName := -2147467259;
ELSE
    GetUserPropertyValueByName := 0;
END_IF
END_METHOD
END_FUNCTION_BLOCK

FUNCTION_BLOCK FB_IotMqtt5MessageQueue EXTENDS FB_IotMqttMessageQueue

PROPERTY nLostMessages : UDINT
GET
nLostMessages := 0;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// The MQTT 5 client. Received messages are in fbMessageQueue.
FUNCTION_BLOCK FB_IotMqtt5Client
VAR_INPUT
    sClientId : STRING(255);
    sHostName : STRING(255) := '127.0.0.1';
    nHostPort : UINT := 1883;
    sTopicPrefix : STRING(255);
    nKeepAlive : UINT := 60;
    sUserName : STRING(255);
    sUserPassword : STRING(255);
    stWill : ST_IotMqtt5Will;
    stTLS : ST_IotMqtt5Tls;
    stAuth : ST_IotMqtt5Auth;
    stConnect : ST_IotMqtt5Connect;
END_VAR
VAR_OUTPUT
    bError : BOOL;
    hrErrorCode : HRESULT;
    eConnectionState : ETcIotMqttClientState;
    bConnected : BOOL;
    fbMessageQueue : FB_IotMqtt5MessageQueue;
    fbConnAckProps : FB_IotMqtt5ConnAckProperties;
    fbDisconnectProps : FB_IotMqtt5DisconnectProperties;
END_VAR
VAR
    {attribute 'hide'} _n : DINT;
    {attribute 'hide'} _was : BOOL;
END_VAR

METHOD Execute
VAR_INPUT
    bConnect : BOOL;
END_VAR
bConnected := __FS_MQ('execute', bConnect, sClientId, sTopicPrefix) <> 0;
bError := FALSE;
hrErrorCode := 0;
IF bConnected THEN
    eConnectionState := MQTT_ERR_SUCCESS;
    IF NOT _was THEN
        fbConnAckProps.__Connected(TRUE, sClientId);
        fbDisconnectProps.__Disconnected(FALSE);
    END_IF
    _n := __FS_MQ('pending');
    WHILE _n > 0 DO
        __FS_MQ('next', fbMessageQueue);
        _n := _n - 1;
    END_WHILE
ELSE
    eConnectionState := MQTT_ERR_NO_CONN;
    IF _was THEN
        fbConnAckProps.__Connected(FALSE, '');
        fbDisconnectProps.__Disconnected(TRUE);
    END_IF
END_IF
_was := bConnected;
END_METHOD

METHOD Publish : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
VAR_INPUT
    pPayload : PVOID;
    nPayloadSize : UDINT;
    eQoS : TcIotMqttQos;
    bRetain : BOOL;
    bQueue : BOOL;
    pProps : POINTER TO MqttPublishProperties;      // optional
END_VAR
Publish := __FS_MQ5('publish', sTopic, pPayload, nPayloadSize, eQoS, bRetain, pProps, '', 0, 0) <> 0;
IF NOT Publish THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD Subscribe : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
VAR_INPUT
    eQoS : TcIotMqttQos;
    pProps : POINTER TO MqttSubscribeProperties;    // optional
END_VAR
Subscribe := __FS_MQ5('subscribe', sTopic, eQoS, pProps) <> 0;
IF NOT Subscribe THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD Unsubscribe : BOOL
VAR_IN_OUT
    sTopic : STRING;
END_VAR
VAR_INPUT
    pProps : POINTER TO MqttUnsubscribeProperties;  // optional
END_VAR
Unsubscribe := __FS_MQ('unsubscribe', sTopic) <> 0;
END_METHOD

// A message that asks for an answer: where to send it, and data that comes back with it.
METHOD Request : BOOL
VAR_IN_OUT
    sTopic : STRING;
    sResponseTopic : STRING;
END_VAR
VAR_INPUT
    pPayload : PVOID;
    nPayloadSize : UDINT;
    eQoS : TcIotMqttQos;
    bRetain : BOOL;
    bQueue : BOOL;
    pProps : POINTER TO MqttPublishProperties;
    pCorrelationData : POINTER TO BYTE;
    nCorrelationDataSize : UINT;
END_VAR
Request := __FS_MQ5('publish', sTopic, pPayload, nPayloadSize, eQoS, bRetain, pProps, sResponseTopic, pCorrelationData, nCorrelationDataSize) <> 0;
IF NOT Request THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

// The answer: published on the response topic of the request, with its correlation data.
METHOD Response : BOOL
VAR_IN_OUT
    sResponseTopic : STRING;
END_VAR
VAR_INPUT
    pPayload : PVOID;
    nPayloadSize : UDINT;
    eQoS : TcIotMqttQos;
    bRetain : BOOL;
    bQueue : BOOL;
    pProps : POINTER TO MqttPublishProperties;
    pCorrelationData : POINTER TO BYTE;
    nCorrelationDataSize : UINT;
END_VAR
Response := __FS_MQ5('publish', sResponseTopic, pPayload, nPayloadSize, eQoS, bRetain, pProps, '', pCorrelationData, nCorrelationDataSize) <> 0;
IF NOT Response THEN bError := TRUE; hrErrorCode := -2147467259; END_IF
END_METHOD

METHOD ActivateExponentialBackoff
VAR_INPUT
    tMqttBackoffMinTime : TIME;
    tMqttBackoffMaxTime : TIME;
END_VAR
END_METHOD

METHOD DeactivateExponentialBackoff
END_METHOD

METHOD GetTimeSinceLastBrokerMessage : UDINT
GetTimeSinceLastBrokerMessage := 0;
END_METHOD
END_FUNCTION_BLOCK
`
