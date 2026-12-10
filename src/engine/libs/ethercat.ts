// FirstScan's own version of the state and CoE blocks of Beckhoff's Tc2_EtherCAT library:
// asking the master and the slaves for their state, setting it, listing the slaves, and
// reading and writing a slave's parameters (SDO). The blocks have the inputs and outputs
// Beckhoff documents. No Beckhoff code is used.
//
// There is no fieldbus. Every simulated PLC has a bus that is the way a program hopes to find
// it: the master is in OP, and a slave that is asked about is there, in OP, with a good link.
// Whoever runs the PLC can change that through Plc.ethercat: describe the slaves, put one in
// another state, take its link away, give it parameters to read.

import { reach, readAt, writeAt } from '../bytes'
import type { Compiler } from '../compiler'
import { Ref, T, type Frame, type Obj } from '../types'
import { fn, type NativeDef } from './natives'

/** EtherCAT states, as EC_DEVICE_STATE_… */
export const EC_STATE = { INIT: 1, PREOP: 2, BOOTSTRAP: 3, SAFEOP: 4, OP: 8, ERROR: 0x10 } as const
/** Link states, as EC_LINK_STATE_… */
export const EC_LINK = { OK: 0, NOT_PRESENT: 1, WITHOUT_COMM: 2, MISSING_LINK: 4 } as const

const NOT_FOUND = 0x70c, INVALID_SIZE = 0x705, INVALID_VALUE = 0x706

export interface EcSlave {
  /** The EtherCAT address, as in the configuration: 1001, 1002 … */
  addr: number
  name: string
  type: string
  vendorId: number
  productCode: number
  revisionNo: number
  serialNo: number
  /** One of EC_STATE, with EC_STATE.ERROR added when the slave reports an error. */
  state: number
  /** EC_LINK values added together; 0 is a good link. */
  link: number
  /** A state the slave will not leave: asking for another one changes nothing. */
  stuck: boolean
  /** Its parameters (CoE objects): "index:subindex" in hexadecimal, and the bytes. */
  objects: Map<string, number[]>
  /** CRC error counters of ports A to D. */
  crc: [number, number, number, number]
}

const key = (index: number, sub: number) => `${(index & 0xffff).toString(16)}:${(sub & 0xff).toString(16)}`

/** The EtherCAT bus of one simulated PLC. */
export class EtherCatBus {
  /** The state of the master: one of EC_STATE. */
  masterState: number = EC_STATE.OP
  /** Is a slave that nobody described taken to be there and running? */
  assumePresent = true
  private slaves = new Map<number, EcSlave>()

  /** Describe a slave, or change one. Gives the slave. */
  slave(addr: number, set: Partial<Omit<EcSlave, 'addr' | 'objects'>> = {}): EcSlave {
    let s = this.slaves.get(addr)
    if (!s) {
      s = { addr, name: `Term ${addr}`, type: '', vendorId: 2, productCode: 0, revisionNo: 0, serialNo: 0, state: EC_STATE.OP, link: EC_LINK.OK, stuck: false, objects: new Map(), crc: [0, 0, 0, 0] }
      this.slaves.set(addr, s)
    }
    Object.assign(s, set)
    return s
  }
  /** Take a slave off the bus. */
  remove(addr: number) { this.slaves.delete(addr) }
  /** The slaves, in the order of their addresses. */
  list(): EcSlave[] { return [...this.slaves.values()].sort((a, b) => a.addr - b.addr) }
  /** Give a slave a parameter (a CoE object) that the program can read. */
  object(addr: number, index: number, sub: number, bytes: number[]) { this.slave(addr).objects.set(key(index, sub), bytes.map(b => b & 0xff)) }
  /** A parameter of a slave as it is now, also after the program wrote it. */
  read(addr: number, index: number, sub: number): number[] | undefined { return this.slaves.get(addr)?.objects.get(key(index, sub)) }
  /** For the blocks: the slave at an address, made on the spot when slaves are assumed to be there. */
  find(addr: number): EcSlave | undefined { return this.slaves.get(addr) ?? (this.assumePresent ? this.slave(addr) : undefined) }
  /** As after a cold start: every slave back in OP with a good link. What was described stays. */
  restart() { this.masterState = EC_STATE.OP; for (const s of this.slaves.values()) if (!s.stuck) s.state = EC_STATE.OP }
}

