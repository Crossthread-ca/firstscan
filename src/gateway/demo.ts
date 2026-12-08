// The demo set-up: one simulated PLC running the pump station, with history and alarms configured.

import { EXAMPLES, exampleFiles } from '../examples'
import { batteryScene } from '../scenes/battery'
import { Gateway, SimDevice, type AlarmDef } from './core'

export const DEMO_DEVICE = 'PumpStation'

export function demoDevice(): SimDevice {
  const ex = EXAMPLES.find(e => e.id === 'battery')!
  return new SimDevice({ id: DEMO_DEVICE, name: 'Pump station V-100 (simulated)', files: exampleFiles(ex).map(f => ({ name: f.name + '.st', text: f.text })), scene: batteryScene })
}

const P = (name: string) => `${DEMO_DEVICE}/${name}`

export const DEMO_ALARMS: AlarmDef[] = [
  { id: 'lvl-hh', tag: P('GVL_HMI.bAlmLevelHighHigh'), name: 'V-100 level high-high: inlet shut', mode: 'true', priority: 1 },
  { id: 'lvl-h', tag: P('GVL_HMI.bAlmLevelHigh'), name: 'V-100 level high', mode: 'true', priority: 2 },
  { id: 'lvl-l', tag: P('GVL_HMI.bAlmLevelLow'), name: 'V-100 level low', mode: 'true', priority: 3 },
  { id: 'p101a', tag: P('GVL_HMI.bAlmPumpAFault'), name: 'P-101A fault', mode: 'true', priority: 2 },
  { id: 'p101b', tag: P('GVL_HMI.bAlmPumpBFault'), name: 'P-101B fault', mode: 'true', priority: 2 },
  { id: 'press', tag: P('GVL_HMI.fPressure'), name: 'Discharge pressure high', mode: 'above', limit: 9.2, deadband: 0.4, priority: 3 },
]
export const DEMO_HISTORY = ['GVL_HMI.fLevel', 'GVL_HMI.fInflow', 'GVL_HMI.fOutflow', 'GVL_HMI.fPressure', 'GVL_IO.bPumpARunning', 'GVL_IO.bPumpBRunning', 'GVL_IO.bInletValveOpen'].map(P)
export const DEMO_PINNED = ['GVL_HMI.fLevel', 'GVL_HMI.fInflow', 'GVL_HMI.fOutflow', 'GVL_HMI.fPressure'].map(P)

/** A gateway with the demo device. Saved settings, when given, win over the defaults. */
export function demoGateway(saved?: Parameters<Gateway['load']>[0] | null): Gateway {
  const gw = new Gateway()
  gw.addDevice(demoDevice())
  gw.load({ history: DEMO_HISTORY, alarms: DEMO_ALARMS, pinned: DEMO_PINNED })
  if (saved) gw.load(saved)
  return gw
}
