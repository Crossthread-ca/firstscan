// Makes a .glb lighter for the web. Every picture inside it is scaled down and stored as JPEG,
// and the triangle list is stored in 16-bit numbers when the model is small enough for that.
// The shape itself is left as it is. Uses macOS `sips` for the pictures.
// Usage: node tools/shrink_glb.mjs <in.glb> <out.glb> [size=1024] [quality=82]
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [input, output, size = '1024', quality = '82'] = process.argv.slice(2)
if (!input || !output) { console.error('Usage: node tools/shrink_glb.mjs <in.glb> <out.glb> [size] [quality]'); process.exit(2) }
const glb = readFileSync(input)
if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a .glb file')
let at = 12, json = null, bin = null
while (at < glb.length) {
  const len = glb.readUInt32LE(at), type = glb.readUInt32LE(at + 4)
  const chunk = glb.subarray(at + 8, at + 8 + len)
  if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'))
  else if (type === 0x004e4942) bin = chunk
  at += 8 + len
}
if (!json || !bin) throw new Error('This .glb has no embedded data')
const viewBytes = i => { const bv = json.bufferViews[i]; return bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength) }
const replaced = new Map()   // bufferView index → new bytes

// pictures
const tmp = mkdtempSync(join(tmpdir(), 'glb-'))
let pictures = 0
for (const [i, img] of (json.images ?? []).entries()) {
  if (img.bufferView === undefined) continue
  const src = join(tmp, `${i}.${img.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`), dst = join(tmp, `${i}.out.jpg`)
  writeFileSync(src, viewBytes(img.bufferView))
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', quality, '-Z', size, src, '--out', dst], { stdio: 'ignore' })
  replaced.set(img.bufferView, readFileSync(dst))
  img.mimeType = 'image/jpeg'
  pictures++
}

// triangle lists: 32-bit numbers become 16-bit where every number fits
const usersOf = new Map()
for (const a of json.accessors ?? []) if (a.bufferView !== undefined) usersOf.set(a.bufferView, (usersOf.get(a.bufferView) ?? 0) + 1)
let triangles = 0, points = 0, narrowed = 0
const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
for (const mesh of json.meshes ?? []) for (const prim of mesh.primitives ?? []) {
  const pos = json.accessors[prim.attributes.POSITION]
  points += pos.count
  for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos.min?.[k] ?? lo[k]); hi[k] = Math.max(hi[k], pos.max?.[k] ?? hi[k]) }
  if (prim.indices === undefined) { triangles += pos.count / 3; continue }
  const idx = json.accessors[prim.indices]
  triangles += idx.count / 3
  const bv = json.bufferViews[idx.bufferView]
  if (idx.componentType !== 5125 || pos.count > 65535 || usersOf.get(idx.bufferView) !== 1 || (idx.byteOffset ?? 0) !== 0 || bv.byteStride) continue
  const from = viewBytes(idx.bufferView), to = Buffer.alloc(idx.count * 2)
  for (let k = 0; k < idx.count; k++) to.writeUInt16LE(from.readUInt32LE(k * 4), k * 2)
  replaced.set(idx.bufferView, to)
  idx.componentType = 5123
  narrowed++
}

// lay the buffer out again: every view in order, 4-byte aligned
const parts = []
let offset = 0
for (const [i, bv] of json.bufferViews.entries()) {
  const data = replaced.get(i) ?? viewBytes(i)
  const pad = (4 - (offset % 4)) % 4
  if (pad) { parts.push(Buffer.alloc(pad)); offset += pad }
  bv.byteOffset = offset
  bv.byteLength = data.length
  parts.push(data)
  offset += data.length
}
const pad = (4 - (offset % 4)) % 4
if (pad) parts.push(Buffer.alloc(pad))
const newBin = Buffer.concat(parts)
json.buffers = [{ byteLength: newBin.length }]
let text = Buffer.from(JSON.stringify(json), 'utf8')
if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)])
const total = 12 + 8 + text.length + 8 + newBin.length
const header = Buffer.alloc(12)
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(total, 8)
const h1 = Buffer.alloc(8); h1.writeUInt32LE(text.length, 0); h1.writeUInt32LE(0x4e4f534a, 4)
const h2 = Buffer.alloc(8); h2.writeUInt32LE(newBin.length, 0); h2.writeUInt32LE(0x004e4942, 4)
writeFileSync(output, Buffer.concat([header, h1, text, h2, newBin]))
const n = v => v.map(x => x.toFixed(2)).join(', ')
console.log(`${output}: ${(glb.length / 1e6).toFixed(1)} MB -> ${(total / 1e6).toFixed(2)} MB · ${Math.round(triangles)} triangles, ${points} points · ` +
  `${pictures} pictures at ${size}px · ${narrowed ? '16-bit triangle list' : 'triangle list unchanged'} · box [${n(lo)}] to [${n(hi)}]`)