const buses = new WeakMap<object, EtherCatBus>()
export function busOf(c: object): EtherCatBus {
  let b = buses.get(c)
  if (!b) { b = new EtherCatBus(); buses.set(c, b) }
  return b
}
/** After an online change the new program is on the same bus. */
export function moveBus(from: object, to: object) { const b = buses.get(from); if (b) buses.set(to, b) }

const quiet = (): never => { throw new Error('ec') }
const VALID = new Set<number>([EC_STATE.INIT, EC_STATE.PREOP, EC_STATE.BOOTSTRAP, EC_STATE.SAFEOP, EC_STATE.OP])

/** Results are a value or a count; an error is its ADS number, negative. */
function op(_fr: Frame, c: Compiler, what: string, a: any, b: any, x: any, y: any, z: any): number {
  const bus = busOf(c)
  switch (what) {
    case 'master': return bus.masterState
    // a = the state asked for
    case 'setMaster': {
      if (!VALID.has(Number(a)) || Number(a) === EC_STATE.BOOTSTRAP) return -INVALID_VALUE
      bus.masterState = Number(a)
      // the slaves follow the master down, and up again
      for (const s of bus.list()) if (!s.stuck && !(s.link & EC_LINK.NOT_PRESENT)) s.state = Number(a)
      return bus.masterState
    }
    case 'count': return bus.list().length
    // a = address: the state in the low byte, the link state in the next
    case 'state': { const s = bus.find(Number(a)); return s ? (s.state & 0xff) | ((s.link & 0xff) << 8) : -NOT_FOUND }
    // b = the state asked for
    case 'setState': {
      const s = bus.find(Number(a))
      if (!s) return -NOT_FOUND
      if (!VALID.has(Number(b))) return -INVALID_VALUE
      if (!s.stuck && !(s.link & EC_LINK.NOT_PRESENT)) s.state = Number(b)
      return (s.state & 0xff) | ((s.link & 0xff) << 8)
    }
    // b = 0 vendor, 1 product code, 2 revision, 3 serial number
    case 'identity': { const s = bus.find(Number(a)); return s ? [s.vendorId, s.productCode, s.revisionNo, s.serialNo][Number(b)] ?? 0 : -NOT_FOUND }
    // b = port 0..3
    case 'crc': { const s = bus.find(Number(a)); return s ? s.crc[Number(b)] ?? 0 : -NOT_FOUND }
    // a = pointer to an array of ST_EcSlaveState, b = its size in bytes
    case 'allStates': {
      const arr = a instanceof Ref ? a.v : null, list = bus.list()
      if (!Array.isArray(arr)) return -INVALID_VALUE
      if (list.length * 3 > Number(b)) return -INVALID_SIZE
      list.forEach((s, i) => { const o = arr[i]; if (o) { o.devicestate = s.state & 0xff; o.linkstate = s.link & 0xff; o.extendedstate = 0 } })
      return list.length
    }
    // a = pointer to an array of DWORD, b = its size in bytes: the sum of each slave's CRC counters
    case 'allCrc': {
      const arr = a instanceof Ref ? a.v : null, list = bus.list()
      if (!Array.isArray(arr)) return -INVALID_VALUE
      if (list.length * 4 > Number(b)) return -INVALID_SIZE
      list.forEach((s, i) => { arr[i] = s.crc.reduce((sum, n) => sum + n, 0) >>> 0 })
      return list.length
    }
    // a = pointer to an array of ST_EcSlaveConfigData, b = its size in bytes, x = the size of one entry
    case 'conf': {
      const arr = a instanceof Ref ? a.v : null, list = bus.list()
      if (!Array.isArray(arr)) return -INVALID_VALUE
      if (list.length * Math.max(1, Number(x)) > Number(b)) return -INVALID_SIZE
      list.forEach((s, i) => {
        const o = arr[i]
        if (!o) return
        o.nentries = list.length; o.naddr = s.addr; o.stype = s.type.slice(0, 15); o.sname = s.name.slice(0, 31); o.ndevtype = 0
        Object.assign(o.stslaveidentity, { vendorid: s.vendorId, productcode: s.productCode, revisionno: s.revisionNo, serialno: s.serialNo })
        o.nmailboxoutsize = 0; o.nmailboxinsize = 0; o.nlinkstatus = s.link & 0xff
      })
      return list.length
    }
    // a = address, b = index, x = subindex, y = where the bytes go, z = the room there
    case 'sdoRead': {
      const s = bus.find(Number(a))
      const bytes = s?.objects.get(key(Number(b), Number(x)))
      if (!s || !bytes) return -NOT_FOUND
      if (bytes.length > Number(z) || bytes.length > reach(y)) return -INVALID_SIZE
      try { writeAt(y, bytes, quiet) } catch { return -INVALID_VALUE }
      return bytes.length
    }
    // y = where the bytes are, z = how many
    case 'sdoWrite': {
      const s = bus.find(Number(a))
      if (!s) return -NOT_FOUND
      let bytes: number[]
      try { bytes = readAt(y, Math.min(Math.max(0, Number(z)), reach(y)), quiet) } catch { return -INVALID_VALUE }
      if (bytes.length !== Number(z)) return -INVALID_SIZE
      s.objects.set(key(Number(b), Number(x)), bytes)
      return bytes.length
    }
  }
  return 0
}

