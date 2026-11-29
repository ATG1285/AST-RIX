import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const iconDir = path.join(root, 'client', 'public', 'icons')
const buildDir = path.join(root, 'build')
fs.mkdirSync(iconDir, { recursive: true })
fs.mkdirSync(buildDir, { recursive: true })

const CREATOR = {
  name: 'creator',
  from: '#a78bfa',
  to: '#6d4aff',
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse"><stop stop-color="#A78BFA"/><stop offset="1" stop-color="#6D4AFF"/></linearGradient></defs><rect x="2" y="2" width="44" height="44" rx="12" fill="url(#g)"/><path d="M26.5 8.5 15 26h8.2L20.5 39.5 34 21.5h-8.4l.9-13Z" fill="#fff"/><g stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".9"><path d="M7.5 14h4"/><path d="M7.5 24h6"/><path d="M7.5 34h4"/></g></svg>`,
}
const PLAYER = {
  name: 'player',
  from: '#4ade80',
  to: '#059669',
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><defs><linearGradient id="g" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse"><stop stop-color="#4ADE80"/><stop offset="1" stop-color="#059669"/></linearGradient></defs><rect x="2" y="2" width="44" height="44" rx="12" fill="url(#g)"/><path d="M28 9 16 26h8l-2 13 14-19h-8.5L28 9Z" fill="#fff"/><circle cx="11" cy="35" r="5" fill="#fff"/><path d="m9.7 32.6 4 2.4-4 2.4v-4.8Z" fill="#059669"/></svg>`,
}

const BOLT = [
  [0.56, 0.12], [0.28, 0.54], [0.47, 0.54], [0.38, 0.88],
  [0.74, 0.42], [0.53, 0.42], [0.66, 0.12],
]

function hexToRgb(hex) {
  const v = hex.replace('#', '')
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
}

function pointInPolygon(x, y, polygon) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

function roundedRectAlpha(x, y, width, height, radius) {
  const qx = Math.abs(x - width / 2) - (width / 2 - radius)
  const qy = Math.abs(y - height / 2) - (height / 2 - radius)
  const distance = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius
  return Math.min(1, Math.max(0, 0.5 - distance))
}

function renderPixels(size, spec) {
  const scale = 2
  const dim = size * scale
  const from = hexToRgb(spec.from)
  const to = hexToRgb(spec.to)
  const highRes = Buffer.alloc(dim * dim * 4)

  for (let y = 0; y < dim; y += 1) {
    for (let x = 0; x < dim; x += 1) {
      const nx = (x + 0.5) / dim
      const ny = (y + 0.5) / dim
      const alpha = roundedRectAlpha(x + 0.5, y + 0.5, dim, dim, dim * 0.25)
      const blend = Math.min(1, Math.max(0, nx * 0.55 + ny * 0.45))
      let color = from.map((channel, index) => Math.round(channel + (to[index] - channel) * blend))
      const px = (x + 0.5) / dim
      const py = (y + 0.5) / dim

      if (pointInPolygon(px, py, BOLT)) color = [255, 255, 255]
      if (spec.name === 'creator') {
        ;[0.29, 0.5, 0.71].forEach((barY, index) => {
          const halfWidth = index === 1 ? 0.06 : 0.042
          if (px > 0.15 && px < 0.15 + halfWidth * 2 && Math.abs(py - barY) < 0.014) color = [255, 255, 255]
        })
      } else {
        const circleDistance = Math.hypot(px - 0.23, py - 0.73)
        if (circleDistance < 0.105) color = [255, 255, 255]
        if (pointInPolygon(px - 0.18, py - 0.68, [[0, 0], [0.1, 0.05], [0, 0.1]])) color = [5, 150, 105]
      }

      const offset = (y * dim + x) * 4
      highRes[offset] = color[0]
      highRes[offset + 1] = color[1]
      highRes[offset + 2] = color[2]
      highRes[offset + 3] = Math.round(alpha * 255)
    }
  }

  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const totals = [0, 0, 0, 0]
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          const offset = ((y * scale + sy) * dim + x * scale + sx) * 4
          for (let channel = 0; channel < 4; channel += 1) totals[channel] += highRes[offset + channel]
        }
      }
      const target = (y * size + x) * 4
      for (let channel = 0; channel < 4; channel += 1) out[target + channel] = Math.round(totals[channel] / (scale * scale))
    }
  }
  return out
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let value = n
  for (let k = 0; k < 8; k += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(buffer) {
  let value = 0xffffffff
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function encodePng(size, rgbaPixels) {
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0
    rgbaPixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  header[10] = 0
  header[11] = 0
  header[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function encodeIcns(images) {
  const types = { 128: 'ic07', 256: 'ic08', 512: 'ic09', 1024: 'ic10' }
  const chunks = images.map((image) => {
    const header = Buffer.alloc(8)
    header.write(types[image.size], 0, 4, 'ascii')
    header.writeUInt32BE(image.png.length + 8, 4)
    return Buffer.concat([header, image.png])
  })
  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(8)
  header.write('icns', 0, 4, 'ascii')
  header.writeUInt32BE(body.length + 8, 4)
  return Buffer.concat([header, body])
}

function encodeIco(images) {
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  const directory = Buffer.alloc(16 * count)
  let offset = 6 + 16 * count
  images.forEach((image, index) => {
    const entry = directory.subarray(index * 16, index * 16 + 16)
    entry[0] = image.size === 256 ? 0 : image.size
    entry[1] = image.size === 256 ? 0 : image.size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(image.png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += image.png.length
  })
  return Buffer.concat([header, directory, ...images.map((image) => image.png)])
}

for (const spec of [CREATOR, PLAYER]) {
  fs.writeFileSync(path.join(iconDir, `${spec.name}.svg`), spec.svg)
  const sizes = [16, 32, 48, 256]
  const images = sizes.map((size) => {
    const pixels = renderPixels(size, spec)
    const png = encodePng(size, pixels)
    fs.writeFileSync(path.join(iconDir, `${spec.name}-${size}.png`), png)
    return { size, png }
  })
  fs.writeFileSync(path.join(buildDir, `${spec.name}.ico`), encodeIco(images))

  if (spec.name === 'creator') {
    const macSizes = [128, 256, 512, 1024]
    const macImages = macSizes.map((size) => ({ size, png: encodePng(size, renderPixels(size, spec)) }))
    fs.writeFileSync(path.join(buildDir, `${spec.name}.icns`), encodeIcns(macImages))
  }
  console.log(`generated ${spec.name} icons`)
}
