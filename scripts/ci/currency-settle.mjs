#!/usr/bin/env node
/**
 * What becomes of a floor pull request after it was opened.
 *
 * WHY THIS EXISTS. currency-reconciler.mjs plans, internal-currency.yml opens
 * the pull request, and the header of that workflow says the rest "already
 * works and needs no human": the repository's checks, then auto-merge-sweep.
 * That sweep has been switched off since 2026-12-23. What merges since then is
 * whatever arms GitHub's auto-merge on a new pull request, and that reaches
 * only some repositories. Measured 2026-12-28: eight floor pull requests open,
 * four of them green and mergeable with nothing left to take them (one since
 * 23 December), one in conflict for two days, one red for two days, and
 * nobody had been told about any of them. Three packages released that day
 * were published and were not in those products.
 *
 * So the job that opens a pull request also finishes it, in the run it already
 * has. Nothing here runs on a timer of its own.
 *
 *   merge   its own pull request, green on every check that reported and
 *           CLEAN by GitHub's own word, with the head commit named in the
 *           request, so a push in between refuses the merge.
 *   arm     GitHub's auto-merge where the repository has a required check
 *           that has not finished: GitHub then merges it when that is green,
 *           and no run has to come back for it.
 *   update  the branch when the repository wants it level with main.
 *   close   a conflicting one that nothing is planned for any more: main got
 *           those versions another way. (A conflicting one that IS planned was
 *           replaced by the update job just before.)
 *   tell    for a red one, a blocked one, and one a person holds: the run
 *           summary and ONE issue in this repository name them. The same
 *           issue names a package a repository carries as a file that npm
 *           has a newer version of; that one is never touched.
 *
 * WHAT IT WILL NOT DO, each because the opposite would be a way around a rule:
 *   - Merge a pull request with a failed, cancelled or unfinished check, or
 *     one GitHub does not call CLEAN. The token belongs to an owner of the
 *     organisation, and for an owner the merge API goes through where a rule
 *     on the branch would stop anybody else. So the refusal is decided HERE,
 *     from what was read, and never left to GitHub.
 *   - Merge one that no check ever ran on.
 *   - Touch a draft, a pull request with a hold label, or one that carries a
 *     commit this workflow did not write: that is a person's repair, and theirs
 *     to merge. It is named in the issue instead.
 *   - Touch a pull request it did not open: another branch, another title, a
 *     fork, another account.
 *   - Read or name a private repository. The run log is public.
 *
 * It asks nothing more of a pull request than its own checks. What makes the
 * other products wait for the trial products is offeredRelease() in the plan
 * (docs/package-rollouts.md, "What makes the others wait"), and a withdrawn
 * release is never offered at all. A second gate that asked for a deploy and
 * a browser run on the trial product was removed on 2026-12-28: nothing
 * called it and nothing could pass it.
 *
 *   node scripts/ci/currency-settle.mjs --phase=before|opened|after
 *        [--repo=owner/name] [--plan=<matrix.json>] [--waiting=<waiting.json>]
 *        [--vendored=<vendored.json>] [--wait-minutes=20] [--dry-run]
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BUMP_SUBJECT, mayReplaceCurrencyBranch } from "./currency-branch-policy.mjs";
import { withGitHubReadRetry } from "./github-api-read.mjs";

export const BRANCH = "fleet/internal-currency";
export const HOLD_LABELS = ["hold", "no-automerge", "do-not-merge", "wip"];
export const ISSUE_TITLE = "Package updates that need a person";
/** After this long without a single check, none is coming: only a push starts one. */
export const NO_CHECKS_HOURS = 2;

/**
 * One word for every check on the head commit. A check run reports status and
 * conclusion; a commit status (an outside service) reports a state.
 */
export function checksVerdict(contexts) {
  const list = contexts ?? [];
  const name = (c) => c.name ?? c.context ?? "a check";
  const isStatus = (c) => c.__typename === "StatusContext" || (c.state !== undefined && c.status === undefined);
  const pending = (c) => (isStatus(c) ? c.state === "PENDING" || c.state === "EXPECTED" : c.status !== "COMPLETED");
  const ok = (c) => (isStatus(c) ? c.state === "SUCCESS" : /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(c.conclusion ?? ""));
  if (!list.length) return { verdict: "none", failing: [] };
  // A failure counts even while another check still runs: it will not turn.
  const failing = list.filter((c) => !pending(c) && !ok(c)).map((c) => `${name(c)} (${(c.conclusion ?? c.state ?? "failed").toLowerCase()})`);
  if (failing.length) return { verdict: "red", failing };
  if (list.some(pending)) return { verdict: "pending", failing: [] };
  return { verdict: "green", failing: [] };
}

