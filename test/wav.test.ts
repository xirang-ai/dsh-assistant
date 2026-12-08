/**
 * WAV 编码与重采样的纯逻辑测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  TARGET_RATE,
  encodeWav,
  resampleLinear,
  toWav,
} from '../src/client/audio/wav.ts'

test('encodeWav writes a 16-bit mono RIFF header and data length', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1])
  const bytes = encodeWav(samples, 16_000)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, length: number): string =>
    String.fromCharCode(...bytes.subarray(offset, offset + length))

  assert.equal(text(0, 4), 'RIFF')
  assert.equal(text(8, 4), 'WAVE')
  assert.equal(text(12, 4), 'fmt ')
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 16_000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), samples.length * 2)
  assert.equal(bytes.length, 44 + samples.length * 2)
})

test('encodeWav clamps out-of-range samples', () => {
  const bytes = encodeWav(new Float32Array([2, -2]), 16_000)
  const view = new DataView(bytes.buffer)
  assert.equal(view.getInt16(44, true), 0x7fff)
  assert.equal(view.getInt16(46, true), -0x8000)
})

test('resampleLinear halves the sample count for 32k to 16k', () => {
  const input = new Float32Array([0, 1, 0, -1])
  const output = resampleLinear(input, 32_000, 16_000)
  assert.equal(output.length, 2)
  assert.equal(output[0], 0)
})

test('resampleLinear is a copy when rates match', () => {
  const input = new Float32Array([0.25, -0.25])
  const output = resampleLinear(input, TARGET_RATE, TARGET_RATE)
  assert.notEqual(output, input)
  assert.deepEqual(Array.from(output), [0.25, -0.25])
})

test('toWav returns 16k wav base64', () => {
  const audio = toWav(new Float32Array([0, 0, 0, 0]), 32_000)
  assert.equal(audio.mimeType, 'audio/wav')
  const bytes = Buffer.from(audio.base64, 'base64')
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF')
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(24, true), 16_000)
  assert.equal(bytes.length, 44 + 2 * 2)
})
