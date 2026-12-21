// The robot cell alone, stepped by hand: for pictures and clips that come out the same every time.
import '@fontsource-variable/manrope'
import '@fontsource-variable/jetbrains-mono'
import '../../src/style.css'
import '../../src/robot/robot.css'
import { exampleById, exampleFiles } from '../../src/examples'
import { Plc } from '../../src/engine/plc'
import type { RobotModel } from '../../src/scenes/robot'
import { mountRobot3d } from '../../src/scenes/robot3d'

const ex = exampleById('robot')!
const plc = new Plc(exampleFiles(ex).map(f => ({ name: f.name + '.st', text: f.text })))
const m = ex.scene!.model() as RobotModel
m.reset()
const by = new Map(plc.io.map(p => [p.key, p.sym]))
const io = { in: (n: string, v: any) => { by.get(n.toLowerCase())?.set!(v) }, out: (n: string) => by.get(n.toLowerCase())?.get() ?? false }
const view = mountRobot3d(document.getElementById('stage')!, m)
let clock = 0
Object.assign(window as any, {
  m, plc, view,
  /** Let the PLC run for so many seconds without drawing. */
  run(s: number) { for (let i = 0; i < Math.round(s * 100); i++) { m.step(10, io); plc.scan() } },
  /** Advance by one picture of 1/fps s and draw it. */
  frame(fps = 60) { clock += 1000 / fps; const until = clock / 1000; while (this.simmed < until) { m.step(10, io); plc.scan(); this.simmed += 0.01 } view.render(clock) },
  simmed: 0,
})
