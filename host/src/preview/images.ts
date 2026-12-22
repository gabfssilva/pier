import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Image } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, FileSystem } from 'effect'
import { run } from '../command.ts'

export type Size = { readonly width: number; readonly height: number }

/** The pixel size of a PNG or JPEG, read from its header; null for anything else. */
export function imageSize(bytes: Uint8Array): Size | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null
  let at = 2
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1] ?? 0
    const length = view.getUint16(at + 2)
    // SOF0 to SOF15 carry the size, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
    }
    at += 2 + length
  }
  return null
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

export function fromBase64(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, 'base64'))
}

/**
 * The image scaled down to `width` pixels with macOS's `sips`, as PNG; unchanged when it is already that narrow.
 * Screenshots go to pi at the size its coordinates are in (CSS pixels, points), not at the screen's density.
 */
export const scaleTo = Effect.fn('scaleTo')(function* (bytes: Uint8Array, width: number) {
  const size = imageSize(bytes)
  if (size === null || size.width <= Math.round(width)) return bytes
  const fs = yield* FileSystem.FileSystem
  const source = join(tmpdir(), `pier-shot-${randomUUID()}`)
  const scaled = `${source}.png`
  const failed = (message: string) => new PreviewError({ message: `Could not scale a screenshot: ${message}` })
  const args = ['-s', 'format', 'png', '--resampleWidth', String(Math.round(width)), source, '--out', scaled]
  return yield* Effect.gen(function* () {
    yield* fs.writeFile(source, bytes).pipe(Effect.mapError((cause) => failed(cause.message)))
    const done = yield* run('sips', args).pipe(Effect.mapError((cause) => failed(cause.message)))
    if (done.code !== 0) return yield* failed(done.stderr.trim())
    return yield* fs.readFile(scaled).pipe(Effect.mapError((cause) => failed(cause.message)))
  }).pipe(Effect.ensuring(Effect.all([fs.remove(source), fs.remove(scaled)]).pipe(Effect.ignore)))
})

export function pngImage(bytes: Uint8Array): Image {
  return { data: toBase64(bytes), mimeType: 'image/png' }
}
