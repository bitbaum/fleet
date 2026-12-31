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
 *           has a newer version of (that one is never touched), and the AI
 *           plans and prices nobody read again for 45 days.
 *           The owner's phone hears of it (owner-alert.mjs), and of little:
 *           only what is still stuck at the end of two runs in a row, once
 *           for each, never that something went away. Substrata's update was
 *           red from 29 to 31 December 2026; it is the trial product for
 *           seven packages, so no product got a new version of those, the
 *           issue said so, and nobody read it.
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
 *        [--vendored=<vendored.json>] [--prices=<what ai-offers-age.mjs wrote>]
 *        [--wait-minutes=20] [--dry-run]
 *
 * The issue is written with ISSUE_TOKEN (the run's own token). The phone needs
 * TG_TOKEN and TG_CHAT; without them the issue is still written, and the run
 * summary says that nobody was told. A dry run writes nothing and tells nobody.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { representativesOf } from "./canary-currency-plan.mjs";
import { BUMP_SUBJECT, mayReplaceCurrencyBranch } from "./currency-branch-policy.mjs";
import { withGitHubReadRetry } from "./github-api-read.mjs";
import { alertOwner, findAlert, recordedSet, recordedState } from "./owner-alert.mjs";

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

const VENDORED_HEADING = "Carried as a file, and behind npm";
/** Every kind of thing that needs a person, under the heading the issue gives it. */
const HEADINGS = {
  red: "A check failed",
  blocked: "Green, and GitHub will not merge it",
  conflict: "In conflict with main",
  "no-checks": "No check ever ran",
  person: "Held by a person",
  refused: "This workflow was refused",
  vendored: VENDORED_HEADING,
  prices: "AI plans and prices nobody read again",
};
const idOf = (t) => t.id ?? `${t.repo}#${t.number}`;

/** What the last run left stuck, id → kind, read back from the open issue. */
export function lastStuck(body) {
  const kept = recordedState(body)?.stuck;
  if (kept) return new Map(Object.entries(kept));
  // Until 2026-12-31 the issue kept no state: its record line held every entry
  // as id:kind. Read once, by the first run after, so that what was stuck
  // before the hand-over to owner-alert.mjs is not taken for new.
  const entry = new RegExp(`^(.+):(${Object.keys(HEADINGS).join("|")})$`);
  return new Map((recordedSet(body) ?? []).flatMap((one) => (entry.test(one) ? [entry.exec(one).slice(1)] : [])));
}

/** The shared packages every other product waits for this one to take first. */
export function trialPackages(repo, policy) {
  return Object.keys(policy?.packages ?? {}).filter((name) => representativesOf(name, policy).includes(repo));
}

const WHY = {
  red: "a check fails",
  blocked: "GitHub will not merge it",
  conflict: "it conflicts with other changes",
  "no-checks": "no check ran on it",
  person: "somebody holds it back",
  refused: "the updater was refused",
};

/**
 * One stuck thing as the owner reads it on a phone: which product, since
 * when, why in a few words, and what waits on it. No label and no number: the
 * button under the message opens the issue, and those are there.
 */
export function phoneLine(t, policy, now = Date.now()) {
  if (t.tell === "prices") {
    return Number.isFinite(t.days)
      ? `The list of AI model prices was last read ${t.days} days ago. Every product shows it.`
      : "The list of AI model prices could not be checked. Every product shows it.";
  }
  const short = shortName(t.repo);
  const product = short[0].toUpperCase() + short.slice(1);
  if (t.tell === "vendored") {
    const others = representativesOf(t.name, policy).includes(t.repo) ? "Every other product waits for it too." : `Only ${product} falls behind.`;
    return `${product} keeps its own copy of ${shortName(t.name ?? "a shared package")} and does not get the newer version. ${others}`;
  }
  const days = Math.round((now - Date.parse(t.since ?? "")) / 86_400_000);
  const span = !Number.isFinite(days) ? "" : days < 1 ? " since today" : days === 1 ? " for 1 day" : ` for ${days} days`;
  const waiting = trialPackages(t.repo, policy).length;
  const held = !waiting
    ? `Only ${product} falls behind.`
    : `${waiting} shared package${waiting === 1 ? " waits" : "s wait"} on it for every product.`;
  return `${product} cannot take package updates${span}: ${WHY[t.tell] ?? "it is stuck"}. ${held}`;
}

/** At most this many lines reach the phone; the rest is a count. */
export const PHONE_LINES = 5;

/** One message for all of them: what holds up the most first, then the oldest. */
export function phoneMessage(items, policy, now = Date.now()) {
  const weight = (t) => (t.tell === "prices" || t.tell === "vendored" ? 0 : trialPackages(t.repo, policy).length);
  const age = (t) => Date.parse(t.since ?? "") || now;
  const lines = [...items]
    .sort((a, b) => weight(b) - weight(a) || age(a) - age(b) || idOf(a).localeCompare(idOf(b)))
    .map((t) => phoneLine(t, policy, now));
  return lines.length > PHONE_LINES
    ? [...lines.slice(0, PHONE_LINES), `and ${lines.length - PHONE_LINES} more`].join("\n")
    : lines.join("\n");
}

/**
 * What owner-alert.mjs is handed at the end of a run: the issue's text, and
 * what of it is worth a message on the owner's phone.
 *
 * The issue lists everything, at once. The phone hears only of what was
 * already stuck at the end of the run before (`worth`): on 2026-12-31 the
 * list held "refused, merge already in progress", gone an hour later. The
 * last run's list comes back out of the issue (`state`).
 *
 * NOT KNOWN IS NOT GONE. Every run pushes a stuck product's update again, so
 * its checks start again, and at the end of a short run they may not have
 * failed yet. `undecided` names what this run could not judge: a pull request
 * still open with its checks running ({ repo, number, since, why }), or a
 * repository that could not be read ({ repo, why }). What the last run left
 * stuck there stands as it stood: it is not news, it is not forgotten either,
 * and the owner does not hear of it a second time when it is red again. The
 * same holds for the files carried when there was no plan to know them from.
 */
export function issuePlan(told, openBody, { runUrl = "", vendoredKnown = true, undecided = [], policy = {}, now = Date.now() } = {}) {
  const last = lastStuck(openBody);
  const heard = recordedSet(openBody) ?? [];
  const judged = new Set(told.map(idOf));
  const standing = [...last].flatMap(([id, kind]) => {
    const [repo, number] = id.split("#");
    const one = number && !judged.has(id) && undecided.find((u) => u.repo === repo && (u.number === undefined || String(u.number) === number));
    return one ? [{ repo, number: Number(number), tell: kind, since: one.since, why: one.why }] : [];
  });
  // Without a plan (it failed) the files carried are not known this time:
  // what the issue says about them stands, word for word.
  const kept = vendoredKnown ? [] : [...last].filter(([, kind]) => kind === "vendored").map(([id]) => id);
  const keptLines = kept.length ? (openBody.split(`**${VENDORED_HEADING}**\n\n`)[1] ?? "").split("\n\n")[0].split("\n").filter(Boolean) : [];
  const listed = [...told, ...standing];
  const byId = new Map(listed.map((t) => [idOf(t), t]));
  const ids = [...byId.keys(), ...kept].sort();
  const stuck = Object.fromEntries(ids.map((id) => [id, byId.get(id)?.tell ?? "vendored"]));
  // News is what this run itself found stuck, again. What only stands is not;
  // what the owner heard of stays heard.
  const worth = ids.filter((id) => last.has(id) && (judged.has(id) || heard.includes(id)));
  const lines = [
    "Package updates this workflow cannot finish, or may not make. Each stays behind on the shared packages until somebody acts.",
    "",
  ];
  for (const [kind, title] of Object.entries(HEADINGS)) {
    const rows = listed.filter((t) => t.tell === kind).sort((a, b) => a.repo.localeCompare(b.repo));
    const stand = kind === "vendored" ? keptLines : [];
    if (!rows.length && !stand.length) continue;
    lines.push(`**${title}**`, "");
    for (const t of rows) lines.push(`- [${t.label ?? idOf(t)}](${t.url ?? `https://github.com/${t.repo}/pull/${t.number}`}): ${t.why}`);
    lines.push(...stand, "");
  }
  if (runUrl) lines.push(`Written by ${runUrl}. It closes itself when the list is empty.`, "");
  return {
    ids,
    worth,
    text: lines.join("\n").trimEnd(),
    state: { stuck },
    message: (fresh) => phoneMessage(fresh.map((id) => byId.get(id)).filter(Boolean), policy, now),
  };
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
    name: entry.name,
    id: `${repo}:${entry.name}@${entry.version}`,
    url: `https://github.com/${repo}/blob/HEAD/${entry.path}`,
    why: `${entry.name} ${entry.version} is a file in the repository (${entry.path}); npm has ${entry.latest}. This workflow does not replace files: somebody puts in the newer one, or the published range.`,
  };
}

/**
 * The AI plans and prices every product shows (ai-kit), as a line for the
 * same issue, from what ai-offers-age.mjs wrote: { due, days, limit }. Null
 * when all were read in time. Nothing written means the job that looks did
 * not get to an answer, and that is named too: an old price that nobody can
 * see is the worse of the two.
 */
export function pricesTold(read) {
  if (read && !read.due) return null;
  return {
    repo: "bitbaum/ai-kit",
    tell: "prices",
    id: "prices",
    label: "bitbaum/ai-kit",
    url: "https://github.com/bitbaum/ai-kit",
    days: read?.days ?? null,
    why: read
      ? `${read.due} page${read.due === 1 ? "" : "s"} of plans and prices ${read.due === 1 ? "was" : "were"} last read more than ${read.limit} days ago, the oldest ${read.days ?? "an unknown number of"} days ago. Somebody reads them again and corrects ai-kit (src/market.ts, src/prices.ts); the "prices" job of the run names the pages.`
      : 'this run could not look at the plans and prices ai-kit shows: its "prices" job did not finish.',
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

/**
 * The issue, and the owner's phone: owner-alert.mjs does both, and holds the
 * rules (one issue, one button, quiet at night, recorded as told only once
 * the message went). A dry run reads nothing, writes nothing, tells nobody.
 *
 * Returns what alertOwner returns: { issue, url, message, told, why }.
 */
export async function tellOwner(told, { repo, author, runUrl = "", vendoredKnown = true, undecided = [], policy = {}, dryRun = false, env = process.env, fetch = globalThis.fetch, now = new Date() }) {
  if (dryRun) return { issue: "not written in a dry run", message: false, told: true };
  const open = await findAlert({ repo, title: ISSUE_TITLE, author, env, fetch });
  const plan = issuePlan(told, open?.body ?? undefined, { runUrl, vendoredKnown, undecided, policy, now: now.getTime() });
  return alertOwner({
    repo, title: ISSUE_TITLE, author, ...plan,
    // Once for each: one fewer thing stuck is not a message.
    news: "added",
    cleared: "Nothing is stuck any more.",
    env, fetch, now,
  });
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
  const pricesFile = arg("prices", null);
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
        last.set(full, {
          line: `- ${full}: could not be read (${refusal(error, full, "read")})`,
          undecided: { repo: full, why: "this run could not read the repository: it stands here as the last run left it" },
        });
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
          told: tell ? { repo: full, number: pr.number, tell, why, since: pr.createdAt } : null,
          // Still open, and nothing to say of it yet: its checks are running.
          undecided: tell || /^(merged|closed)/.test(outcome) ? null
            : { repo: full, number: pr.number, since: pr.createdAt, why: "its checks had not finished when this run ended: it stands here as the last run left it" },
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

  const undecided = [];
  for (const { line, told: one, undecided: open } of last.values()) {
    say(line);
    if (one) told.push(one);
    if (open) undecided.push(open);
  }
  if (!last.size) say("- no open floor pull request");
  if (phase === "after" && !only) {
    for (const entry of vendored ?? []) {
      const one = vendoredTold(entry, owner);
      say(`- ${one.id}: not touched — ${one.why}`);
      told.push(one);
    }
    // Asked for, and nothing written: the job that looks did not get to an answer.
    const prices = pricesFile ? pricesTold(list(pricesFile)) : null;
    if (prices) {
      say(`- AI plans and prices: ${prices.why}`);
      told.push(prices);
    }
  }

  let issue = "not written in this phase";
  if (phase === "after" && !only) {
    try {
      const did = await tellOwner(told, {
        repo: process.env.GITHUB_REPOSITORY || `${owner}/fleet`,
        // The issue is this run's own token's; by hand it is whoever runs this.
        author: process.env.ISSUE_TOKEN ? "github-actions[bot]" : login,
        env: { ...process.env, GH_TOKEN: process.env.ISSUE_TOKEN || process.env.GH_TOKEN || "" },
        runUrl, vendoredKnown: vendored !== null, undecided, dryRun,
        policy: JSON.parse(readFileSync(new URL("../../registers/package-rollouts.json", import.meta.url), "utf8")),
      });
      issue = did.issue;
      // A message that was due and did not go is this workflow's own failure:
      // the run is red, and the next one sends it again.
      if (did.message) issue += did.told ? ", and the owner was told what is new" : `, and ${did.why}`;
      if (!did.told) failed++;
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
