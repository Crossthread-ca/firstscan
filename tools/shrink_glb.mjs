// Makes a .glb lighter for the web by shrinking its textures: every embedded image is
// scaled down and stored as JPEG. The geometry is left as it is. Uses macOS `sips`.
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

const tmp = mkdtempSync(join(tmpdir(), 'glb-'))
const imageOf = new Map()   // bufferView index → new bytes
for (const [i, img] of (json.images ?? []).entries()) {
  if (img.bufferView === undefined) continue
  const bv = json.bufferViews[img.bufferView]
  const src = join(tmp, `${i}.${img.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`), dst = join(tmp, `${i}.out.jpg`)
  writeFileSync(src, bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength))
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', quality, '-Z', size, src, '--out', dst], { stdio: 'ignore' })
  imageOf.set(img.bufferView, readFileSync(dst))
  img.mimeType = 'image/jpeg'
}
// lay the buffer out again: every view in order, images replaced, 4-byte aligned
const parts = []
let offset = 0
for (const [i, bv] of json.bufferViews.entries()) {
  const data = imageOf.get(i) ?? bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)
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
const header = Buffer.alloc(12)
header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + text.length + 8 + newBin.length, 8)
const h1 = Buffer.alloc(8); h1.writeUInt32LE(text.length, 0); h1.writeUInt32LE(0x4e4f534a, 4)
const h2 = Buffer.alloc(8); h2.writeUInt32LE(newBin.length, 0); h2.writeUInt32LE(0x004e4942, 4)
writeFileSync(output, Buffer.concat([header, h1, text, h2, newBin]))
console.log(`${input}: ${(glb.length / 1e6).toFixed(1)} MB -> ${output}: ${((12 + 16 + text.length + newBin.length) / 1e6).toFixed(2)} MB (${imageOf.size} textures at ${size}px)`)
