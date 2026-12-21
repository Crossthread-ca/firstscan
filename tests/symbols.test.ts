import { describe, expect, it } from 'vitest'
import { definitionAt, nameAt, searchFiles, symbolsIn } from '../src/ide/symbols'

const VALVE = `FUNCTION_BLOCK FB_Valve EXTENDS FB_Base
VAR_INPUT
    bOpen, bClose : BOOL;   // commands
END_VAR
VAR
    tmr : TON := (PT := T#1S);
END_VAR
tmr(IN := bOpen);

METHOD PUBLIC Reset : BOOL
VAR_INPUT
    bOpen : BOOL;
END_VAR
Reset := bOpen;
END_METHOD
PROPERTY State : E_State
GET
State := E_State.Idle;
END_GET
END_PROPERTY
END_FUNCTION_BLOCK
`
const TYPES = 'TYPE E_State :\n(\n    Idle := 0, // rest\n    Run\n) INT;\nEND_TYPE\nTYPE ST_A :\nSTRUCT\n    fX, fY : REAL;\nEND_STRUCT\nEND_TYPE\n'
const GVL = 'VAR_GLOBAL CONSTANT\n    cMax : INT := 3;\n    bLamp AT %Q* : BOOL;\nEND_VAR\n'
const MAIN = 'PROGRAM MAIN\nVAR\n    fbValve : FB_Valve;\n    a : ARRAY[0..1] OF ST_A;\nEND_VAR\nfbValve.Reset(bOpen := TRUE);\na[0].fY := GVL.cMax;\nfbValve.nBase := cMax;\nEND_PROGRAM\n'
const BASE = 'FUNCTION_BLOCK FB_Base\nVAR\n    nBase : INT;\nEND_VAR\nEND_FUNCTION_BLOCK\n'
const files = [['MAIN', MAIN], ['FB_Valve', VALVE], ['Types', TYPES], ['GVL', GVL], ['FB_Base', BASE]].map(([name, text]) => ({ id: name, name, text }))
const owners = (chain: string) => ({ fbValve: ['FB_Valve', 'FB_Base'], 'a[0]': ['ST_A'], '': [] } as Record<string, string[]>)[chain] ?? []
const find = (file: string, needle: string, offset = 0, own = owners) => {
  const text = files.find(f => f.id === file)!.text
  const p = definitionAt(files, file, text.indexOf(needle) + offset, own)
  return p && `${p.file}:${p.symbol.line} ${p.symbol.kind} ${p.symbol.name}`
}

describe('finding declarations', () => {
  it('lists what a file declares', () => {
    expect(symbolsIn(VALVE).map(s => `${s.kind} ${[s.owner, s.member, s.name].filter(Boolean).join('.')}`)).toEqual([
      'function block FB_Valve', 'variable FB_Valve.bOpen', 'variable FB_Valve.bClose', 'variable FB_Valve.tmr',
      'method FB_Valve.Reset', 'variable FB_Valve.Reset.bOpen', 'property FB_Valve.State'])
    expect(symbolsIn(TYPES).map(s => `${s.kind} ${s.owner} ${s.name}`)).toEqual(['type  E_State', 'enum value E_State Idle', 'enum value E_State Run', 'type  ST_A', 'field ST_A fX', 'field ST_A fY'])
    expect(symbolsIn(GVL).map(s => s.name)).toEqual(['cMax', 'bLamp'])
    // half a file does not throw
    for (let i = 0; i < VALVE.length; i += 7) symbolsIn(VALVE.slice(0, i))
  })
  it('goes to the innermost one', () => {
    expect(find('FB_Valve', 'Reset := bOpen', 10)).toBe('FB_Valve:12 variable bOpen')
    expect(find('FB_Valve', 'IN := bOpen', 7)).toBe('FB_Valve:3 variable bOpen')
  })
  it('follows members, lists and types', () => {
    expect(find('MAIN', '.Reset', 2)).toBe('FB_Valve:10 method Reset')
    expect(find('MAIN', '.fY', 1)).toBe('Types:9 field fY')
    expect(find('MAIN', '.nBase', 1)).toBe('FB_Base:3 variable nBase')
    expect(find('MAIN', 'GVL.cMax', 5)).toBe('GVL:2 variable cMax')
    expect(find('MAIN', ':= cMax', 4)).toBe('GVL:2 variable cMax')
    expect(find('MAIN', ': FB_Valve', 4)).toBe('FB_Valve:1 function block FB_Valve')
    expect(find('FB_Valve', 'E_State.Idle', 9)).toBe('Types:3 enum value Idle')
    expect(find('FB_Valve', ': E_State', 4)).toBe('Types:1 type E_State')
    expect(find('MAIN', ': ARRAY', 3)).toBeNull()
  })
  it('reads the name under the cursor', () => {
    expect(nameAt('  x := a[1].b.cc + 1;', 15)).toEqual({ name: 'cc', chain: 'a[1].b', from: 14, to: 16 })
    expect(nameAt('1 + 2', 0)).toBeNull()
  })
  it('searches all files', () => {
    expect(searchFiles(files, 'CMAX', false).map(h => `${h.file}:${h.line}`)).toEqual(['MAIN:7', 'MAIN:8', 'GVL:2'])
    expect(searchFiles(files, 'Max', true)).toEqual([])
    expect(searchFiles(files, 'a[0]', false)).toHaveLength(1)
  })
})
