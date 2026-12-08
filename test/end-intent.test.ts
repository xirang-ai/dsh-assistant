/**
 * 结束意图的本地短语、否定与哨兵解析测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { matchLocalEndIntent, parseReplyEnd } from '../src/client/end-intent.ts'
import { END_SENTINEL } from '../src/shared/end-sentinel.ts'

test('matches Chinese end phrases with punctuation and spacing', () => {
  for (const text of ['没事了。', '没事儿了', '先到这里', '好，退下吧', '没有问题了！', ' 先这样  ', '结束吧']) {
    assert.equal(matchLocalEndIntent(text), 'end', text)
  }
})

test('matches English end phrases case-insensitively', () => {
  for (const text of ["That's all.", 'nothing else!', 'Bye', 'Goodbye']) {
    assert.equal(matchLocalEndIntent(text), 'end', text)
  }
})

test('negation wins before the end phrase', () => {
  for (const text of ['我没事了但是还有个问题', '先别结束', '不要结束', '不过先这样吧']) {
    assert.equal(matchLocalEndIntent(text), 'continue', text)
  }
})

test('long sentences go to the model', () => {
  assert.equal(
    matchLocalEndIntent('我今天其实没有什么特别重要的事情，只是随便聊聊，你可以继续陪着我说一会儿'),
    'continue',
  )
})

test('does not treat alone 没问题 or stop as end', () => {
  assert.equal(matchLocalEndIntent('没问题'), 'continue')
  assert.equal(matchLocalEndIntent('stop'), 'continue')
})

test('empty text continues', () => {
  assert.equal(matchLocalEndIntent(''), 'continue')
  assert.equal(matchLocalEndIntent('   。！？'), 'continue')
})

test('parseReplyEnd only matches the sentinel exactly', () => {
  assert.deepEqual(parseReplyEnd(END_SENTINEL), { kind: 'end' })
  assert.deepEqual(parseReplyEnd(`  ${END_SENTINEL}。 `), { kind: 'end' })
  assert.deepEqual(parseReplyEnd(`好的 ${END_SENTINEL}`), {
    kind: 'text',
    text: `好的 ${END_SENTINEL}`,
  })
  assert.deepEqual(parseReplyEnd('没事了'), { kind: 'text', text: '没事了' })
})