export const ETHERCAT_NATIVES: Record<string, NativeDef> = {
  __fs_ec: fn('__FS_EC', ['op', 'a', 'b', 'c', 'd', 'e'], 'sxxxxx', T.LINT, (fr, c, what, a, b, x, y, z) => op(fr, c, what, a, b, x, y, z), 1),
}
void (null as unknown as Obj)

// ───────── the Structured Text ─────────

/** A block that does its work on a rising edge of bExecute and has the answer on the next call. */
function block(o: { name: string; inputs?: string; timeout?: string; after?: string; outputs?: string; start: string; finish?: string }): string {
  return `
FUNCTION_BLOCK ${o.name}
VAR_INPUT
    sNetId : T_AmsNetId;
${o.inputs ? o.inputs + '\n' : ''}    bExecute : BOOL;
    tTimeout : TIME := ${o.timeout ?? 'DEFAULT_ADS_TIMEOUT'};
${o.after ? o.after + '\n' : ''}END_VAR
VAR_OUTPUT
    bBusy : BOOL;
    bError : BOOL;
    nErrId : UDINT;
${o.outputs ? o.outputs + '\n' : ''}END_VAR
VAR
    {attribute 'hide'} _last : BOOL;
    {attribute 'hide'} _r : LINT;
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

const SLAVE = '    nSlaveAddr : UINT;'
const STATE_OUT = (name: string) => `${name}.deviceState := LINT_TO_BYTE(_r AND 16#FF); ${name}.linkState := LINT_TO_BYTE(SHR(_r, 8) AND 16#FF); ${name}.extendedState := 0;`
const SDO_IN = (buf: string) => `    nSlaveAddr : UINT;
    nSubIndex : BYTE;
    nIndex : WORD;
    ${buf} : PVOID;
    cbBufLen : UDINT;`

export const ETHERCAT_LIB = `
TYPE ST_EcSlaveState :
STRUCT
    deviceState : BYTE;         // EC_DEVICE_STATE_…
    linkState : BYTE;           // EC_LINK_STATE_…, 0 is a good link
    extendedState : BYTE;
END_STRUCT
END_TYPE

TYPE ST_EcSlaveIdentity :
STRUCT
    vendorId : UDINT;
    productCode : UDINT;
    revisionNo : UDINT;
    serialNo : UDINT;
END_STRUCT
END_TYPE

TYPE ST_EcSlaveConfigData :
STRUCT
    nEntries : WORD;
    nAddr : WORD;
    sType : STRING(15);
    sName : STRING(31);
    nDevType : DWORD;
    stSlaveIdentity : ST_EcSlaveIdentity;
    nMailboxOutSize : WORD;
    nMailboxInSize : WORD;
    nLinkStatus : BYTE;
END_STRUCT
END_TYPE

TYPE ST_EcCrcError :
STRUCT
    portA : UDINT;
    portB : UDINT;
    portC : UDINT;
END_STRUCT
END_TYPE

VAR_GLOBAL CONSTANT
    EC_MAX_SLAVES : UINT := 16#FFFF;
    EC_DEVICE_STATE_MASK : BYTE := 16#0F;
    EC_DEVICE_STATE_INIT : BYTE := 16#01;
    EC_DEVICE_STATE_PREOP : BYTE := 16#02;
    EC_DEVICE_STATE_BOOTSTRAP : BYTE := 16#03;
    EC_DEVICE_STATE_SAFEOP : BYTE := 16#04;
    EC_DEVICE_STATE_OP : BYTE := 16#08;
    EC_DEVICE_STATE_ERROR : BYTE := 16#10;
    EC_DEVICE_STATE_INVALID_VPRS : BYTE := 16#20;
    EC_DEVICE_STATE_INITCMD_ERROR : BYTE := 16#40;
    EC_DEVICE_STATE_DISABLED : BYTE := 16#80;
    EC_LINK_STATE_OK : BYTE := 16#00;
    EC_LINK_STATE_NOT_PRESENT : BYTE := 16#01;
    EC_LINK_STATE_LINK_WITHOUT_COMM : BYTE := 16#02;
    EC_LINK_STATE_MISSING_LINK : BYTE := 16#04;
    EC_LINK_STATE_ADDITIONAL_LINK : BYTE := 16#08;
    EC_LINK_STATE_PORT_A : BYTE := 16#10;
    EC_LINK_STATE_PORT_B : BYTE := 16#20;
    EC_LINK_STATE_PORT_C : BYTE := 16#40;
    EC_LINK_STATE_PORT_D : BYTE := 16#80;
END_VAR

// A state as text: 'OP', or 'INIT Slave not present' when more than one thing is to be said.
FUNCTION F_ConvStateToString : STRING
VAR_INPUT
    nState : WORD;              // the device state in the low byte, the link state in the high byte
END_VAR
VAR
    n : WORD;
END_VAR
n := nState AND 16#000F;
IF n = 1 THEN F_ConvStateToString := 'INIT ';
ELSIF n = 2 THEN F_ConvStateToString := 'PREOP ';
ELSIF n = 3 THEN F_ConvStateToString := 'BOOT ';
ELSIF n = 4 THEN F_ConvStateToString := 'SAFEOP ';
ELSIF n = 8 THEN F_ConvStateToString := 'OP ';
END_IF
IF (nState AND 16#0010) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave signals error '); END_IF
IF (nState AND 16#0020) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Invalid vendorId, productCode... read '); END_IF
IF (nState AND 16#0040) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Initialization error occurred '); END_IF
IF (nState AND 16#0080) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave disabled '); END_IF
IF (nState AND 16#0100) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave not present '); END_IF
IF (nState AND 16#0200) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave signals link error '); END_IF
IF (nState AND 16#0400) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave signals missing link '); END_IF
IF (nState AND 16#0800) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Slave signals unexpected link '); END_IF
IF (nState AND 16#1000) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Communication port A '); END_IF
IF (nState AND 16#2000) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Communication port B '); END_IF
IF (nState AND 16#4000) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Communication port C '); END_IF
IF (nState AND 16#8000) <> 0 THEN F_ConvStateToString := CONCAT(F_ConvStateToString, 'Communication port D '); END_IF
IF F_ConvStateToString = '' THEN F_ConvStateToString := ' '; END_IF
END_FUNCTION

FUNCTION F_ConvSlaveStateToString : STRING
VAR_INPUT
    state : ST_EcSlaveState;
END_VAR
F_ConvSlaveStateToString := F_ConvStateToString(BYTE_TO_WORD(state.deviceState) OR SHL(BYTE_TO_WORD(state.linkState), 8));
END_FUNCTION

// A Beckhoff product code as the name on the terminal: 'EL6731-0000-0017'. The series is known for
// EL, EK and EP; for anything else the code is given as a number.
FUNCTION F_ConvProductCodeToString : STRING
VAR_INPUT
    stSlaveIdentity : ST_EcSlaveIdentity;
END_VAR
VAR
    series : UDINT;
    name : STRING(8);
END_VAR
series := stSlaveIdentity.productCode AND 16#FFFF;
IF series = 16#3052 THEN name := 'EL';
ELSIF series = 16#2C52 THEN name := 'EK';
ELSIF series = 16#4052 THEN name := 'EP';
ELSE
    F_ConvProductCodeToString := CONCAT('16#', DWORD_TO_HEXSTR(stSlaveIdentity.productCode, 8, FALSE));
    RETURN;
END_IF
F_ConvProductCodeToString := CONCAT(name, UDINT_TO_STRING(SHR(stSlaveIdentity.productCode, 16)));
F_ConvProductCodeToString := CONCAT(F_ConvProductCodeToString, CONCAT('-', DWORD_TO_DECSTR(stSlaveIdentity.revisionNo AND 16#FFFF, 4)));
F_ConvProductCodeToString := CONCAT(F_ConvProductCodeToString, CONCAT('-', DWORD_TO_DECSTR(SHR(stSlaveIdentity.revisionNo, 16), 4)));
END_FUNCTION

// Is this a Beckhoff device?
FUNCTION F_CheckVendorId : BOOL
VAR_INPUT
    stSlaveIdentity : ST_EcSlaveIdentity;
END_VAR
F_CheckVendorId := stSlaveIdentity.vendorId = 2;
END_FUNCTION
${block({
  name: 'FB_EcGetMasterState',
  outputs: '    state : WORD;',
  start: `_r := __FS_EC('master');`,
  finish: 'state := LINT_TO_WORD(_r);',
})}${block({
  name: 'FB_EcSetMasterState',
  timeout: 'T#10S',
  after: '    reqState : WORD;',
  outputs: '    currState : WORD;',
  start: `_r := __FS_EC('setMaster', reqState);`,
  finish: 'currState := LINT_TO_WORD(_r);',
})}${block({
  name: 'FB_EcReqMasterState',
  after: '    state : WORD;',
  start: `_r := __FS_EC('setMaster', state);`,
})}${block({
  name: 'FB_EcGetSlaveCount',
  outputs: '    nSlaves : UINT;',
  start: `_r := __FS_EC('count');`,
  finish: 'nSlaves := LINT_TO_UINT(_r);',
})}${block({
  name: 'FB_EcGetSlaveState',
  inputs: SLAVE,
  outputs: '    state : ST_EcSlaveState;',
  start: `_r := __FS_EC('state', nSlaveAddr);`,
  finish: STATE_OUT('state'),
})}${block({
  name: 'FB_EcSetSlaveState',
  inputs: SLAVE,
  timeout: 'T#10S',
  after: '    reqState : WORD;',
  outputs: '    currState : ST_EcSlaveState;',
  start: `_r := __FS_EC('setState', nSlaveAddr, reqState);`,
  finish: STATE_OUT('currState'),
})}${block({
  name: 'FB_EcReqSlaveState',
  inputs: SLAVE,
  after: '    state : WORD;',
  start: `_r := __FS_EC('setState', nSlaveAddr, state);`,
})}${block({
  name: 'FB_EcGetAllSlaveStates',
  inputs: `    pStateBuf : POINTER TO ARRAY[0..EC_MAX_SLAVES] OF ST_EcSlaveState;
    cbBufLen : UDINT;`,
  outputs: '    nSlaves : UINT;',
  start: `_r := __FS_EC('allStates', pStateBuf, cbBufLen);`,
  finish: 'nSlaves := LINT_TO_UINT(_r);',
})}${block({
  name: 'FB_EcGetConfSlaves',
  inputs: `    pArrEcConfSlaveInfo : POINTER TO ARRAY[0..EC_MAX_SLAVES] OF ST_EcSlaveConfigData;
    cbBufLen : UDINT;`,
  // the manual calls the error number nErrId; code written against the library uses nErrorId, so both are there
  outputs: '    nSlaves : UINT;\n    nErrorId : UDINT;',
  start: `nErrorId := 0;
    _r := __FS_EC('conf', pArrEcConfSlaveInfo, cbBufLen, SIZEOF(ST_EcSlaveConfigData));
    IF _r < 0 THEN nErrorId := LINT_TO_UDINT(-_r); END_IF`,
  finish: 'nSlaves := LINT_TO_UINT(_r);',
})}${block({
  name: 'FB_EcGetSlaveIdentity',
  inputs: SLAVE,
  outputs: '    identity : ST_EcSlaveIdentity;',
  start: `_r := __FS_EC('identity', nSlaveAddr, 0);`,
  finish: `identity.vendorId := LINT_TO_UDINT(_r);
        identity.productCode := LINT_TO_UDINT(__FS_EC('identity', nSlaveAddr, 1));
        identity.revisionNo := LINT_TO_UDINT(__FS_EC('identity', nSlaveAddr, 2));
        identity.serialNo := LINT_TO_UDINT(__FS_EC('identity', nSlaveAddr, 3));`,
})}${block({
  name: 'FB_EcGetSlaveCrcError',
  inputs: SLAVE,
  outputs: '    crcError : ST_EcCrcError;',
  start: `_r := __FS_EC('crc', nSlaveAddr, 0);`,
  finish: `crcError.portA := LINT_TO_UDINT(_r);
        crcError.portB := LINT_TO_UDINT(__FS_EC('crc', nSlaveAddr, 1));
        crcError.portC := LINT_TO_UDINT(__FS_EC('crc', nSlaveAddr, 2));`,
})}${block({
  name: 'FB_EcGetAllSlaveCrcErrors',
  inputs: `    pCrcErrorBuf : POINTER TO ARRAY[0..EC_MAX_SLAVES] OF DWORD;
    cbBufLen : UDINT;`,
  outputs: '    nSlaves : UINT;',
  start: `_r := __FS_EC('allCrc', pCrcErrorBuf, cbBufLen);`,
  finish: 'nSlaves := LINT_TO_UINT(_r);',
})}${block({
  name: 'FB_EcCoeSdoRead',
  inputs: SDO_IN('pDstBuf'),
  outputs: '    cbRead : UDINT;',
  start: `cbRead := 0;
    _r := __FS_EC('sdoRead', nSlaveAddr, nIndex, nSubIndex, pDstBuf, cbBufLen);`,
  finish: 'cbRead := LINT_TO_UDINT(_r);',
})}${block({
  name: 'FB_EcCoeSdoReadEx',
  inputs: SDO_IN('pDstBuf'),
  after: '    bCompleteAccess : BOOL;',
  outputs: '    cbRead : UDINT;',
  start: `cbRead := 0;
    _r := __FS_EC('sdoRead', nSlaveAddr, nIndex, nSubIndex, pDstBuf, cbBufLen);`,
  finish: 'cbRead := LINT_TO_UDINT(_r);',
})}${block({
  name: 'FB_EcCoeSdoWrite',
  inputs: SDO_IN('pSrcBuf'),
  start: `_r := __FS_EC('sdoWrite', nSlaveAddr, nIndex, nSubIndex, pSrcBuf, cbBufLen);`,
})}${block({
  name: 'FB_EcCoeSdoWriteEx',
  inputs: SDO_IN('pSrcBuf'),
  after: '    bCompleteAccess : BOOL;',
  start: `_r := __FS_EC('sdoWrite', nSlaveAddr, nIndex, nSubIndex, pSrcBuf, cbBufLen);`,
})}`
