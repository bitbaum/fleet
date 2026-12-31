import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  alertBody,
  alertOwner,
  decideAlert,
  findAlert,
  quiet,
  recordedSet,
  recordedState,
  tell,
} from './owner-alert.mjs'

// GitHub's issues and Telegram, as far as the module uses them. Nothing here
// reaches either: no test sends a message.
function world({ telegram = 200, issues = [] } = {}) {
  const w = { issues: [...issues], sent: [], calls: [], telegram }
  let next = 100 + issues.length
  w.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    if (url.startsWith('https://api.telegram.org/')) {
      w.calls.push('telegram')
      if (w.telegram === 'down') throw new Error(`connect failed: ${url}`)
      if (w.telegram === 200) w.sent.push(body)
      return { ok: w.telegram === 200, status: w.telegram, json: async () => ({}) }
    }
    const path = url.replace('https://api.github.com/repos/o/r', '')
    w.calls.push(`${method} ${path.split('?')[0]}`)
    if (method === 'GET' && path.startsWith('/issues?')) {
      const label = /labels=([^&]*)/.exec(path)?.[1]
      const open = w.issues.filter(
        (i) => i.state === 'open' && (!label || i.labels.includes(decodeURIComponent(label)))
      )
      return { ok: true, status: 200, json: async () => open }
    }
    if (method === 'POST' && path === '/issues') {
      const made = {
        number: next++,
        state: 'open',
        title: body.title,
        body: body.body,
        labels: body.labels ?? [],
        user: { login: 'github-actions[bot]' },
      }
      made.html_url = `https://github.com/o/r/issues/${made.number}`
      w.issues.push(made)
      return { ok: true, status: 201, json: async () => made }
    }
    const patch = /^\/issues\/(\d+)$/.exec(path)
    if (method === 'PATCH' && patch) {
      const issue = w.issues.find((i) => i.number === Number(patch[1]))
      Object.assign(issue, body)
      return { ok: true, status: 200, json: async () => issue }
    }
    return { ok: false, status: 500, json: async () => ({}) }
  }
  return w
}

const NOON = new Date('2026-12-28T11:00:00Z') // 12:00 in Zurich
const KEYS = { GH_TOKEN: 'gh', TG_TOKEN: 'secret-token', TG_CHAT: '42' }
const alert = (w, ids, more = {}) =>
  alertOwner({
    repo: 'o/r',
    title: 'Something is wrong',
    author: 'github-actions[bot]',
    ids,
    text: ids.map((id) => `- ${id}`).join('\n'),
    message: `Wrong: ${ids.join(', ')}.`,
    env: KEYS,
    fetch: w.fetch,
    now: NOON,
    ...more,
  })

test('the first wrong thing opens an issue and sends one message with one button to it', async () => {
  const w = world()
  const did = await alert(w, ['a'])
  assert.deepEqual(did, { issue: 'open', url: 'https://github.com/o/r/issues/100', message: true, told: true })
  assert.equal(w.sent.length, 1)
  assert.equal(w.sent[0].text, 'Wrong: a.')
  assert.deepEqual(w.sent[0].reply_markup.inline_keyboard, [
    [{ text: 'See what is wrong', url: 'https://github.com/o/r/issues/100' }],
  ])
  assert.equal(w.sent[0].chat_id, '42')
})

test('the set is recorded as told only after the message was delivered', async () => {
  const w = world()
  await alert(w, ['a'])
  // Written as not told, then the message, then written as told.
  assert.deepEqual(w.calls, ['GET /issues', 'POST /issues', 'telegram', 'PATCH /issues/100'])
  assert.deepEqual(recordedSet(w.issues[0].body), ['a'])
})

test('the same thing wrong at the next run updates the issue and sends nothing', async () => {
  const w = world()
  await alert(w, ['a'])
  const did = await alert(w, ['a'])
  assert.deepEqual([did.issue, did.message], ['update', false])
  assert.equal(w.sent.length, 1)
  assert.deepEqual(recordedSet(w.issues[0].body), ['a'])
})

test('one more wrong, or one fewer, is news', async () => {
  const w = world()
  await alert(w, ['a'])
  await alert(w, ['b', 'a'])
  await alert(w, ['b'])
  assert.deepEqual(
    w.sent.map((m) => m.text),
    ['Wrong: a.', 'Wrong: b, a.', 'Wrong: b.']
  )
  assert.equal(w.issues.length, 1, 'one issue for all of it')
})

test('a message that did not go is not recorded, and is sent again by the next run', async () => {
  const w = world({ telegram: 500 })
  const did = await alert(w, ['a'])
  assert.deepEqual([did.told, did.why], [false, 'nobody was told: Telegram answered 500'])
  assert.deepEqual(recordedSet(w.issues[0].body), [], 'the issue is written, and records nothing as told')
  assert.match(w.issues[0].body, /^- a$/m)
  w.telegram = 200
  const again = await alert(w, ['a'])
  assert.deepEqual([again.message, again.told], [true, true])
  assert.equal(w.sent.length, 1)
  assert.deepEqual(recordedSet(w.issues[0].body), ['a'])
})