/**
 * Is this the pull request this workflow opened, and still only that?
 *
 * Agents and people push under the same account, so the account alone proves
 * nothing: the branch, the title and every commit have to be the workflow's.
 * "repaired" is the workflow's pull request with somebody's commit on it.
 */
export function ownership(pr, login) {
  if (pr.headRefName !== BRANCH || pr.isCrossRepository || pr.title !== BUMP_SUBJECT) return "not-ours";
  if (!login || pr.author?.login !== login) return "not-ours";
  const commits = pr.commits ?? [];
  // More commits than were read: what was not read cannot be vouched for.
  if ((pr.commitCount ?? commits.length) > commits.length) return "repaired";
  return mayReplaceCurrencyBranch(commits) ? "ours" : "repaired";
}

/** The repository's own allowed way to merge; squash first, as the fleet does. */
export function mergeMethod(repo) {
  if (repo.squashMergeAllowed) return "squash";
  if (repo.mergeCommitAllowed) return "merge";
  if (repo.rebaseMergeAllowed) return "rebase";
  return null;
}

const shortName = (repo) => repo.split("/").pop();

/**
 * What to do with one pull request. Pure: everything it knows is handed in.
 *
 * `phase`   before  the run has not planned yet: only merge what an earlier run
 *                   left green, so the plan is made against the new main.
 *           opened  the update job has just pushed this one: arm it, no more.
 *           after   every update is pushed: finish, and say what is stuck.
 * `planned` the repositories this run updates (null: the plan is not known).
 * `waiting` the repositories over the cap, replaced by the next run.
 *
 * Returns { action, why, tell?, poll? }. `tell` puts it in front of a person;
 * `poll` asks the caller to look again within the same run.
 */
export function decide(pr, repo, { login, phase = "after", planned = null, waiting = [], now = Date.now() } = {}) {
  const owned = ownership(pr, login);
  if (owned === "not-ours") return { action: "leave", why: "not a pull request this workflow opened" };
  if (owned === "repaired")
    return { action: "leave", tell: "person", why: "carries a commit this workflow did not write: a person repairs it and merges it" };
  if (pr.isDraft) return { action: "leave", tell: "person", why: "is a draft: somebody holds it" };
  const held = (pr.labels ?? []).find((label) => HOLD_LABELS.includes(label));
  if (held) return { action: "leave", tell: "person", why: `carries the label "${held}"` };

  if (pr.mergeable === "CONFLICTING") {
    if (phase !== "after") return { action: "wait", why: "conflicts with main: the update that follows replaces the branch" };
    if (planned === null) return { action: "wait", tell: "conflict", why: "conflicts with main, and this run has no plan to replace it from" };
    if (planned.includes(shortName(repo.nameWithOwner)))
      return { action: "wait", tell: "conflict", why: "conflicts with main although this run was to replace it" };
    if (waiting.includes(shortName(repo.nameWithOwner)))
      return { action: "wait", why: "conflicts with main: over the cap this run, replaced by the next" };
    return { action: "close", why: "conflicts with main and nothing is planned for this repository any more: main has these versions or newer" };
  }
  if (pr.mergeable !== "MERGEABLE") return { action: "wait", poll: true, why: "GitHub has not yet said whether it merges" };

  const state = pr.mergeStateStatus;
  const armed = Boolean(pr.autoMergeRequest);
  const armable = repo.autoMergeAllowed && !armed && state === "BLOCKED";
  const checks = checksVerdict(pr.checks);

  if (checks.verdict === "red") return { action: "wait", tell: "red", why: `red: ${checks.failing.join(", ")}` };

  if (phase === "before") {
    // Only what is finished. Arming and waiting belong to the end of the run.
    if (checks.verdict === "green" && state === "CLEAN") return { action: "merge", why: "green and clean since an earlier run" };
    return { action: "wait", why: "not finished yet" };
  }

  if (checks.verdict === "none") {
    if (armable) return { action: "arm", why: "its required check has not started: GitHub merges it when that is green" };
    if (armed) return { action: "wait", why: "armed: GitHub merges it when the required check is green" };
    const hours = (now - Date.parse(pr.createdAt ?? "")) / 3_600_000;
    if (hours > NO_CHECKS_HOURS && phase === "after")
      return { action: "wait", tell: "no-checks", why: `no check has run on it in ${Math.floor(hours)} hours, and it is not merged unchecked` };
    return { action: "wait", poll: true, why: "no check has reported yet" };
  }

  if (checks.verdict === "pending") {
    if (armed) return { action: "wait", why: "armed: GitHub merges it when the required check is green" };
    if (state === "BEHIND") return { action: "update", why: "the repository wants the branch level with main" };
    if (armable) return { action: "arm", why: "its required check is running: GitHub merges it when that is green" };
    return { action: "wait", poll: true, why: "checks are running, and GitHub cannot be asked to merge it by itself here (no required check, or auto-merge is off)" };
  }

  // Every check that reported is green.
  if (state === "CLEAN") return { action: "merge", why: "green on every check, and clean" };
  if (state === "BEHIND") return { action: "update", why: "green, but the repository wants the branch level with main" };
  if (state === "BLOCKED") {
    const why = "green on every check that ran, and GitHub still blocks it: a required check never reported, or a review is asked for";
    return armable ? { action: "arm", tell: "blocked", why } : { action: "wait", tell: "blocked", why };
  }
  return { action: "wait", poll: true, why: `GitHub calls it ${String(state).toLowerCase()}` };
}

