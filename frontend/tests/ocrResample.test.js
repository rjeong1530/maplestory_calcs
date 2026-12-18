import test from 'node:test'
import assert from 'node:assert/strict'
import { enlargePixels } from '../src/ocr/resample.js'

const pixels = (width, height, values = []) => ({ width, height, data: new Uint8ClampedArray(values.length ? values : width * height * 4) })

test('bicubic enlargement preserves constant colors at edges and across the scanline cache', () => {
  const input = pixels(3, 7, Array.from({ length: 21 }, () => [17, 85, 243, 255]).flat())
  const output = pixels(8, 19)
  enlargePixels(input, output)
  assert.deepEqual([...output.data], Array.from({ length: 152 }, () => [17, 85, 243, 255]).flat())
})

test('bicubic sampling preserves equal-size pixels and a symmetric black-white edge', () => {
  const input = pixels(2, 1, [0, 0, 0, 255, 255, 255, 255, 255])
  const copy = pixels(2, 1)
  enlargePixels(input, copy)
  assert.deepEqual(copy.data, input.data)
  const enlarged = pixels(4, 2)
  enlargePixels(input, enlarged)
  assert.deepEqual([...enlarged.data.filter((_, index) => index % 4 === 0)], [0, 52, 203, 255, 0, 52, 203, 255])
  assert.deepEqual([...input.data], [0, 0, 0, 255, 255, 255, 255, 255])
})
