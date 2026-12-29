#!/usr/bin/env node
/**
 * Self-test for currency-settle.mjs.
 * Run: node scripts/ci/test-currency-settle.mjs
 *
 * No network and no token: what to do with a pull request is decided from
 * what was read, and that decision is what is proved here.
 *
 * The fixtures are the eight floor pull requests that were open on
 * 2026-12-28, as GitHub reported them that afternoon. Four were green and
 * mergeable and nothing took them (sites since 23 December); loki's had been
 * in conflict for two days, bitbaum's red for two, and nobody was told. Both
 * sides are pinned: each of those is now finished or named, and nothing is
 * merged that a rule or a person holds back.
 */
import {
  ACTS,
  BRANCH,
  HOLD_LABELS,
  armNotNeeded,
  checksVerdict,
  decide,
  fromGraphQL,
  issuePlan,
  mergeMethod,
  ownership,
  refusal,
  vendoredTold,
} from "./currency-settle.mjs";
import { BUMP_SUBJECT } from "./currency-branch-policy.mjs";

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name} ${detail}`);
    failures++;
  }
}

const LOGIN = "fleet-owner";
const bump = { commit: { message: BUMP_SUBJECT }, parents: [{}] };
const mainMerge = { commit: { message: "Merge branch 'main' into fleet/internal-currency" }, parents: [{}, {}] };
const run = (name, conclusion = "SUCCESS", status = "COMPLETED") => ({ __typename: "CheckRun", name, status, conclusion });
const status = (context, state) => ({ __typename: "StatusContext", context, state });

/** A floor pull request as the workflow leaves it; each case changes one thing. */
function pr(over = {}) {
  return {
    id: "PR_x", number: 12, title: BUMP_SUBJECT, isDraft: false,
    createdAt: "2026-12-28T14:34:48Z", author: { login: LOGIN },
    headRefName: BRANCH, headRefOid: "a".repeat(40), isCrossRepository: false,
    mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", autoMergeRequest: null,
    labels: [], commits: [bump], commitCount: 1,
    checks: [run("verify"), run("integration"), run("ship", "SKIPPED")],
    ...over,
  };
}
const repo = (over = {}) => ({
  nameWithOwner: "bitbaum/nerd", isPrivate: false, isArchived: false,
  autoMergeAllowed: true, squashMergeAllowed: true, mergeCommitAllowed: true,
  rebaseMergeAllowed: false, deleteBranchOnMerge: true, ...over,
});
const NOW = Date.parse("2026-12-28T15:00:00Z");
const after = (p, r = repo(), more = {}) => decide(p, r, { login: LOGIN, phase: "after", planned: [], waiting: [], now: NOW, ...more });

console.log("currency-settle self-test\n");

// ── checks ───────────────────────────────────────────────────────────────────
check("no check at all is its own answer, not green", checksVerdict([]).verdict === "none" && checksVerdict(undefined).verdict === "none");
check("success, neutral and skipped are green", checksVerdict([run("a"), run("b", "NEUTRAL"), run("c", "SKIPPED")]).verdict === "green");
check("a running check is pending", checksVerdict([run("a"), run("b", null, "IN_PROGRESS")]).verdict === "pending");
check("a queued check is pending", checksVerdict([run("b", null, "QUEUED")]).verdict === "pending");
check("a failed check is red and named", (() => {
  const v = checksVerdict([run("build-and-deploy", "SKIPPED"), run("preview-check", "FAILURE")]);
  return v.verdict === "red" && v.failing.length === 1 && v.failing[0] === "preview-check (failure)";
})());
check("a cancelled check is not green", checksVerdict([run("verify", "CANCELLED")]).verdict === "red");
check("a timed-out check is not green", checksVerdict([run("verify", "TIMED_OUT")]).verdict === "red");
check("a failure counts while another check still runs", checksVerdict([run("a", "FAILURE"), run("b", null, "IN_PROGRESS")]).verdict === "red");
check("an outside service's status counts: success", checksVerdict([run("a"), status("security/snyk", "SUCCESS")]).verdict === "green");
check("an outside service's status counts: pending", checksVerdict([run("a"), status("security/snyk", "PENDING")]).verdict === "pending");
check("a required status that has not reported is pending, never green", checksVerdict([run("a"), status("forge/verify", "EXPECTED")]).verdict === "pending");
check("an outside service's failure is red", checksVerdict([status("security/snyk", "FAILURE")]).verdict === "red");
check("an outside service's error is red", checksVerdict([status("security/snyk", "ERROR")]).verdict === "red");

// ── whose pull request it is ─────────────────────────────────────────────────
check("the workflow's own pull request is recognised", ownership(pr(), LOGIN) === "ours");
check("a merge of main into it is still the workflow's", ownership(pr({ commits: [bump, mainMerge], commitCount: 2 }), LOGIN) === "ours");
check("another branch is not ours", ownership(pr({ headRefName: "fix/something" }), LOGIN) === "not-ours");
check("another title is not ours", ownership(pr({ title: "chore(deps): bump next" }), LOGIN) === "not-ours");
check("a fork's pull request is not ours", ownership(pr({ isCrossRepository: true }), LOGIN) === "not-ours");
check("another account's pull request is not ours", ownership(pr({ author: { login: "somebody" } }), LOGIN) === "not-ours");
check("an unknown account is not ours", ownership(pr(), "") === "not-ours" && ownership(pr({ author: null }), LOGIN) === "not-ours");
check("a person's commit on it makes it theirs", ownership(pr({ commits: [bump, { commit: { message: "fix(widget): use the compact stylesheet" }, parents: [{}] }], commitCount: 2 }), LOGIN) === "repaired");
check("commits that were not all read cannot be vouched for", ownership(pr({ commitCount: 140 }), LOGIN) === "repaired");
check("a pull request with no commit read is not vouched for", ownership(pr({ commits: [], commitCount: 0 }), LOGIN) === "repaired");

// ── the four that were green and nobody took (2026-12-28) ───────────────────
// nerd#12: required checks verify and integration, all green, CLEAN, not armed.
check("nerd#12: green, clean, not armed → merged", after(pr()).action === "merge");
// sites#8: open since 23 December, verify green, auto-merge off in the repository.
check("sites#8: green and clean where auto-merge is off → merged", after(pr({ number: 8, checks: [run("verify")] }), repo({ nameWithOwner: "bitbaum/sites", autoMergeAllowed: false })).action === "merge");
// evig#756: no required check at all, ten checks green, one a commit status.
check("evig#756: green and clean with no required check → merged", after(pr({ number: 756, checks: [run("Classify main gate", "SKIPPED"), run("Run Tests"), status("security/snyk (g-but)", "SUCCESS")] }), repo({ nameWithOwner: "bitbaum/evig" })).action === "merge");
// tlonix#179: required check `complete`, green.
check("tlonix#179: green and clean → merged", after(pr({ number: 179, checks: [run("complete"), run("deploy", "SKIPPED")] }), repo({ nameWithOwner: "bitbaum/tlonix" })).action === "merge");
check("an earlier run's green one is merged before this run plans", decide(pr(), repo(), { login: LOGIN, phase: "before" }).action === "merge");

// ── what is never merged ─────────────────────────────────────────────────────
// bitbaum#327: armed, preview-check failed, BLOCKED. Red for two days, untold.
{
  const d = after(pr({ number: 327, mergeStateStatus: "BLOCKED", autoMergeRequest: { mergeMethod: "SQUASH" }, commits: [bump, mainMerge], commitCount: 2, checks: [run("build-and-deploy", "SKIPPED"), run("preview-check", "FAILURE")] }), repo({ nameWithOwner: "bitbaum/bitbaum" }));
  check("bitbaum#327: a failed check is never merged", d.action === "wait");
  check("bitbaum#327: and a person is told which check", d.tell === "red" && d.why.includes("preview-check"));
}
check("red is not merged even where GitHub calls it clean (the failed check is not required)", after(pr({ checks: [run("verify"), run("browser-smoke", "FAILURE")] })).action === "wait");
check("red is not merged before the plan either", decide(pr({ checks: [run("verify", "FAILURE")] }), repo(), { login: LOGIN, phase: "before" }).action === "wait");
check("a cancelled check is not merged", after(pr({ checks: [run("verify", "CANCELLED")] })).action === "wait");
check("green but BLOCKED is not merged: a required check never reported", (() => {
  const d = after(pr({ mergeStateStatus: "BLOCKED" }), repo({ autoMergeAllowed: false }));
  return d.action === "wait" && d.tell === "blocked";
})());
check("green and BLOCKED is armed where that is possible, and told", (() => {
  const d = after(pr({ mergeStateStatus: "BLOCKED" }));
  return d.action === "arm" && d.tell === "blocked";
})());
check("no check ever ran → not merged, however clean", after(pr({ checks: [] })).action === "wait");
check("no check for hours → a person is told", after(pr({ checks: [], createdAt: "2026-12-23T19:40:24Z" })).tell === "no-checks");
check("no check a minute after opening is only early", (() => {
  const d = after(pr({ checks: [], createdAt: "2026-12-28T14:59:00Z" }));
  return d.action === "wait" && !d.tell && d.poll === true;
})());
check("checks still running → not merged", after(pr({ mergeStateStatus: "UNSTABLE", checks: [run("verify", null, "IN_PROGRESS")] })).action === "wait");
check("an unstable one is not merged", after(pr({ mergeStateStatus: "UNSTABLE" })).action === "wait");
check("one GitHub has not judged yet is looked at again, not merged", (() => {
  const d = after(pr({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }));
  return d.action === "wait" && d.poll === true;
})());
{
  const draft = after(pr({ isDraft: true }));
  check("a draft is left alone and named", draft.action === "leave" && draft.tell === "person");
  for (const label of HOLD_LABELS) check(`the label "${label}" holds it`, after(pr({ labels: [label] })).action === "leave");
  check("another label does not hold it", after(pr({ labels: ["dependencies"] })).action === "merge");
  const repaired = after(pr({ commits: [bump, { commit: { message: "fix: adapt to the new composer" }, parents: [{}] }], commitCount: 2 }));
  check("a person's repair is theirs to merge, and named", repaired.action === "leave" && repaired.tell === "person");
  check("a pull request the workflow did not open is left alone, silently", (() => {
    const d = after(pr({ title: "feat: something a person wrote" }));
    return d.action === "leave" && !d.tell;
  })());
  check("a green one from another account is not merged", after(pr({ author: { login: "somebody" } })).action === "leave");
}

// ── arming, where GitHub can finish it without another run ───────────────────
const pending = { mergeStateStatus: "BLOCKED", checks: [run("verify", null, "IN_PROGRESS")] };
check("required check running → armed", after(pr(pending)).action === "arm");
check("just pushed, required check not started → armed", decide(pr({ mergeStateStatus: "BLOCKED", checks: [] }), repo(), { login: LOGIN, phase: "opened", now: NOW }).action === "arm");
check("already armed → nothing to do", after(pr({ ...pending, autoMergeRequest: { mergeMethod: "SQUASH" } })).action === "wait");
check("auto-merge off in the repository → not armed, looked at again", (() => {
  const d = after(pr(pending), repo({ autoMergeAllowed: false }));
  return d.action === "wait" && d.poll === true;
})());
check("no required check (GitHub calls it unstable while checks run) → not armed, looked at again", (() => {
  const d = after(pr({ mergeStateStatus: "UNSTABLE", checks: [run("Run Tests", null, "IN_PROGRESS")] }));
  return d.action === "wait" && d.poll === true;
})());
check("behind main where that is required → brought level first", after(pr({ ...pending, mergeStateStatus: "BEHIND" })).action === "update");
check("green but behind → brought level, not merged", after(pr({ mergeStateStatus: "BEHIND" })).action === "update");
check("GitHub's refusal to arm a clean one is not a fault", armNotNeeded("Pull request Pull request is in clean status"));
check("nor in a repository without a required check", armNotNeeded("Pull request Protected branch rules not configured for this branch"));
check("nor where auto-merge is off", armNotNeeded("Pull request Auto merge is not allowed for this repository"));
check("nor when something else armed it a second earlier", armNotNeeded("Pull request Auto merge is already enabled"));
check("a missing right IS a fault", !armNotNeeded("Resource not accessible by personal access token"));

// ── conflicts ────────────────────────────────────────────────────────────────
// loki#1991 and fleet#632: CONFLICTING/DIRTY, every check of the old head green.
const conflicting = pr({ number: 1991, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
const loki = repo({ nameWithOwner: "bitbaum/loki" });
check("loki#1991: a conflicting one is never merged, green or not", after(conflicting, loki).action !== "merge");
check("before the plan it waits: the update job replaces the branch", decide(conflicting, loki, { login: LOGIN, phase: "before" }).action === "wait");
check("still conflicting right after it was replaced → told", (() => {
  const d = after(conflicting, loki, { planned: ["loki"] });
  return d.action === "wait" && d.tell === "conflict";
})());
check("over the cap → waits for the next run, kept", (() => {
  const d = after(conflicting, loki, { planned: ["kivvi"], waiting: ["loki"] });
  return d.action === "wait" && !d.tell;
})());
check("nothing planned any more → closed: main has the versions", after(conflicting, loki, { planned: ["kivvi"] }).action === "close");
check("the plan is not known (it failed) → nothing is closed, and it is told", (() => {
  const d = after(conflicting, loki, { planned: null });
  return d.action === "wait" && d.tell === "conflict";
})());
check("a person's conflicting repair is not closed", after(pr({ mergeable: "CONFLICTING", commits: [bump, { commit: { message: "fix: x" }, parents: [{}] }], commitCount: 2 }), loki, { planned: [] }).action === "leave");
check("a mergeable one nothing is planned for is still merged, not closed", after(pr(), repo(), { planned: [] }).action === "merge");

// ── each phase acts on its own part only ─────────────────────────────────────
check("before the plan only merges happen", ACTS.before.length === 1 && ACTS.before[0] === "merge");
check("right after a push only arming happens", ACTS.opened.length === 1 && ACTS.opened[0] === "arm");
check("before the plan nothing is armed", decide(pr(pending), repo(), { login: LOGIN, phase: "before" }).action === "wait");
check("no phase can act on a leave or a wait", Object.values(ACTS).every((acts) => !acts.includes("leave") && !acts.includes("wait")));

// ── how it merges ────────────────────────────────────────────────────────────
check("squash where the repository allows it", mergeMethod(repo()) === "squash");
check("else a merge commit", mergeMethod(repo({ squashMergeAllowed: false })) === "merge");
check("else a rebase", mergeMethod(repo({ squashMergeAllowed: false, mergeCommitAllowed: false, rebaseMergeAllowed: true })) === "rebase");
check("and nothing where the repository allows nothing", mergeMethod(repo({ squashMergeAllowed: false, mergeCommitAllowed: false })) === null);

// ── reading GitHub's answer ──────────────────────────────────────────────────
{
  const answer = { data: { repository: {
    nameWithOwner: "bitbaum/nerd", isPrivate: false, isArchived: false, autoMergeAllowed: true,
    squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, deleteBranchOnMerge: false,
    pullRequests: { nodes: [{
      id: "PR_1", number: 12, title: BUMP_SUBJECT, isDraft: false, createdAt: "2026-12-28T14:34:48Z",
      author: { login: LOGIN }, headRefName: BRANCH, headRefOid: "b".repeat(40), isCrossRepository: false,
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", autoMergeRequest: null,
      labels: { nodes: [{ name: "dependencies" }] },
      commits: { totalCount: 2, nodes: [
        { commit: { messageHeadline: BUMP_SUBJECT, parents: { totalCount: 1 } } },
        { commit: { messageHeadline: "Merge branch 'main' into fleet/internal-currency", parents: { totalCount: 2 } } },
      ] },
      last: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [run("verify"), run("integration")] } } } }] },
    }] },
  } } };
  const { repo: r, prs } = fromGraphQL(answer);
  check("GitHub's answer is read into what the decision takes", prs.length === 1 && prs[0].labels[0] === "dependencies" && prs[0].checks.length === 2);
  check("and decided from there: merged", decide(prs[0], r, { login: LOGIN, phase: "after", planned: [], now: NOW }).action === "merge");
  check("a commit with no check rollup reads as no checks", fromGraphQL({ data: { repository: { ...answer.data.repository, pullRequests: { nodes: [{ ...answer.data.repository.pullRequests.nodes[0], last: { nodes: [{ commit: { statusCheckRollup: null } }] } }] } } } }).prs[0].checks.length === 0);
  check("a repository that is not there reads as nothing", fromGraphQL({ data: { repository: null } }) === null);
}

// ── telling ──────────────────────────────────────────────────────────────────
{
  const red = { repo: "bitbaum/bitbaum", number: 327, tell: "red", why: "red: preview-check (failure)" };
  const held = { repo: "bitbaum/kivvi", number: 9, tell: "person", why: "is a draft: somebody holds it" };
  const first = issuePlan([red], null, "https://example.invalid/run/1");
  check("something stuck and no issue → one is opened", first.op === "open");
  check("it names the pull request and the check", first.body.includes("bitbaum/bitbaum#327") && first.body.includes("preview-check"));
  check("it links the pull request", first.body.includes("https://github.com/bitbaum/bitbaum/pull/327"));
  check("it records what was told, as owner-alert.mjs reads it", /<!-- red: bitbaum\/bitbaum#327:red -->/.test(first.body));
  check("the same list tomorrow is not written again", issuePlan([red], { body: first.body }).op === "none");
  check("a changed list rewrites the issue", issuePlan([red, held], { body: first.body }).op === "update");
  check("the order found does not make it news", issuePlan([held, red], { body: issuePlan([red, held], null).body }).op === "none");
  check("nothing stuck any more → the issue is closed", issuePlan([], { body: first.body }).op === "close");
  check("nothing stuck and no issue → nothing", issuePlan([], null).op === "none");
  check("each kind has its own heading", issuePlan([red, held], null).body.includes("A check failed") && issuePlan([red, held], null).body.includes("Held by a person"));
}
// A package carried as a file, behind npm: no pull request, the same issue.
{
  const file = vendoredTold({ repo: "aoz-begleitung", path: "package.json", name: "@bitbaum/sitekit", from: "file:vendor/bitbaum-sitekit-0.16.0.tgz", version: "0.16.0", latest: "0.16.1" });
  check("a carried file is named by repository, package and version", file.id === "bitbaum/aoz-begleitung:@bitbaum/sitekit@0.16.0" && file.tell === "vendored");
  check("it says both versions and that nothing was touched", file.why.includes("0.16.0") && file.why.includes("0.16.1") && /does not replace files/.test(file.why));
  const plan = issuePlan([file], null);
  check("it opens the issue under its own heading", plan.op === "open" && plan.body.includes("Carried as a file, and behind npm"));
  check("it links the manifest, not a pull request that does not exist", plan.body.includes("https://github.com/bitbaum/aoz-begleitung/blob/HEAD/package.json") && !plan.body.includes("/pull/"));
  check("its record has no comma inside one entry", /<!-- red: bitbaum\/aoz-begleitung:@bitbaum\/sitekit@0\.16\.0:vendored -->/.test(plan.body));
  check("the same file tomorrow is not news", issuePlan([file], { body: plan.body }).op === "none");
  check("a newer file that is behind again is news", issuePlan([vendoredTold({ repo: "aoz-begleitung", path: "package.json", name: "@bitbaum/sitekit", version: "0.16.1", latest: "0.17.0" })], { body: plan.body }).op === "update");
  const red = { repo: "bitbaum/bitbaum", number: 327, tell: "red", why: "red: preview-check (failure)" };
  const both = issuePlan([file, red], null).body;
  check("a red pull request and a carried file stand in one issue", both.includes("bitbaum/bitbaum#327") && both.includes("@bitbaum/sitekit@0.16.0"));
  // The plan failed: the finish job has no list of files. Not known is not gone.
  const unknown = issuePlan([], { body: plan.body }, "", { vendoredKnown: false });
  check("no plan this time: the carried file stays in the issue, which is not closed", unknown.op === "none");
  const withRed = issuePlan([red], { body: plan.body }, "", { vendoredKnown: false });
  check("no plan, and a new red one: the issue gains it and keeps the file's line as it stood", withRed.op === "update" && withRed.body.includes("bitbaum/bitbaum#327") && withRed.body.includes("@bitbaum/sitekit 0.16.0 is a file in the repository") && /<!-- red: [^>]*@0\.16\.0:vendored/.test(withRed.body));
  check("with a plan that lists no file, the file is gone and the issue closes", issuePlan([], { body: plan.body }).op === "close");
  check("no plan and nothing carried before: nothing is invented", issuePlan([], null, "", { vendoredKnown: false }).op === "none");
  check("a repository given with its owner is not given it twice", vendoredTold({ repo: "bitbaum/klangy", path: "package.json", name: "@bitbaum/soundkit", version: "0.31.0", latest: "0.33.0" }).repo === "bitbaum/klangy");
}

check("a refusal for want of a right names the right", /FLEET_PAT needs Contents: write/.test(refusal({ stderr: "gh: Resource not accessible by personal access token (HTTP 403)" }, "bitbaum/nerd", "merge")));
check("arming names both rights", /Pull requests: write and Contents: write/.test(refusal({ stderr: "HTTP 403" }, "bitbaum/nerd", "arm")));
check("another refusal is passed on as GitHub said it", /GitHub refused to merge in bitbaum\/nerd: .*Head branch was modified/.test(refusal({ stderr: "gh: Head branch was modified. Review and try the merge again. (HTTP 409)" }, "bitbaum/nerd", "merge")));
check("a token in an error never reaches the log", !refusal({ stderr: "bad credentials ghp_abcDEF123456 (HTTP 401)" }, "bitbaum/nerd", "merge").includes("ghp_abcDEF123456"));

console.log();
if (failures) {
  console.error(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("all checks passed");