/**
 * The issue's text for what needs a person, and whether to write it at all.
 *
 * The record line is the one owner-alert.mjs reads (`<!-- red: … -->`), so
 * the day that file is on main this function's caller can hand over to it
 * without the issue changing shape. An unchanged set is not written again.
 */
const VENDORED_HEADING = "Carried as a file, and behind npm";

export function issuePlan(told, open, runUrl = "", { vendoredKnown = true } = {}) {
  const idOf = (t) => t.id ?? `${t.repo}#${t.number}`;
  const linkOf = (t) => (t.url ? `[${idOf(t)}](${t.url})` : `[${t.repo}#${t.number}](https://github.com/${t.repo}/pull/${t.number})`);
  const before = /<!-- red: ([^>]*) -->/.exec(open?.body ?? "")?.[1] ?? null;
  // Without a plan (it failed) the files carried are not known this time.
  // Not known is not gone: what the issue says about them stands, word for word.
  const kept = vendoredKnown ? [] : (before ?? "").split(",").filter((id) => id.endsWith(":vendored"));
  const keptLines = kept.length ? (open.body.split(`**${VENDORED_HEADING}**\n\n`)[1] ?? "").split("\n\n")[0].split("\n").filter(Boolean) : [];
  const ids = [...told.map((t) => `${idOf(t)}:${t.tell}`), ...kept].sort();
  if (!ids.length) return open ? { op: "close" } : { op: "none" };
  if (open && before === ids.join(",")) return { op: "none" };
  const heading = {
    red: "A check failed",
    blocked: "Green, and GitHub will not merge it",
    conflict: "In conflict with main",
    "no-checks": "No check ever ran",
    person: "Held by a person",
    refused: "This workflow was refused",
    vendored: VENDORED_HEADING,
  };
  const lines = [
    "Package updates this workflow cannot finish, or may not make. Each stays behind on the shared packages until somebody acts.",
    "",
  ];
  for (const [kind, title] of Object.entries(heading)) {
    const rows = told.filter((t) => t.tell === kind).sort((a, b) => a.repo.localeCompare(b.repo));
    const stand = kind === "vendored" ? keptLines : [];
    if (!rows.length && !stand.length) continue;
    lines.push(`**${title}**`, "");
    for (const t of rows) lines.push(`- ${linkOf(t)}: ${t.why}`);
    lines.push(...stand, "");
  }
  if (runUrl) lines.push(`Written by ${runUrl}. It closes itself when the list is empty.`, "");
  lines.push(`<!-- red: ${ids.join(",")} -->`);
  return { op: open ? "update" : "open", body: lines.join("\n") };
}

/**
 * A package carried as a file and behind npm (currency-reconciler.mjs,
 * vendoredBehind), as a line for the same issue. No pull request stands
 * behind it: this workflow does not replace somebody's file.
 */
