// Telling the owner that something is wrong: ONE issue that names it, and
// ONE message when what is wrong changes. For any job, in any repository,
// that must not fail in silence.
//
// WHY THIS IS ITS OWN FILE. The truth watch had this inside it. On 2026-12-28
// three package releases sat unpublished for hours and nobody was told, and
// the publish job in bitbaum/kits needed the same thing. The watch for that
// ran on a timer and has been off since 2026-11-15; nothing here wakes up to
// look around. The job that fails tells, when it fails.
//
// The rules, and each is here because its absence cost something:
//   - The issue NAMES what is wrong and links the run. It never quotes a
//     job's output: on 2026-12-26 that copied into a public issue the very
//     name an audit exists to keep off public pages.
//   - A message only when the set of wrong things CHANGED. The same thing
//     wrong tomorrow is not news. A caller may ask for less: a message only
//     when something was ADDED (`news: 'added'`), and only about the part of
//     the list worth one (`worth`). The package updater does: on 2026-12-31
//     its list held a refusal that was gone by the next run, and one fewer
//     thing stuck is not something to wake a phone for.
//   - The set is recorded as told only AFTER the message was delivered, so
//     one that failed is sent again by the next run and not taken for old.
//   - Every message has one button. Nothing arrives that cannot be acted on
//     with one tap.
//   - Between 22:00 and 07:00 in Zurich it arrives without a sound.
//   - Missing secrets do not stop the issue being written. The caller is
//     told that nobody was reached, in those words, and decides what that
//     means for its run.
//
// From another repository: fetch this file at a PINNED commit of
// bitbaum/fleet and import it; do not copy it (SHARED.md, "Telling the
// owner"). It needs a token that may write issues (GH_TOKEN) and, to reach
// the phone, TG_TOKEN and TG_CHAT.

// Quiet from 22:00 to 07:00 in Zurich: it arrives, it wakes nobody.
export function quiet(date) {
  const h = Number(
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Europe/Zurich',
    }).format(date)
  )
  return h >= 22 || h < 7
}

// The set an open issue last recorded as told, read back from its body.
// Null when the body carries no record at all.
export function recordedSet(body) {
  const m = /<!-- red: ([^>]*) -->/.exec(body ?? '')
  return m ? m[1].split(',').filter(Boolean).sort() : null
}

// What the caller kept in the issue for its next run (`state`), or null.
export function recordedState(body) {
  const m = /<!-- state: ([A-Za-z0-9+/=]*) -->/.exec(body ?? '')
  if (!m) return null
  try {
    return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'))
  } catch {
    return null
  }
}

// Decided without touching the network, so it can be tested: a changed set
// is one message, an unchanged one is none, an empty one closes the issue
// quietly.
//
// `worth` is the part of `ids` the owner hears about (all of it, unless the
// caller says otherwise): the issue stays open while anything is wrong, and
// the record holds only what was told. With `news: 'added'` a message goes
// only when `worth` holds something the record does not.
export function decideAlert(ids, openIssueBody, { worth = ids, news = 'changed' } = {}) {
  if (!ids.length) return { issue: openIssueBody == null ? 'none' : 'close', message: false }
  const now = [...worth].sort()
  const before = recordedSet(openIssueBody) ?? []
  const changed = news === 'added' ? now.some((id) => !before.includes(id)) : before.join(',') !== now.join(',')
  return { issue: openIssueBody == null ? 'open' : 'update', message: changed }
}

// The issue's text: what the caller wrote, and the two records under it.
export function alertBody(text, ids, told, state) {
  const lines = [text, '', `<!-- red: ${told ? [...ids].sort().join(',') : ''} -->`]
  if (state !== undefined)
    lines.push(`<!-- state: ${Buffer.from(JSON.stringify(state), 'utf8').toString('base64')} -->`)
  return lines.join('\n')
}

