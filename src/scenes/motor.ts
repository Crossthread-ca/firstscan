// Motor starter: start and stop buttons, an emergency stop, an overload relay
// and a motor with a fan. The first thing every PLC programmer builds.

import { s } from '../ui/dom'
import { clamp, lamp, pushButton, svgRoot, text, toggle, type Goal, type SceneDef, type SceneIo, type SceneModel } from './scene'

export const MOTOR_IO = `// Inputs and outputs of the motor starter.
// The machine on the right is wired to these names.
VAR_GLOBAL
    bStart     AT %I* : BOOL;   // green button, TRUE while pressed
    bStop      AT %I* : BOOL;   // red button, wired normally closed: FALSE while pressed
    bEStop     AT %I* : BOOL;   // emergency stop, normally closed: FALSE once it is hit
    bOverload  AT %I* : BOOL;   // overload relay has tripped
    bMotor     AT %Q* : BOOL;   // motor contactor
    bLampRun   AT %Q* : BOOL;   // green lamp
    bLampFault AT %Q* : BOOL;   // red lamp
END_VAR
`

export class MotorModel implements SceneModel {
  startPressed = false
  stopPressed = false
  estop = false
  overload = false
  motor = false
  lampRun = false
  lampFault = false
  speed = 0      // 0..1
  angle = 0      // degrees
  private held = 0
  private g = [false, false, false, false]
  private ranOnce = false
  private estopHeld = 0

  reset() {
    this.startPressed = this.stopPressed = this.estop = this.overload = false
    this.motor = this.lampRun = this.lampFault = false
    this.speed = 0; this.angle = 0; this.held = 0; this.estopHeld = 0; this.ranOnce = false
    this.g = [false, false, false, false]
  }

  step(dtMs: number, io: SceneIo) {
    const dt = dtMs / 1000
    this.motor = !!io.out('bMotor')
    this.lampRun = !!io.out('bLampRun')
    this.lampFault = !!io.out('bLampFault')
    // the rotor spins up and coasts down
    const target = this.motor ? 1 : 0
    const tau = this.motor ? 0.5 : 1.1
    this.speed += (target - this.speed) * Math.min(1, dt / tau)
    if (this.speed < 0.002) this.speed = 0
    this.angle = (this.angle + this.speed * 1450 / 60 * 360 * dt * 0.12) % 360

    io.in('bStart', this.startPressed)
    io.in('bStop', !this.stopPressed)
    io.in('bEStop', !this.estop)
    io.in('bOverload', this.overload)

    // goals
    if (this.motor && !this.startPressed) { this.held += dt; if (this.held > 0.6) { this.g[0] = true; this.ranOnce = true } } else this.held = 0
    if (this.ranOnce && this.stopPressed && !this.motor) this.g[1] = true
    if (this.estop && this.startPressed && !this.motor) { this.estopHeld += dt; if (this.estopHeld > 0.3) this.g[2] = true } else this.estopHeld = 0
    if (this.overload && !this.motor && this.lampFault) this.g[3] = true
  }

  goals(): Goal[] {
    return [
      { text: 'Press Start: the motor runs and keeps running after you let go', done: this.g[0] },
      { text: 'Press Stop: the motor stops', done: this.g[1] },
      { text: 'Hit the emergency stop, then hold Start: the motor stays off', done: this.g[2] },
      { text: 'Trip the overload: the motor stops and the red lamp comes on', done: this.g[3] },
    ]
  }
}

