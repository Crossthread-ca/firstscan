import { describe, expect, it } from 'vitest'
import { exportUnit, importTcFile, parseXml } from '../src/engine/tcxml'
import { Plc } from '../src/engine/plc'
import { EXAMPLES, exampleFiles } from '../src/examples'

const TC_POU = `﻿<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4024.12">
  <POU Name="FB_Lamp" Id="{d14d6247-3ce3-459f-be22-6ee3520279ed}" SpecialFunc="None">
    <Declaration><![CDATA[FUNCTION_BLOCK FB_Lamp
VAR_INPUT
    bSwitch : BOOL;
END_VAR
VAR_OUTPUT
    bOn : BOOL;
END_VAR
VAR
    _nCount : INT;
END_VAR]]></Declaration>
    <Implementation>
      <ST><![CDATA[IF bSwitch AND NOT bOn THEN
    _nCount := _nCount + 1;
END_IF
bOn := bSwitch;]]></ST>
    </Implementation>
    <Method Name="Reset" Id="{351baac4-80f0-4844-87bd-6da6e16d230c}">
      <Declaration><![CDATA[METHOD Reset : BOOL
VAR_INPUT
END_VAR
]]></Declaration>
      <Implementation>
        <ST><![CDATA[_nCount := 0;
Reset := TRUE;]]></ST>
      </Implementation>
    </Method>
    <Property Name="Count" Id="{5ab75d88-531b-0f5c-04d0-62ece679400b}">
      <Declaration><![CDATA[PROPERTY Count : INT]]></Declaration>
      <Get Name="Get" Id="{0c01b331-2779-0f7f-3e7e-ba7ae1d77df4}">
        <Declaration><![CDATA[VAR
END_VAR
]]></Declaration>
        <Implementation>
          <ST><![CDATA[Count := _nCount;]]></ST>
        </Implementation>
      </Get>
    </Property>
  </POU>
</TcPlcObject>`

describe('TwinCAT files', () => {
  it('reads a .TcPOU with a method and a property and runs it', () => {
    const u = importTcFile(TC_POU, 'FB_Lamp.TcPOU')
    if ('error' in u) throw new Error(u.error)
    expect(u.name).toBe('FB_Lamp')
    expect(u.text).toContain('END_METHOD')
    expect(u.text.trimEnd().endsWith('END_FUNCTION_BLOCK')).toBe(true)
    const plc = new Plc([
      { name: 'FB_Lamp.st', text: u.text },
      { name: 'MAIN.st', text: 'PROGRAM MAIN\nVAR lamp : FB_Lamp; s : BOOL; n : INT; END_VAR\ns := NOT s;\nlamp(bSwitch := s);\nn := lamp.Count;\nEND_PROGRAM' },
    ])
    expect(plc.diags).toEqual([])
    for (let i = 0; i < 6; i++) plc.scan()
    expect(plc.lookup('MAIN.n')!.get()).toBe(3)
  })

  it('says so when a file is not a TwinCAT object or is not Structured Text', () => {
    expect(importTcFile('<html></html>', 'x.TcPOU')).toHaveProperty('error')
    const ladder = TC_POU.replace(/<Implementation>\s*<ST>[\s\S]*?<\/ST>\s*<\/Implementation>/, '<Implementation><NWL><XmlArchive/></NWL></Implementation>')
    const u = importTcFile(ladder)
    if ('error' in u) throw new Error(u.error)
    expect(u.warnings[0]).toMatch(/ladder/)
  })

  it('writes files that read back to code that behaves the same', () => {
    for (const ex of EXAMPLES) {
      const files = exampleFiles(ex)
      const back: { name: string; text: string }[] = []
      for (const f of files) {
        const exported = exportUnit(f.name, f.text)
        expect(exported.length, `${ex.id}/${f.name}`).toBeGreaterThan(0)
        for (const e of exported) {
          expect(parseXml(e.xml)?.tag).toBe('TcPlcObject')
          const u = importTcFile(e.xml, e.path)
          if ('error' in u) throw new Error(u.error)
          expect(u.warnings).toEqual([])
          back.push({ name: u.name + '.st', text: u.text })
        }
      }
      const a = new Plc(files.map(f => ({ name: f.name + '.st', text: f.text })))
      const b = new Plc(back)
      expect(b.diags.filter(d => d.severity === 'error'), ex.id).toEqual([])
      if (ex.id === 'bugs') continue
      for (let i = 0; i < 700; i++) { a.scan(); b.scan() }
      for (const path of ex.scope) expect(b.lookup(path)!.get(), `${ex.id} ${path}`).toEqual(a.lookup(path)!.get())
    }
  })

  it('puts each kind of object in its usual folder', () => {
    const pumps = EXAMPLES.find(e => e.id === 'pumps')!.files.find(f => f.name === 'Pumps')!
    expect(exportUnit('Pumps', pumps.text).map(f => f.path)).toEqual(['ITFs/I_Device.TcIO', 'POUs/FB_Pump.TcPOU', 'POUs/FB_CountingPump.TcPOU'])
    const tank = EXAMPLES.find(e => e.id === 'tank')!
    expect(exportUnit('MAIN', tank.files[0].text).map(f => f.path)).toEqual(['DUTs/E_Step.TcDUT', 'POUs/MAIN.TcPOU'])
    expect(exportUnit('GVL_IO', tank.scene!.ioFile).map(f => f.path)).toEqual(['GVLs/GVL_IO.TcGVL'])
    const xml = exportUnit('Pumps', pumps.text)[1].xml
    expect(xml).toContain('<Method Name="Switch"')
    expect(xml).toContain('<Property Name="Hours"')
    expect(xml).toMatch(/<Declaration><!\[CDATA\[FUNCTION_BLOCK FB_Pump IMPLEMENTS I_Device/)
  })
})
