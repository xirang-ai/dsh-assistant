/**
 * VAD 的阈值、滞回与 barge-in 连续帧测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_VAD_CONFIG, VadDetector } from '../src/client/audio/vad.ts'

const config = { ...DEFAULT_VAD_CONFIG, speechRms: 0.05, silenceRms: 0.02 }

function frames(detector: VadDetector, values: readonly number[], start = 0): ReturnType<VadDetector['push']> {
  let event: ReturnType<VadDetector['push']> = null
  values.forEach((rms, index) => {
    const next = detector.push({ at: start + index * 20, rms })
    if (next !== null) event = next
  })
  return event
}

test('silence never opens the detector', () => {
  const vad = new VadDetector(config)
  assert.equal(frames(vad, [0, 0, 0, 0, 0]), null)
  assert.equal(vad.lastSpeechAt, null)
})

test('speech needs consecutive frames and reports the first voice time', () => {
  const vad = new VadDetector(config)
  assert.equal(frames(vad, [0.2]), null)
  assert.equal(frames(vad, [0.2]), null)
  const event = frames(vad, [0.2], 40)
  assert.deepEqual(event, { type: 'speech-start', at: 40 })
  assert.equal(vad.lastSpeechAt, 40)
})

test('noise floor rises with steady background but speech still opens', () => {
  const vad = new VadDetector({ ...config, speechRms: 0.01, silenceRms: 0.005 })
  frames(vad, new Array<number>(50).fill(0.004))
  assert.ok(vad.noiseFloor > 0)
  const event = frames(vad, [0.2, 0.2, 0.2], 1_000)
  assert.equal(event?.type, 'speech-start')
})

test('hysteresis keeps a quiet-but-above-silence frame in speech', () => {
  const vad = new VadDetector(config)
  frames(vad, [0.2, 0.2, 0.2])
  assert.equal(frames(vad, [0.03, 0.03, 0.03, 0.03]), null)
  const event = frames(vad, [0.001, 0.001, 0.001, 0.001, 0.001], 80)
  assert.equal(event?.type, 'speech-end')
})

test('barge mode waits for the configured continuous speech', () => {
  const vad = new VadDetector({ ...config, bargeInMs: 100 })
  vad.setBargeMode(true)
  assert.equal(frames(vad, [0.2, 0.2, 0.2, 0.2]), null)
  const event = frames(vad, [0.2], 80)
  assert.equal(event?.type, 'speech-start')
})

test('barge mode resets the count after a silent gap', () => {
  const vad = new VadDetector({ ...config, bargeInMs: 100 })
  vad.setBargeMode(true)
  assert.equal(frames(vad, [0.2, 0.2, 0.001, 0.2, 0.2]), null)
  const event = frames(vad, [0.2, 0.2, 0.2], 100)
  assert.equal(event?.type, 'speech-start')
})

test('reset clears utterance state but keeps the noise floor', () => {
  const vad = new VadDetector(config)
  frames(vad, [0.2, 0.2, 0.2])
  const before = vad.noiseFloor
  vad.reset()
  assert.equal(vad.lastSpeechAt, null)
  assert.equal(vad.noiseFloor, before)
})
