import { describe, expect, it } from 'vitest'
import { importFiles } from '../src/engine/loader'
import { Plc } from '../src/engine/plc'
import { newProjectFiles, newTcFile, plcprojAdd, plcprojRemove, plcprojRename, SaveError, saveTcFile } from '../src/engine/tcsave'
import { exportUnit, importTcFile, plcprojFiles } from '../src/engine/tcxml'

const FILE = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4024.12">
  <POU Name="FB_Lamp" Id="{d14d6247-3ce3-459f-be22-6ee3520279ed}" SpecialFunc="None">
    <Declaration><![CDATA[// A lamp
FUNCTION_BLOCK FB_Lamp
VAR
    _n : INT;
END_VAR
// ends the declaration]]></Declaration>
    <Implementation>
      <ST><![CDATA[// starts the body
_n := _n + 1;

// ends the body]]></ST>
    </Implementation>
    <Folder Name="Helpers" Id="{00000000-3ce3-459f-be22-6ee3520279ed}" />
    <Method Name="Reset" Id="{351baac4-80f0-4844-87bd-6da6e16d230c}" FolderPath="Helpers\\">
      <Declaration><![CDATA[{attribute 'hide'}
// Back to zero
METHOD Reset : BOOL
VAR_INPUT
END_VAR
]]></Declaration>
      <Implementation>
        <ST><![CDATA[_n := 0;]]></ST>
      </Implementation>
    </Method>
    <Method Name="Draw" Id="{11111111-80f0-4844-87bd-6da6e16d230c}">
      <Declaration><![CDATA[METHOD Draw]]></Declaration>
      <Implementation>
        <CFC><XmlArchive><Data>kept</Data></XmlArchive></CFC>
      </Implementation>
    </Method>
    <Property Name="Count" Id="{5ab75d88-531b-0f5c-04d0-62ece679400b}">
      <Declaration><![CDATA[PROPERTY Count : INT]]></Declaration>
      <Get Name="Get" Id="{0c01b331-2779-0f7f-3e7e-ba7ae1d77df4}">
        <Declaration><![CDATA[VAR
END_VAR
]]></Declaration>
        <Implementation>
          <ST><![CDATA[Count := _n;]]></ST>
        </Implementation>
      </Get>
    </Property>
    <LineIds Name="FB_Lamp">
      <LineId Id="9" Count="0" />
    </LineIds>
    <LineIds Name="FB_Lamp.Reset">
      <LineId Id="5" Count="0" />
    </LineIds>
  </POU>
</TcPlcObject>`

const textOf = (xml: string) => { const u = importTcFile(xml); if ('error' in u) throw new Error(u.error); return u.text }
const edit = (from: string, to: string, xml = FILE) => { const t = textOf(xml); expect(t).toContain(from); return saveTcFile(xml, t.replace(from, () => to)) }

describe('saving into a TwinCAT file', () => {
  it('leaves an unchanged file as it is, byte for byte', () => {
    expect(saveTcFile(FILE, textOf(FILE))).toBe(FILE)
    expect(saveTcFile(FILE, textOf(FILE) + '\n\n')).toBe(FILE)
  })

  it('changes only the body that was edited, and drops only its line numbers', () => {
    const out = edit('_n := 0;', '_n := 0;\nReset := TRUE;')
    const lineIds = '    <LineIds Name="FB_Lamp.Reset">\n      <LineId Id="5" Count="0" />\n    </LineIds>\n'
    expect(out).toBe(FILE.replace('<![CDATA[_n := 0;]]>', '<![CDATA[_n := 0;\nReset := TRUE;]]>').replace(lineIds, ''))
  })

  it('keeps comments on the side of the border they were on', () => {
    expect(edit('_n := _n + 1;', '_n := _n + 2;')).toContain('// ends the declaration]]></Declaration>')
    expect(edit('_n := _n + 1;', '_n := _n + 2;')).toContain('<![CDATA[// starts the body\n_n := _n + 2;\n\n// ends the body]]>')
    // also when the comment itself is edited
    expect(edit('// ends the declaration', '// new\n// ends the declaration')).toContain('END_VAR\n// new\n// ends the declaration]]></Declaration>')
    // attributes and comments above a method belong to it
    expect(edit('// Back to zero', '// Back to 0')).toContain(`<![CDATA[{attribute 'hide'}\n// Back to 0\nMETHOD Reset`)
  })

  it('adds, renames and removes methods', () => {
    const added = edit('END_FUNCTION_BLOCK', '\n// Twice\nMETHOD Twice : INT\nTwice := _n * 2;\nEND_METHOD\nEND_FUNCTION_BLOCK')
    expect(added).toMatch(/<\/Property>\n    <Method Name="Twice" Id="\{[-0-9a-f]{36}\}">\n      <Declaration><!\[CDATA\[\/\/ Twice\nMETHOD Twice : INT\]\]>/)
    expect(textOf(added)).toContain('Twice := _n * 2;\nEND_METHOD')
    const renamed = edit('METHOD Reset', 'METHOD Clear')
    expect(renamed).toContain('<Method Name="Clear" Id="{351baac4-80f0-4844-87bd-6da6e16d230c}" FolderPath="Helpers\\">')
    const t = textOf(FILE), from = t.indexOf('{attribute'), to = t.indexOf('END_METHOD', from) + 'END_METHOD'.length
    const removed = saveTcFile(FILE, t.slice(0, from) + t.slice(to))
    expect(removed).not.toContain('Reset')
    expect(removed).toContain('Name="Draw"')
  })

  it('adds and removes the SET of a property', () => {
    const out = edit('END_GET', 'END_GET\nSET\n_n := Count;\nEND_SET')
    expect(textOf(out)).toContain('SET\nVAR\nEND_VAR\n_n := Count;\nEND_SET')
    expect(out).toContain('{0c01b331-2779-0f7f-3e7e-ba7ae1d77df4}')
    expect(textOf(saveTcFile(out, textOf(out).replace(/SET\n[\s\S]*END_SET\n/, '')))).toBe(textOf(FILE))
  })

  it('renames the object with its declaration', () => {
    const out = edit('FUNCTION_BLOCK FB_Lamp', 'FUNCTION_BLOCK FB_Light')
    expect(out).toContain('<POU Name="FB_Light" Id="{d14d6247-3ce3-459f-be22-6ee3520279ed}"')
    expect(out).not.toContain('LineIds')
  })

  it('never replaces a drawing with text', () => {
    expect(edit('_n := 0;', '_n := 5;')).toContain('<CFC><XmlArchive><Data>kept</Data></XmlArchive></CFC>')
    expect(() => edit('METHOD Draw', 'METHOD Draw\n_n := 1;')).toThrow(/written in CFC/)
  })

  it('saves code that does not compile yet', () => {
    expect(edit('_n := 0;', 'IF _n > THEN\n  _n := ;')).toContain('IF _n > THEN\n  _n := ;]]>')
  })

  it('refuses what a TwinCAT file has no place for, and names the line', () => {
    const line = (from: string, to: string) => { try { edit(from, to) } catch (e) { expect(e).toBeInstanceOf(SaveError); return [(e as SaveError).line, (e as Error).message] as const } throw new Error('it was saved') }
    expect(line('END_FUNCTION_BLOCK', '// lost\nEND_FUNCTION_BLOCK')[1]).toMatch(/after the last method/)
    expect(line('END_FUNCTION_BLOCK\n', 'END_FUNCTION_BLOCK\nPROGRAM P\nEND_PROGRAM\n')[1]).toMatch(/holds one object/)
    const [at, why] = line('_n := 0;\nEND_METHOD', '_n := 0;')
    expect(why).toMatch(/METHOD Reset is never closed with END_METHOD/)
    expect(textOf(FILE).split('\n')[at - 1]).toContain('METHOD Reset')
    expect(line('END_VAR\n// ends', '// ends')[1]).toMatch(/never closed with END_VAR/)
    // saved like this, the methods below would have become part of the comment
    const open = line('_n := _n + 1;', '_n := _n + 1; (* later')
    expect(open).toEqual([8, 'This comment is never closed, so it would take everything after it along'])
    expect(line('// Back to zero', '{ // Back to zero')[1]).toMatch(/closed/)
  })

  it('takes no code in an interface', () => {
    const itf = exportUnit('I_A', 'INTERFACE I_A\nPROPERTY P : INT\nGET\nEND_GET\nEND_PROPERTY\nMETHOD M : BOOL\nEND_METHOD\nEND_INTERFACE\n')[0].xml
    expect(() => edit('END_GET', 'P := 1;\nEND_GET', itf)).toThrow(/An interface only declares/)
    expect(edit('METHOD M : BOOL', 'METHOD M : INT', itf)).toContain('METHOD M : INT')
  })

  it('writes the line ends the file has', () => {
    const crlf = FILE.replace(/\n/g, '\r\n')
    const out = edit('_n := 0;', '_n := 0;\nReset := TRUE;', crlf)
    expect(out.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
  })

  it('saves lists and types whole', () => {
    const gvl = exportUnit('GVL', 'VAR_GLOBAL\n    a : INT;\nEND_VAR\n')[0].xml
    expect(textOf(saveTcFile(gvl, 'VAR_GLOBAL\n    a : INT := 3; // three\nEND_VAR\n'))).toContain('a : INT := 3; // three')
    const dut = exportUnit('E_Step', 'TYPE E_Step :\n(\n    A,\n    B\n);\nEND_TYPE\n')[0].xml
    expect(saveTcFile(dut, 'TYPE E_Phase :\n(\n    A\n);\nEND_TYPE\n')).toContain('<DUT Name="E_Phase"')
    expect(() => saveTcFile(dut, 'TYPE A : INT; END_TYPE\nTYPE B : INT; END_TYPE')).toThrow(/holds one object/)
  })
})

describe('new TwinCAT files and the project file', () => {
  it('makes a file for one object, attributes of its methods included', () => {
    const f = newTcFile('FB_A', "FUNCTION_BLOCK FB_A\nVAR\nEND_VAR\n\n{attribute 'hide'}\nMETHOD M\nEND_METHOD\nEND_FUNCTION_BLOCK\n")
    expect([f.folder, f.name, f.ext]).toEqual(['POUs', 'FB_A', 'TcPOU'])
    expect(f.xml).toContain("<![CDATA[{attribute 'hide'}\nMETHOD M]]>")
    expect(() => newTcFile('X', 'TYPE A : INT; END_TYPE\nPROGRAM P\nEND_PROGRAM')).toThrow(/2 objects/)
  })

  it('makes a project that runs, and lists, renames and removes objects in it', () => {
    const p = newProjectFiles('Line1')
    const r = importFiles(p)
    expect(r.files.map(f => f.name)).toEqual(['MAIN'])
    const plc = new Plc(r.files.map(f => ({ name: f.name + '.st', text: f.text })))
    expect(plc.ok).toBe(true)
    plc.scan(); plc.scan()
    expect(plc.lookup('MAIN.nCycles')!.get()).toBe(2)
    const xml = p[0].text
    const added = plcprojAdd(xml, 'POUs/Valves/FB_Valve.TcPOU')
    expect(plcprojFiles(added)).toEqual([...plcprojFiles(xml), 'POUs/Valves/FB_Valve.TcPOU'])
    expect(added).toContain('<Folder Include="POUs\\Valves" />')
    expect(added.match(/<Folder Include="POUs" \/>/g)).toHaveLength(1)
    expect(plcprojAdd(added, 'POUs/Valves/FB_Valve.TcPOU')).toBe(added)
    expect(plcprojFiles(plcprojRename(added, 'POUs/Valves/FB_Valve.TcPOU', 'POUs/FB_V.TcPOU'))).toContain('POUs/FB_V.TcPOU')
    expect(plcprojFiles(plcprojRemove(added, 'POUs/Valves/FB_Valve.TcPOU'))).toEqual(plcprojFiles(xml))
  })
})
