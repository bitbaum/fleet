#!/usr/bin/env node
// Truth watch: one daily run of the audits that ask "is what we say still
// true", and one message to the owner when the answer changes to no.
//
// WHY THIS EXISTS. The audits it runs were each their own scheduled workflow.
// All of them were switched off on 2026-11-15, and for six weeks nothing
// checked a served page or a document against the registers while AGENTS.md
// went on describing them as running. An inspection on 2026-12-26 then found
// 63 untrue sentences in six products. So: ONE timer instead of ten (the run
// budget is the reason the ten were switched off), a message when it goes
// red, and a second place that notices when the watch itself has stopped
// (`alive`, called by ci.yml on every pull request here: no second timer).
//
//   truth-watch.mjs run [--drill]   run the audits, write truth-watch.json
//   truth-watch.mjs report          open, update or close the issue; message
//                                   the owner when the red set changed; exit 1
//                                   when anything is red
//   truth-watch.mjs alive           exit 1 when the watch is switched off or
//                                   has not finished a run in STALE_HOURS
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// What runs. `says` is the sentence the owner reads, so it names the harm,
// not the script. Exit 0 is clean, 1 is findings; anything else means the
// audit could not look, which is reported as its own kind of red: an audit
// that saw nothing must never read as a clean one.
export const AUDITS = [
  {
    id: 'live-claims',
    says: 'a live site says something that is not true',
    cmd: ['node', 'scripts/ci/live-claims-audit.mjs', '--check'],
  },
  {
    id: 'docs-truth',
    says: 'a document names something that does not exist',
    cmd: ['node', 'scripts/ci/docs-truth-audit.mjs', '--sweep', '--check', '--list'],
  },
  {
    id: 'org-drift',
    says: 'a public document contradicts the registers',
    cmd: ['bash', 'scripts/ci/org-drift-audit.sh', '--check'],
  },
  {
    id: 'product-identity',
    says: 'a product lacks its mission, vision, roadmap, changelog or profile',
    cmd: ['node', 'scripts/ci/product-identity-audit.mjs', '--check'],
  },
]

// One audit may take this long. The slowest, org-drift, reads every public
// repository's documents through the API: 4 to 6 minutes on a runner.
const AUDIT_TIMEOUT_MS = 12 * 60 * 1000
// The lines of an audit's output kept for the issue: its verdict is last.
const TAIL_LINES = 25
// The watch runs once a day. Two missed days is a stopped watch, not a late
// one; less than that would turn one slow morning into an alarm.
export const STALE_HOURS = 48
const WORKFLOW = 'truth-watch.yml'
const ISSUE_TITLE = 'Truth watch is red'
const LABEL = 'truth-watch'

export function kind(code) {
  if (code === 0) return 'green'
  return code === 1 ? 'red' : 'blind'
}

export function redSet(results) {
  return results
    .filter((r) => r.kind !== 'green')
    .map((r) => r.id)
    .sort()
}

// The red set an open issue last recorded, read back from its body.
export function recordedSet(body) {
  const m = /<!-- red: ([^>]*) -->/.exec(body ?? '')
  return m ? m[1].split(',').filter(Boolean).sort() : null
}

export function issueBody(results, runUrl, now) {
  const red = results.filter((r) => r.kind !== 'green')
  const lines = [
    `Checked ${now}. [The run](${runUrl}).`,
    '',
    ...red.flatMap((r) => [
      `### ${r.id}: ${r.kind === 'blind' ? 'could not look' : r.says}`,
      '',
      '```',
      r.tail,
      '```',
      '',
    ]),
    'Fix what is named above, or the register that names it. Raising a',
    'baseline is a decision a person sees in a pull request, not a fix.',
    '',
    `<!-- red: ${redSet(results).join(',')} -->`,
  ]
  return lines.join('\n')
}

export function messageText(results) {
  const red = results.filter((r) => r.kind === 'red')
  const blind = results.filter((r) => r.kind === 'blind')
  const parts = []
  if (red.length) parts.push(`Truth watch: ${red.map((r) => r.says).join('; ')}.`)
  if (blind.length)
    parts.push(
      `Truth watch could not look: ${blind.map((r) => r.id).join(', ')}. Until it can, a clean report means nothing.`
    )
  return parts.join(' ')
}

// What `report` must do, decided without touching the network so it can be
// tested: the whole point is that a changed red set is one message, an
// unchanged one is none, and green closes the issue quietly.
export function decide(results, openIssueBody) {
  const now = redSet(results)
  const before = recordedSet(openIssueBody)
  if (!now.length) return { issue: before ? 'close' : 'none', message: false }
  const changed = !before || before.join(',') !== now.join(',')
  return { issue: before ? 'update' : 'open', message: changed }
}

