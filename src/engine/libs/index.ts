// The libraries FirstScan can add to a project, beyond the standard blocks that are always
// there (prelude.ts). Each is Structured Text that is compiled together with the project,
// but only when the project mentions one of the library's names: a project that uses no
// motion blocks does not pay for the motion library.

import { JSON_LIB } from './json'
import { MC2 } from './mc2'
import { MQTT_LIB } from './mqtt'
import { TCPIP_LIB } from './tcpip'
import { XML_LIB } from './xml'
import { ETHERCAT_LIB } from './ethercat'
import { EVENT_LIB } from './eventlogger'
import { OPCUA_LIB } from './opcua'
import { SYSFILE_LIB } from './sysfile'
import { TESTFW_LIB } from './testframework'
import { UTILITIES } from './utilities'
import { PRELUDE } from '../prelude'

export interface Library {
  /** Shown as the file name in messages about the library itself. */
  file: string
  /** The Beckhoff libraries whose blocks this stands in for. */
  covers: string[]
  text: string
  /** Libraries this one uses. */
  needs: Library[]
  /** Everything it declares, in lower case. */
  names: Set<string>
  /** The same names as they are written, for lists a person reads. */
  rawNames: string[]
}

/** The names a piece of library source declares: blocks, functions, types, enum members, globals. */
export function declared(text: string): Map<string, string> {
  const names = new Map<string, string>()
  const add = (n: string) => { if (!n.startsWith('_')) names.set(n.toLowerCase(), n) }
  for (const m of text.matchAll(/^\s*(?:FUNCTION_BLOCK|FUNCTION|TYPE|INTERFACE)\s+([A-Za-z_]\w*)/gim)) add(m[1])
  // enum members: TYPE X : ( A := 1, B, C ) …
  for (const m of text.matchAll(/^\s*TYPE\s+\w+\s*:\s*\(([^)]*)\)/gim)) for (const part of m[1].split(',')) { const n = /[A-Za-z_]\w*/.exec(part); if (n) add(n[0]) }
  for (const m of text.matchAll(/^\s*VAR_GLOBAL\b[^\n]*\n([\s\S]*?)^\s*END_VAR/gim)) for (const v of m[1].matchAll(/^\s*(?:\{[^}]*\}\s*)*([A-Za-z_]\w*)\s*:/gm)) add(v[1])
  return names
}

function library(file: string, covers: string[], text: string, needs: Library[] = []): Library {
  const names = declared(text)
  return { file, covers, text, needs, names: new Set(names.keys()), rawNames: [...names.values()] }
}

const utilities = library('(Tc2_Utilities)', ['Tc2_System', 'Tc2_Utilities', 'Tc3_Module'], UTILITIES)
const mc2 = library('(Tc2_MC2)', ['Tc2_MC2', 'Tc2_MC2_Drive'], MC2)
const json = library('(Tc3_JsonXml)', ['Tc3_JsonXml'], JSON_LIB)
const mqtt = library('(Tc3_IotBase)', ['Tc3_IotBase'], MQTT_LIB)
const tcpip = library('(Tc2_TcpIp)', ['Tc2_TcpIp'], TCPIP_LIB)
const xml = library('(Tc3_JsonXml, XML)', ['Tc3_JsonXml'], XML_LIB)
const ethercat = library('(Tc2_EtherCAT)', ['Tc2_EtherCAT'], ETHERCAT_LIB)
const events = library('(Tc3_EventLogger)', ['Tc3_EventLogger'], EVENT_LIB)

const testfw = library('(Tc3_PlcTestFramework)', ['Tc3_PlcTestFramework'], TESTFW_LIB)

const sysfile = library('(SysFile)', ['SysFile', 'SysTypes', 'CmpErrors'], SYSFILE_LIB)

const opcua = library('(Tc3_PLCopen_OpcUa)', ['Tc3_PLCopen_OpcUa'], OPCUA_LIB)

export const LIBRARIES: Library[] = [utilities, mc2, json, mqtt, tcpip, xml, ethercat, events, testfw, sysfile, opcua]

const preludeNames = new Set(declared(PRELUDE).keys())

/** Is this the name of something FirstScan has built in: a standard block or type, or one of a library? */
export function isBuiltInName(name: string): boolean {
  const n = name.toLowerCase()
  return preludeNames.has(n) || LIBRARIES.some(l => l.names.has(n))
}

/** The libraries a project needs, in the order they have to be compiled. */
export function librariesFor(files: { text: string }[]): Library[] {
  const words = new Set<string>()
  for (const f of files) for (const m of f.text.matchAll(/[A-Za-z_]\w*/g)) words.add(m[0].toLowerCase())
  const wanted = new Set<Library>()
  const want = (lib: Library) => { if (wanted.has(lib)) return; lib.needs.forEach(want); wanted.add(lib) }
  for (const lib of LIBRARIES) {
    for (const n of lib.names) if (words.has(n)) { want(lib); break }
  }
  return LIBRARIES.filter(l => wanted.has(l))
}