export function vendoredTold(entry, owner = "bitbaum") {
  const repo = entry.repo.includes("/") ? entry.repo : `${owner}/${entry.repo}`;
  return {
    repo,
    tell: "vendored",
    id: `${repo}:${entry.name}@${entry.version}`,
    url: `https://github.com/${repo}/blob/HEAD/${entry.path}`,
    why: `${entry.name} ${entry.version} is a file in the repository (${entry.path}); npm has ${entry.latest}. This workflow does not replace files: somebody puts in the newer one, or the published range.`,
  };
}

/** Why GitHub said no, in words that name the missing right when that is it. */
export function refusal(error, repo, action) {
  const detail = String(error?.stderr ?? error?.message ?? error)
    .replace(/(?:gh[opsu]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, "[redacted]")
    .trim()
    .split("\n")
    .slice(0, 3)
    .join(" ")
    .slice(0, 300);
  if (/Resource not accessible|HTTP 403|HTTP 404|must have (?:push|admin|write)|does not have (?:the )?(?:correct )?permission/i.test(detail)) {
    const needs = action === "arm" || action === "update" || action === "close"
      ? "Pull requests: write and Contents: write"
      : "Contents: write";
    return `the token may not ${action} in ${repo}: FLEET_PAT needs ${needs} there (a classic token: the repo scope). GitHub said: ${detail}`;
  }
  return `GitHub refused to ${action} in ${repo}: ${detail}`;
}

// ── the acting half ──────────────────────────────────────────────────────────

const QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner isPrivate isArchived
    autoMergeAllowed squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed deleteBranchOnMerge
    pullRequests(headRefName: $branch, states: OPEN, first: 5) {
      nodes {
        id number title isDraft createdAt
        author { login }
        headRefName headRefOid isCrossRepository
        mergeable mergeStateStatus
        autoMergeRequest { mergeMethod }
        labels(first: 30) { nodes { name } }
        commits(first: 100) { totalCount nodes { commit { messageHeadline parents { totalCount } } } }
        last: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { name status conclusion }
          ... on StatusContext { context state }
        } } } } } }
      }
    }
  }
}`;

function gh(args, { input } = {}) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input,
  });
}
const read = (args) => withGitHubReadRetry(() => gh(args));

/** One repository's open floor pull requests, in the shape decide() takes. */
export function fromGraphQL(data) {
  const r = data?.data?.repository;
  if (!r) return null;
  const repo = {
    nameWithOwner: r.nameWithOwner, isPrivate: r.isPrivate, isArchived: r.isArchived,
    autoMergeAllowed: r.autoMergeAllowed, squashMergeAllowed: r.squashMergeAllowed,
    mergeCommitAllowed: r.mergeCommitAllowed, rebaseMergeAllowed: r.rebaseMergeAllowed,
    deleteBranchOnMerge: r.deleteBranchOnMerge,
  };
  const prs = (r.pullRequests?.nodes ?? []).map((p) => ({
    id: p.id, number: p.number, title: p.title, isDraft: p.isDraft, createdAt: p.createdAt,
    author: p.author, headRefName: p.headRefName, headRefOid: p.headRefOid,
    isCrossRepository: p.isCrossRepository, mergeable: p.mergeable, mergeStateStatus: p.mergeStateStatus,
    autoMergeRequest: p.autoMergeRequest, labels: (p.labels?.nodes ?? []).map((l) => l.name),
    commitCount: p.commits?.totalCount ?? 0,
    // The shape currency-branch-policy.mjs judges: a subject and the parents.
    commits: (p.commits?.nodes ?? []).map(({ commit }) => ({
      commit: { message: commit.messageHeadline }, parents: Array.from({ length: commit.parents?.totalCount ?? 0 }),
    })),
    checks: p.last?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [],
  }));
  return { repo, prs };
}

function readRepo(full) {
  const [owner, name] = full.split("/");
  return fromGraphQL(JSON.parse(read(["api", "graphql", "-f", `query=${QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `branch=${BRANCH}`])));
}

/** Public repositories with an open floor pull request, by search. */
function openEverywhere(owner) {
  const q = `org:${owner} is:pr is:open is:public archived:false head:${BRANCH}`;
  const out = read(["api", "-X", "GET", "search/issues", "-f", `q=${q}`, "-f", "per_page=100", "--jq", ".items[].repository_url"]);
  return [...new Set(out.split("\n").filter(Boolean).map((url) => url.split("/").slice(-2).join("/")))];
}

