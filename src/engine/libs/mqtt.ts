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
}

interface Client { id: string; prefix: string; subs: { filter: string; qos: number }[]; inbox: MqttMessage[]; connected: boolean }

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

  /** Publish from outside the PLC. */
  publish(topic: string, payload: string | number[], opts: { retain?: boolean; qos?: number } = {}) {
    const bytes = typeof payload === 'string' ? [...payload].map(ch => ch.charCodeAt(0) & 0xff) : payload.map(b => b & 0xff)
    this.deliver({ topic, payload: bytes, text: textOf(bytes), qos: opts.qos ?? 0, retain: !!opts.retain, from: 'host' })
  }

  deliver(m: MqttMessage) {
    if (m.retain) { if (m.payload.length) this.retained.set(m.topic, m); else this.retained.delete(m.topic) }
    this.recent.push(m)
    if (this.recent.length > MAX_RECENT) this.recent.splice(0, this.recent.length - MAX_RECENT)
    for (const c of this.clients) {
      if (!c.connected) continue
      const sub = c.subs.find(s => matches(s.filter, m.topic))
      if (sub) c.inbox.push({ ...m, qos: Math.min(m.qos, sub.qos), retain: false })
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
      brokerOf(c).deliver({ topic: cl.prefix + String(a), payload: bytes, text: textOf(bytes), qos: Number(y) || 0, retain: !!z, from: cl.id || 'plc' })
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

const ARGS = ['op', 'a', 'b', 'c', 'd', 'e']
export const MQTT_NATIVES: Record<string, NativeDef> = {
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
`
