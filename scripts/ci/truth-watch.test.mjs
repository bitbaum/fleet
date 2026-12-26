import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import {
  AUDITS,
  STALE_HOURS,
  alive,
  decide,
  issueBody,
  kind,
  messageText,
  quiet,
  recordedSet,
  redSet,
} from './truth-watch.mjs'

const r = (id, k) => ({ id, says: `${id} is wrong`, kind: k })
const HOUR = 3_600_000
const NOW = Date.parse('2026-12-27T06:00:00Z')

test('every audit it names exists', () => {
  for (const a of AUDITS) assert.ok(existsSync(a.cmd[1]), a.cmd[1])
})

test('an audit that could not look is not a clean one', () => {
  assert.equal(kind(0), 'green')
  assert.equal(kind(1), 'red')
  assert.equal(kind(2), 'blind')
  assert.equal(kind(124), 'blind')
  assert.deepEqual(redSet([r('a', 'green'), r('c', 'blind'), r('b', 'red')]), ['b', 'c'])
})

test('the first red opens an issue and sends one message', () => {
  assert.deepEqual(decide([r('a', 'red')], undefined), { issue: 'open', message: true })
})

test('the same red the next day updates the issue and sends nothing', () => {
  const body = issueBody([r('a', 'red')], 'https://run', 'now', true)
  assert.deepEqual(recordedSet(body), ['a'])
  assert.deepEqual(decide([r('a', 'red')], body), { issue: 'update', message: false })
})

test('a further red, or one fewer, is news', () => {
  const body = issueBody([r('a', 'red')], 'https://run', 'now', true)
  assert.equal(decide([r('a', 'red'), r('b', 'blind')], body).message, true)
  const two = issueBody([r('a', 'red'), r('b', 'red')], 'https://run', 'now', true)
  assert.equal(decide([r('a', 'red'), r('b', 'green')], two).message, true)
})

test('a message that did not arrive is sent again the next day', () => {
  const untold = issueBody([r('a', 'red')], 'https://run', 'now', false)
  assert.deepEqual(recordedSet(untold), [])
  assert.deepEqual(decide([r('a', 'red')], untold), { issue: 'update', message: true })
  // And green still closes an issue whose message never went.
  assert.equal(decide([r('a', 'green')], untold).issue, 'close')
})

test('the public issue never carries what an audit printed', () => {
  const body = issueBody(
    [{ id: 'a', says: 'a is wrong', kind: 'red', tail: 'SECRET NAME' }],
    'https://run',
    'now',
    true
  )
  assert.doesNotMatch(body, /SECRET NAME/)
  assert.match(body, /\*\*a\*\*: a is wrong/)
})

test('green closes the issue quietly, and does nothing when none is open', () => {
  const body = issueBody([r('a', 'red')], 'https://run', 'now', true)
  assert.deepEqual(decide([r('a', 'green')], body), { issue: 'close', message: false })
  assert.deepEqual(decide([r('a', 'green')], undefined), { issue: 'none', message: false })
})

test('the message says what is wrong in words, and says when it could not look', () => {
  const text = messageText([r('a', 'red'), r('b', 'blind'), r('c', 'green')])
  assert.match(text, /a is wrong/)
  assert.match(text, /could not look: b/)
  assert.doesNotMatch(text, /c is wrong/)
})

test('a switched-off watch is found', () => {
  const v = alive({ state: 'disabled_manually', created_at: '2026-12-26T00:00:00Z' }, [], NOW)
  assert.equal(v.ok, false)
  assert.match(v.why, /switched off/)
})

test('a watch that stopped finishing runs is found', () => {
  const wf = { state: 'active', created_at: '2026-12-01T00:00:00Z' }
  const at = (h) => ({ status: 'completed', updated_at: new Date(NOW - h * HOUR).toISOString() })
  assert.equal(alive(wf, [at(STALE_HOURS + 1)], NOW).ok, false)
  assert.equal(alive(wf, [at(STALE_HOURS + 1), at(3)], NOW).ok, true)
  // A run that is still going has finished nothing.
  assert.equal(
    alive(wf, [{ status: 'in_progress', updated_at: new Date(NOW).toISOString() }, at(90)], NOW).ok,
    false
  )
})

test('a new watch has two days to make its first run, no longer', () => {
  const young = { state: 'active', created_at: new Date(NOW - 5 * HOUR).toISOString() }
  const old = { state: 'active', created_at: new Date(NOW - 60 * HOUR).toISOString() }
  assert.equal(alive(young, [], NOW).ok, true)
  assert.equal(alive(old, [], NOW).ok, false)
  assert.equal(alive(null, [], NOW).ok, true)
})

test('nights in Zurich are quiet', () => {
  assert.equal(quiet(new Date('2026-12-27T22:30:00Z')), true) // 23:30
  assert.equal(quiet(new Date('2026-12-27T05:30:00Z')), true) // 06:30
  assert.equal(quiet(new Date('2026-12-27T06:30:00Z')), false) // 07:30
})
