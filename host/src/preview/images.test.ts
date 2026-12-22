import { assert, it } from 'vitest'
import { imageSize } from './images.ts'

it('the size of a PNG or a JPEG comes from its header', () => {
  const png = new Uint8Array(24)
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  new DataView(png.buffer).setUint32(16, 1206)
  new DataView(png.buffer).setUint32(20, 2622)
  assert.deepStrictEqual(imageSize(png), { width: 1206, height: 2622 })

  // SOI, an APP0 segment of 16 bytes, then SOF0 with height 874 and width 402.
  const jpeg = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x10,
    ...new Array<number>(14).fill(0),
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    0x03,
    0x6a,
    0x01,
    0x92,
    0x03,
  ])
  assert.deepStrictEqual(imageSize(jpeg), { width: 402, height: 874 })
  assert.isNull(imageSize(new TextEncoder().encode('GIF89a and more bytes than 24')))
})