function act(decision, pr, repo, { dryRun }) {
  const full = repo.nameWithOwner;
  if (dryRun) return `would ${decision.action}`;
  if (decision.action === "merge") {
    const method = mergeMethod(repo);
    if (!method) throw new Error(`${full} allows no way to merge`);
    gh(["api", "-X", "PUT", `repos/${full}/pulls/${pr.number}/merge`, "-f", `merge_method=${method}`, "-f", `sha=${pr.headRefOid}`]);
    if (!repo.deleteBranchOnMerge) {
      try { gh(["api", "-X", "DELETE", `repos/${full}/git/refs/heads/${BRANCH}`]); } catch { /* already gone */ }
    }
    return `merged (${method})`;
  }
  if (decision.action === "arm") {
    const method = (mergeMethod(repo) ?? "squash").toUpperCase();
    gh(["api", "graphql", "-f", `id=${pr.id}`, "-f", `method=${method}`, "-f",
      "query=mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { clientMutationId } }"]);
    return "armed";
  }
  if (decision.action === "update") {
    gh(["api", "-X", "PUT", `repos/${full}/pulls/${pr.number}/update-branch`, "-f", `expected_head_sha=${pr.headRefOid}`]);
    return "branch updated";
  }
  if (decision.action === "close") {
    gh(["api", "-X", "POST", `repos/${full}/issues/${pr.number}/comments`, "-f",
      "body=Closed by bitbaum/fleet `internal-currency.yml`: it conflicts with main, and nothing is planned for this repository any more, so main already has these versions or newer. The next release opens a new one."]);
    gh(["api", "-X", "PATCH", `repos/${full}/pulls/${pr.number}`, "-f", "state=closed"]);
    try { gh(["api", "-X", "DELETE", `repos/${full}/git/refs/heads/${BRANCH}`]); } catch { /* already gone */ }
    return "closed";
  }
  return decision.action;
}

/** What each phase may do; the first two act on one thing and leave the rest. */
export const ACTS = { before: ["merge"], opened: ["arm"], after: ["merge", "arm", "update", "close"] };

/**
 * GitHub refuses to arm a pull request that has nothing required outstanding
 * ("is in clean status"), and one in a repository with no required check or
 * with auto-merge off, and one that something else armed a second earlier.
 * None of that is a fault: it is merged directly, or already on its way.
 */