// One message, one button. Throws with "nobody was told" when it did not go.
export async function tell(text, button, { env = process.env, fetch = globalThis.fetch, now = new Date() } = {}) {
  const token = env.TG_TOKEN
  const chat = env.TG_CHAT
  if (!token || !chat) throw new Error('nobody was told: the Telegram secrets are missing')
  let res
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        text,
        disable_notification: quiet(now),
        reply_markup: { inline_keyboard: [[button]] },
        link_preview_options: { is_disabled: true },
      }),
    })
  } catch {
    // Not the error itself: its text may carry the address, and the token is in it.
    throw new Error('nobody was told: Telegram could not be reached')
  }
  if (!res.ok) throw new Error(`nobody was told: Telegram answered ${res.status}`)
}

// The open issue this alert owns, or undefined. Whose issue it is cannot be
// decided by its title alone in a public repository, where anybody may open
// one: it must carry `label` (only people with write access can set one) or
// be written by `author` (the login a workflow's own token writes as).
export async function findAlert({ repo, title, label, author, env = process.env, fetch = globalThis.fetch }) {
  if (!label && !author) throw new Error('findAlert needs a label or an author to know its own issue')
  const gh = github(repo, env, fetch)
  const open = (await gh(`/issues?state=open&per_page=100${label ? `&labels=${encodeURIComponent(label)}` : ''}`)) ?? []
  return open
    .filter((i) => !i.pull_request && i.title === title && (!author || i.user?.login === author))
    .sort((a, b) => a.number - b.number)[0]
}

function github(repo, env, fetch) {
  const token = env.GH_TOKEN ?? env.GITHUB_TOKEN
  return async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path}: ${res.status}`)
    return res.json()
  }
}

// Open, update or close the issue, and message the owner when the set
// changed. `ids` is what is wrong now, as short names with no comma in them;
// `text` is the issue's words (name what is wrong, link the run, quote no
// output); `message` is what the phone shows, or a function that is handed
// the ids the owner has not heard of yet and returns it; `state` is anything
// the caller wants back next time (`recordedState`). `worth` and `news` are
// decideAlert's: who wants the phone to hear less says so there.
//
// Returns what it did: { issue, url, message, told, why }. `told` is false
// with `why` when a message was due and did not go; the issue is written
// either way, and records the set only when it went.
export async function alertOwner({
  repo,
  title,
  label,
  author,
  ids,
  text,
  message,
  button = 'See what is wrong',
  cleared = 'Cleared.',
  state,
  worth = ids,
  news = 'changed',
  env = process.env,
  fetch = globalThis.fetch,
  now = new Date(),
}) {
  for (const id of [...ids, ...worth])
    if (/[,>]/.test(id)) throw new Error(`an id may not contain a comma or ">": ${id}`)
  const gh = github(repo, env, fetch)
  const issue = await findAlert({ repo, title, label, author, env, fetch })
  const plan = decideAlert(ids, issue ? (issue.body ?? '') : undefined, { worth, news })
  const heard = recordedSet(issue?.body) ?? []
  // Not told: the record is empty, so that the next run sends it again. Where
  // only an addition is news, what the owner already heard stays on record,
  // or the next run would tell it a second time.
  const body = (told) =>
    alertBody(text, told ? worth : news === 'added' ? worth.filter((id) => heard.includes(id)) : [], true, state)
  const write = (number, told) => gh(`/issues/${number}`, { method: 'PATCH', body: JSON.stringify({ body: body(told) }) })
  let number = issue?.number
  let url = issue?.html_url
  if (plan.issue === 'open') {
    // Written as "not told yet" first, and as told only after the message went.
    const made = await gh('/issues', {
      method: 'POST',
      body: JSON.stringify({ title, ...(label ? { labels: [label] } : {}), body: body(false) }),
    })
    number = made.number
    url = made.html_url
  } else if (plan.issue === 'update') {
    await write(number, !plan.message)
  } else if (plan.issue === 'close') {
    await gh(`/issues/${number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed', body: cleared }) })
  }
  if (!plan.message) return { issue: plan.issue, url, message: false, told: true }
  const words = typeof message === 'function' ? message(worth.filter((id) => !heard.includes(id))) : message
  try {
    await tell(words, { text: button, url }, { env, fetch, now })
  } catch (error) {
    return { issue: plan.issue, url, message: true, told: false, why: error.message }
  }
  await write(number, true)
  return { issue: plan.issue, url, message: true, told: true }
}