export const motorScene: SceneDef<MotorModel> = {
  id: 'motor',
  title: 'Motor starter',
  ioName: 'GVL_IO',
  ioFile: MOTOR_IO,
  model: () => new MotorModel(),
  view(host, m) {
    const svg = svgRoot(host, 640, 240, 'Operator panel with start, stop and emergency stop buttons next to a motor with a fan')
    // operator panel
    const run = lamp(78, 84, 13, 'green')
    const fault = lamp(150, 84, 13, 'red')
    const estopG = s('g', { class: 'sc-estop', transform: 'translate(232 118)' },
      s('circle', { r: 37, class: 'base' }),
      s('circle', { r: 26, class: 'mushroom' }),
      s('path', { d: 'M-12 -4a13 13 0 0 1 24 0', class: 'arrow' }),
      s('path', { d: 'M12 -4l-1 -6M12 -4l-6 1', class: 'arrow' }))
    toggle(estopG, 'Emergency stop: click to hit it, click again to release', () => { m.estop = !m.estop })
    svg.append(
      s('rect', { x: 22, y: 18, width: 272, height: 204, rx: 12, class: 'sc-panel' }),
      text(40, 44, 'OPERATOR PANEL', 'sc-caption'),
      run.el, text(78, 116, 'Run', 'sc-label', 'middle'),
      fault.el, text(150, 116, 'Fault', 'sc-label', 'middle'),
      pushButton(78, 164, 17, 'green', 'Start button', d => { m.startPressed = d }), text(78, 204, 'Start', 'sc-label', 'middle'),
      pushButton(150, 164, 17, 'red', 'Stop button', d => { m.stopPressed = d }), text(150, 204, 'Stop', 'sc-label', 'middle'),
      estopG, text(232, 176, 'Emergency stop', 'sc-label', 'middle'))
    const estopState = text(232, 192, '', 'sc-note', 'middle')
    svg.append(estopState)

    // overload relay
    const relay = s('g', { class: 'sc-relay' },
      s('rect', { x: 372, y: 26, width: 150, height: 40, rx: 7, class: 'sc-box' }),
      text(386, 43, 'OVERLOAD', 'sc-caption'))
    const relayState = text(386, 58, 'ok', 'sc-note')
    const relaySwitch = s('g', { transform: 'translate(490 46)' },
      s('rect', { x: -18, y: -10, width: 36, height: 20, rx: 10, class: 'track' }),
      s('circle', { r: 7, cx: -8, class: 'knob' }))
    toggle(relaySwitch, 'Overload relay: click to trip it or to reset it', () => { m.overload = !m.overload })
    relay.append(relayState, relaySwitch)
    svg.append(relay)

    // motor and fan
    const fan = s('g', { class: 'sc-fan' })
    for (let i = 0; i < 5; i++) fan.append(s('path', { d: 'M0 -6C10 -14 16 -34 4 -44C-6 -40 -8 -20 0 -6Z', transform: `rotate(${i * 72})` }))
    fan.append(s('circle', { r: 8, class: 'hub' }))
    const speedText = text(446, 208, '0 rpm', 'sc-readout', 'middle')
    const wire = s('path', { d: 'M294 150H330V118H372', class: 'sc-wire' })
    svg.append(
      wire,
      s('path', { d: 'M447 66V88', class: 'sc-wire-thin' }),
      s('rect', { x: 372, y: 88, width: 150, height: 86, rx: 12, class: 'sc-body' }),
      ...[0, 1, 2, 3, 4, 5].map(i => s('path', { d: `M${392 + i * 22} 96V166`, class: 'sc-fin' })),
      s('rect', { x: 356, y: 100, width: 16, height: 62, rx: 4, class: 'sc-body' }),
      s('rect', { x: 522, y: 122, width: 26, height: 18, class: 'sc-shaft' }),
      s('path', { d: 'M388 174v10h-14M506 174v10h14', class: 'sc-foot' }),
      s('circle', { cx: 580, cy: 131, r: 52, class: 'sc-guard' }),
      s('g', { transform: 'translate(580 131)' }, fan),
      text(447, 136, 'M1', 'sc-tag', 'middle'),
      speedText)

    return {
      render() {
        run.set(m.lampRun)
        fault.set(m.lampFault)
        estopG.classList.toggle('hit', m.estop)
        estopState.textContent = m.estop ? 'hit · click to release' : ''
        relay.classList.toggle('tripped', m.overload)
        relayState.textContent = m.overload ? 'TRIPPED' : 'ok'
        fan.setAttribute('transform', `rotate(${m.angle.toFixed(1)})`)
        fan.classList.toggle('blur', m.speed > 0.55)
        wire.classList.toggle('live', m.motor)
        speedText.textContent = `${Math.round(clamp(m.speed, 0, 1) * 1450)} rpm`
      },
      destroy() { svg.remove() },
    }
  },
}