export function armNotNeeded(message) {
  return /clean status|unstable status|rules not configured|not allowed for this repository|already enabled/i.test(message ?? "");
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function writeIssue(told, { dryRun, fleet, runUrl, vendoredKnown }) {
  const env = { ...process.env, GH_TOKEN: process.env.ISSUE_TOKEN || process.env.GH_TOKEN || "" };
  const run = (args) => execFileSync("gh", args, { encoding: "utf8", timeout: 60_000, env, stdio: ["ignore", "pipe", "pipe"] });
  const open = JSON.parse(run(["issue", "list", "--repo", fleet, "--state", "open", "--search", `in:title "${ISSUE_TITLE}"`, "--json", "number,title,body"]))
    .find((issue) => issue.title === ISSUE_TITLE) ?? null;
  const plan = issuePlan(told, open, runUrl, { vendoredKnown });
  if (dryRun || plan.op === "none") return plan.op;
  if (plan.op === "open") run(["issue", "create", "--repo", fleet, "--title", ISSUE_TITLE, "--body", plan.body]);
  if (plan.op === "update") run(["issue", "edit", String(open.number), "--repo", fleet, "--body", plan.body]);
  if (plan.op === "close") run(["issue", "close", String(open.number), "--repo", fleet, "--comment", "Nothing is stuck any more."]);
  return plan.op;
}

async function main() {
  const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=") ?? fallback;
  const owner = process.env.GH_OWNER || "bitbaum";
  const phase = arg("phase", "after");
  if (!["before", "opened", "after"].includes(phase)) throw new Error(`Unknown phase: ${phase}`);
  const dryRun = process.argv.includes("--dry-run");
  const only = arg("repo", null);
  const waitMinutes = Number(arg("wait-minutes", "20"));
  const list = (file) => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
  const matrix = list(arg("plan", null));
  const planned = matrix ? matrix.map((entry) => shortName(entry.repo ?? entry)) : null;
  const waiting = list(arg("waiting", null)) ?? [];
  const vendored = list(arg("vendored", null));
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : "";

  const login = JSON.parse(read(["api", "graphql", "-f", "query={ viewer { login } }"])).data.viewer.login;
  const repos = only ? [only] : [...new Set([...openEverywhere(owner), ...(planned ?? []).map((name) => `${owner}/${name}`)])].sort();

  const lines = [];
  const told = [];
  let failed = 0;
  const say = (line) => { lines.push(line); console.log(line); };

  // One pass over every pull request; a pass repeats only for those that asked
  // to be looked at again, and only while the minutes last.
  // At the end of the run that is the bounded wait for checks to finish. In the
  // other two phases it is only GitHub's own lazy answer to "does it merge?",
  // which is "unknown" the first time a pull request is asked about.
  let again = repos;
  const pause = phase === "after" ? 60_000 : 5_000;
  const deadline = Date.now() + (phase === "after" ? waitMinutes * 60_000 : 45_000);
  const last = new Map();
  for (let round = 0; round < 120 && again.length; round++) {
    const next = [];
    for (const full of again) {
      let found;
      try {
        found = readRepo(full);
      } catch (error) {
        failed++;
        last.set(full, { line: `- ${full}: could not be read (${refusal(error, full, "read")})` });
        continue;
      }
      // Never a private name in a public log, and nothing in an archive.
      if (!found || found.repo.isPrivate || found.repo.isArchived) continue;
      if (!found.prs.length) {
        // It was open a minute ago: GitHub's auto-merge, or a person, took it.
        for (const [key, entry] of last)
          if (key.startsWith(`${full}#`) && !/: merged|: closed/.test(entry.line))
            last.set(key, { line: `- ${key}: no longer open — merged or closed while this run waited`, told: null });
        continue;
      }
      for (const pr of found.prs) {
        const decision = decide(pr, found.repo, { login, phase, planned, waiting });
        let { action: outcome, tell, why, poll } = decision;
        if (ACTS[phase].includes(decision.action)) {
          try {
            outcome = act(decision, pr, found.repo, { dryRun });
            // Brought level with main: its checks start again, so look again.
            if (decision.action === "update") poll = true;
          } catch (error) {
            const reason = refusal(error, full, decision.action);
            if (decision.action === "arm" && armNotNeeded(reason)) {
              outcome = "wait";
              why = "GitHub does not arm it (nothing required is outstanding): merged directly when its checks are green";
              poll = true;
            } else {
              failed++;
              outcome = "refused";
              tell = "refused";
              why = reason;
            }
          }
        }
        last.set(`${full}#${pr.number}`, {
          line: `- ${full}#${pr.number}: ${outcome} — ${why}`,
          told: tell ? { repo: full, number: pr.number, tell, why } : null,
        });
        const unjudged = pr.mergeable === "UNKNOWN" || pr.mergeStateStatus === "UNKNOWN";
        if (poll && (unjudged || (phase === "after" && !dryRun))) next.push(full);
      }
    }
    again = [...new Set(next)];
    if (!again.length || Date.now() + pause > deadline) break;
    console.log(`Looking again in ${pause / 1000} seconds: ${again.join(", ")}`);
    sleep(pause);
  }

  for (const { line, told: one } of last.values()) {
    say(line);
    if (one) told.push(one);
  }
  if (!last.size) say("- no open floor pull request");
  if (phase === "after" && !only) {
    for (const entry of vendored ?? []) {
      const one = vendoredTold(entry, owner);
      say(`- ${one.id}: not touched — ${one.why}`);
      told.push(one);
    }
  }

  let issue = "not written in this phase";
  if (phase === "after" && !only) {
    try {
      issue = writeIssue(told, { dryRun, fleet: process.env.GITHUB_REPOSITORY || `${owner}/fleet`, runUrl, vendoredKnown: vendored !== null });
    } catch (error) {
      failed++;
      issue = `could not be written: ${refusal(error, "the fleet repository", "write the issue")}`;
    }
    say(`\nNeeds a person: ${told.length}. Issue "${ISSUE_TITLE}": ${issue}.`);
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Floor pull requests, ${phase}\n\n${lines.join("\n")}\n`);
  // A pull request that is red is its product's news, and is told above. The
  // run itself is red only when this workflow could not do its own part.
  if (failed) {
    console.error(`${failed} step(s) of this workflow were refused or could not be read.`);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