test('without the secrets the issue is still written, and the caller is told nobody was', async () => {
  const w = world()
  const did = await alert(w, ['a'], { env: { GH_TOKEN: 'gh' } })
  assert.deepEqual([did.issue, did.told, did.why], ['open', false, 'nobody was told: the Telegram secrets are missing'])
  assert.equal(w.issues.length, 1)
  assert.ok(!w.calls.includes('telegram'))
})

test('a failure to reach Telegram never carries the token', async () => {
  const w = world({ telegram: 'down' })
  const did = await alert(w, ['a'])
  assert.equal(did.why, 'nobody was told: Telegram could not be reached')
  await assert.rejects(
    () => tell('x', { text: 'b', url: 'https://example.org' }, { env: KEYS, fetch: w.fetch, now: NOON }),
    (error) => !error.message.includes('secret-token')
  )
})

test('nothing wrong any more closes the issue and sends nothing', async () => {
  const w = world()
  await alert(w, ['a'])
  const did = await alert(w, [], { cleared: 'All there again.' })
  assert.deepEqual([did.issue, did.message], ['close', false])
  assert.equal(w.issues[0].state, 'closed')
  assert.equal(w.issues[0].body, 'All there again.')
  assert.equal(w.sent.length, 1)
  // And with none open there is nothing to do.
  const none = await alert(world(), [])
  assert.deepEqual([none.issue, none.message], ['none', false])
})

test('a new wrong thing after a closed issue opens a new one', async () => {
  const w = world()
  await alert(w, ['a'])
  await alert(w, [])
  await alert(w, ['a'])
  assert.deepEqual(
    w.issues.map((i) => i.state),
    ['closed', 'open']
  )
  assert.equal(w.sent.length, 2)
})

test('nights in Zurich are quiet: it arrives without a sound', async () => {
  assert.equal(quiet(new Date('2026-12-28T21:30:00Z')), true) // 22:30
  assert.equal(quiet(new Date('2026-12-28T05:30:00Z')), true) // 06:30
  assert.equal(quiet(new Date('2026-12-28T06:30:00Z')), false) // 07:30
  assert.equal(quiet(new Date('2026-07-01T19:30:00Z')), false) // 21:30 in summer
  const night = world()
  await alert(night, ['a'], { now: new Date('2026-12-28T23:00:00Z') })
  assert.equal(night.sent[0].disable_notification, true)
  const day = world()
  await alert(day, ['a'])
  assert.equal(day.sent[0].disable_notification, false)
})

test('an issue somebody else opened under the same title is not taken for ours', async () => {
  const forged = {
    number: 7,
    state: 'open',
    title: 'Something is wrong',
    body: alertBody('- a', ['a'], true),
    labels: [],
    user: { login: 'somebody' },
    html_url: 'https://github.com/o/r/issues/7',
  }
  // By author: a forged record of "already told" must not keep the owner from hearing.
  const w = world({ issues: [forged] })
  const did = await alert(w, ['a'])
  assert.deepEqual([did.issue, did.message, did.url], ['open', true, 'https://github.com/o/r/issues/101'])
  // By label: only people with write access can set one.
  const byLabel = world({ issues: [forged] })
  assert.equal(await findAlert({ repo: 'o/r', title: forged.title, label: 'watch', env: KEYS, fetch: byLabel.fetch }), undefined)
  await assert.rejects(() => findAlert({ repo: 'o/r', title: forged.title, env: KEYS, fetch: byLabel.fetch }))
})

test('what the caller keeps in the issue comes back, and the body quotes nothing but what it was given', async () => {
  const w = world()
  await alert(w, ['a'], { state: { stuck: [{ id: 'a', why: 'trust' }] } })
  assert.deepEqual(recordedState(w.issues[0].body), { stuck: [{ id: 'a', why: 'trust' }] })
  assert.equal(recordedState('no record'), null)
  assert.equal(recordedState('<!-- state: !!! -->'), null)
  assert.match(w.issues[0].body, /^- a\n\n<!-- red: a -->\n<!-- state: [A-Za-z0-9+/=]+ -->$/)
})

test('decided without the network: open, update, close, none', () => {
  assert.deepEqual(decideAlert(['a'], undefined), { issue: 'open', message: true })
  assert.deepEqual(decideAlert(['a'], alertBody('', ['a'], true)), { issue: 'update', message: false })
  assert.deepEqual(decideAlert(['a'], alertBody('', ['a'], false)), { issue: 'update', message: true })
  assert.deepEqual(decideAlert(['a'], 'a body with no record'), { issue: 'update', message: true })
  assert.deepEqual(decideAlert([], alertBody('', ['a'], true)), { issue: 'close', message: false })
  assert.deepEqual(decideAlert([], undefined), { issue: 'none', message: false })
})

test('an id that would break the record is refused', async () => {
  await assert.rejects(() => alert(world(), ['a,b']))
})