// Is the watch itself alive? `workflow` and `runs` are the API's answers.
export function alive(workflow, runs, nowMs) {
  if (!workflow) return { ok: true, why: 'the watch is not registered yet' }
  if (workflow.state !== 'active')
    return { ok: false, why: `the truth watch is switched off (${workflow.state})` }
  const done = runs.filter((r) => r.status === 'completed')
  const last = done.length
    ? Math.max(...done.map((r) => Date.parse(r.updated_at)))
    : Date.parse(workflow.created_at)
  const hours = (nowMs - last) / 3_600_000
  if (hours > STALE_HOURS)
    return {
      ok: false,
      why: `the truth watch has not finished a run for ${Math.round(hours)} hours`,
    }
  return { ok: true, why: `last finished ${Math.round(hours)} hours ago` }
}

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

const repo = () => process.env.GITHUB_REPOSITORY ?? 'bitbaum/fleet'

async function gh(path, init = {}) {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${repo()}${path}`, {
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

// Every message carries one button: the owner reads it and presses once.
async function tell(text, button) {
  const token = process.env.TG_TOKEN
  const chat = process.env.TG_CHAT
  if (!token || !chat) throw new Error('the Telegram secrets are missing: nobody was told')
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chat,
      text,
      disable_notification: quiet(new Date()),
      reply_markup: { inline_keyboard: [[button]] },
      link_preview_options: { is_disabled: true },
    }),
  })
  if (!res.ok) throw new Error(`Telegram answered ${res.status}: nobody was told`)
}

function runAudits(drill) {
  const results = AUDITS.map((a) => {
    const r = spawnSync(a.cmd[0], a.cmd.slice(1), {
      encoding: 'utf8',
      timeout: AUDIT_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    })
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd()
    const code = r.status ?? 2
    console.log(`\n== ${a.id} (exit ${code})\n${out}`)
    return {
      id: a.id,
      says: a.says,
      kind: kind(code),
      tail: out.split('\n').slice(-TAIL_LINES).join('\n'),
    }
  })
  writeFileSync('truth-watch.json', JSON.stringify({ drill, results }, null, 2))
}

async function report() {
  const { drill, results } = JSON.parse(readFileSync('truth-watch.json', 'utf8'))
  const runUrl = `https://github.com/${repo()}/actions/runs/${process.env.GITHUB_RUN_ID}`
  const now = new Date().toISOString()
  const open = (await gh(`/issues?state=open&labels=${LABEL}&per_page=20`)) ?? []
  const issue = open.find((i) => i.title === ISSUE_TITLE)
  const plan = decide(results, issue?.body)
  let url = issue?.html_url
  if (plan.issue === 'open') {
    const made = await gh('/issues', {
      method: 'POST',
      body: JSON.stringify({
        title: ISSUE_TITLE,
        labels: [LABEL],
        body: issueBody(results, runUrl, now),
      }),
    })
    url = made.html_url
  } else if (plan.issue === 'update') {
    await gh(`/issues/${issue.number}`, {
      method: 'PATCH',
      body: JSON.stringify({ body: issueBody(results, runUrl, now) }),
    })
  } else if (plan.issue === 'close') {
    await gh(`/issues/${issue.number}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'closed', body: `Green again at ${now}. [The run](${runUrl}).` }),
    })
  }
  console.log(`issue: ${plan.issue}; message: ${plan.message}; red: ${redSet(results).join(', ') || 'nothing'}`)
  // The message goes last and its failure is the run's failure: a watch that
  // found something and told nobody is the state this file exists to end.
  if (drill)
    await tell(
      'Test of the truth watch. Nothing new is wrong; this proves the message reaches you.',
      { text: 'See the run', url: runUrl }
    )
  else if (plan.message) await tell(messageText(results), { text: 'See what is wrong', url })
  if (redSet(results).length) process.exit(1)
}

async function aliveCheck() {
  const workflow = await gh(`/actions/workflows/${WORKFLOW}`)
  const runs = workflow
    ? ((await gh(`/actions/workflows/${WORKFLOW}/runs?branch=main&per_page=20`))?.workflow_runs ?? [])
    : []
  const verdict = alive(workflow, runs, Date.now())
  console.log(`${verdict.ok ? '✓' : '✗'} ${verdict.why}`)
  if (!verdict.ok) {
    console.log('  Switch it on again (Actions > Truth watch > Enable), or run it once by hand.')
    console.log('  It is the only thing that checks what our sites and documents say.')
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2]
  const go = { run: () => runAudits(process.argv.includes('--drill')), report, alive: aliveCheck }[mode]
  if (!go) {
    console.error('usage: truth-watch.mjs run [--drill] | report | alive')
    process.exit(2)
  }
  await go()
}
