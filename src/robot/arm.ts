// The arm of the robot cell: its measures, and where its gripper is for a set of joint angles.
// Millimetres and degrees; X to the right, Y away from the viewer, Z up, the robot at 0, 0.

export const ARM = { shoulderZ: 800, shoulderX: 200, upper: 900, fore: 900, tool: 340 }
/** What the drives allow: the range of each joint in degrees, and its highest speed in degrees per second. */
export const LIMITS: [number, number, number][] = [[-185, 185, 300], [-70, 125, 240], [-85, 160, 260], [-200, 200, 400], [-125, 125, 400], [-400, 400, 500]]

export type V3 = [number, number, number]
export interface Tip {
  /** The suction cups. */
  p: V3
  /** The way the gripper points. */
  axis: V3
  /** The direction of its long side. */
  long: V3
}

const D = Math.PI / 180
type M = [V3, V3, V3]   // rows
const mul = (a: M, b: M): M => a.map(r => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j])) as M
const rx = (q: number): M => { const c = Math.cos(q * D), s = Math.sin(q * D); return [[1, 0, 0], [0, c, -s], [0, s, c]] }
const ry = (q: number): M => { const c = Math.cos(q * D), s = Math.sin(q * D); return [[c, 0, s], [0, 1, 0], [-s, 0, c]] }
const rz = (q: number): M => { const c = Math.cos(q * D), s = Math.sin(q * D); return [[c, -s, 0], [s, c, 0], [0, 0, 1]] }
const col = (m: M, j: number): V3 => [m[0][j], m[1][j], m[2][j]]

export function forward(q: number[]): Tip {
  const r1 = rz(q[0]), r2 = mul(r1, ry(q[1])), r3 = mul(r1, ry(q[1] + q[2])), r6 = mul(mul(r3, rx(q[3])), mul(ry(q[4]), rx(q[5])))
  const out = col(r1, 0), up = col(r2, 2), fore = col(r3, 0), axis = col(r6, 0)
  const p = [0, 1, 2].map(i => ARM.shoulderX * out[i] + (i === 2 ? ARM.shoulderZ : 0) + ARM.upper * up[i] + ARM.fore * fore[i] + ARM.tool * axis[i]) as V3
  return { p, axis, long: col(r6, 2) }
}

/** The joint angles for a gripper that points straight down, elbow up: enough to park the arm. */
export function pointingDown(x: number, y: number, z: number, yaw: number): number[] {
  const q1 = Math.atan2(y, x), out = Math.hypot(x, y) - ARM.shoulderX, up = z + ARM.tool - ARM.shoulderZ, d = Math.hypot(out, up)
  const q2 = Math.atan2(out, up) - Math.acos((ARM.upper ** 2 + d * d - ARM.fore ** 2) / (2 * ARM.upper * d))
  const q3 = Math.PI / 2 - Math.acos((ARM.upper ** 2 + ARM.fore ** 2 - d * d) / (2 * ARM.upper * ARM.fore))
  return [q1 / D, q2 / D, q3 / D, 0, 90 - (q2 + q3) / D, q1 / D - yaw]
}
