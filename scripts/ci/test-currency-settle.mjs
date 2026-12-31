#!/usr/bin/env node
/**
 * Self-test for currency-settle.mjs.
 * Run: node scripts/ci/test-currency-settle.mjs
 *
 * No network and no token: what to do with a pull request is decided from
 * what was read, and that decision is what is proved here. Telling the owner
 * is proved against a stand-in for GitHub's issues and for Telegram: no test
 * sends a message.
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
  ISSUE_TITLE,
  issuePlan,
  lastStuck,
  mergeMethod,
  ownership,
  phoneLine,
  phoneMessage,
  pricesTold,
  refusal,
  tellOwner,
  trialPackages,
  vendoredTold,
} from "./currency-settle.mjs";
import { BUMP_SUBJECT } from "./currency-branch-policy.mjs";
import { alertBody, recordedSet } from "./owner-alert.mjs";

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

// ── telling: the issue ───────────────────────────────────────────────────────
// The register as it stood on 2026-12-31, as far as it matters here: Substrata
// tries seven packages first, Kivvi two, Evig none.
const POLICY = { packages: {
  "@bitbaum/chartkit": { canary: "bitbaum/substrata" }, "@bitbaum/geo-kit": { canary: "bitbaum/substrata" },
  "@bitbaum/listkit": { canary: "bitbaum/substrata" }, "@bitbaum/searchkit": { canary: "bitbaum/substrata" },
  "@bitbaum/whenkit": { canary: "bitbaum/substrata" }, threadkit: { canary: "bitbaum/substrata" },
  "@bitbaum/threadkit": { canary: "bitbaum/substrata" },
  "@bitbaum/ai-kit": { canary: "bitbaum/kivvi" },
  "@bitbaum/chatkit": { canary: "bitbaum/kivvi", additionalCanaries: [{ canary: "bitbaum/causius" }] },
  "@bitbaum/speechkit": { canary: "bitbaum/heidi" },
} };
const at = (iso) => Date.parse(iso);
/** The issue as a run leaves it: what issuePlan decided, written the way owner-alert.mjs writes it. */
const written = (plan, heard = plan.worth) => alertBody(plan.text, heard, true, plan.state);
{
  const red = { repo: "bitbaum/bitbaum", number: 327, tell: "red", why: "red: preview-check (failure)" };
  const held = { repo: "bitbaum/kivvi", number: 9, tell: "person", why: "is a draft: somebody holds it" };
  const first = issuePlan([red], undefined, { runUrl: "https://example.invalid/run/1" });
  check("it names the pull request and the check", first.text.includes("bitbaum/bitbaum#327") && first.text.includes("preview-check"));
  check("it links the pull request", first.text.includes("https://github.com/bitbaum/bitbaum/pull/327"));
  check("it links the run, and ends there: the record under it is owner-alert.mjs's", first.text.endsWith("Written by https://example.invalid/run/1. It closes itself when the list is empty."));
  check("each stuck thing is one id", first.ids.join() === "bitbaum/bitbaum#327");
  check("each kind has its own heading", issuePlan([red, held]).text.includes("A check failed") && issuePlan([red, held]).text.includes("Held by a person"));
  check("nothing stuck → no id, and owner-alert.mjs closes the issue", issuePlan([], written(first)).ids.length === 0);
  check("what is stuck is kept for the next run", JSON.stringify(first.state) === '{"stuck":{"bitbaum/bitbaum#327":"red"}}' && lastStuck(written(first)).get("bitbaum/bitbaum#327") === "red");
  // The two-runs rule.
  check("stuck for the first time is not worth a message", first.worth.length === 0);
  const second = issuePlan([red, held], written(first));
  check("still stuck at the end of the next run is; what is new that run is not yet", second.worth.join() === "bitbaum/bitbaum#327" && second.ids.length === 2);
  check("red yesterday and in conflict today is the same thing stuck", issuePlan([{ ...red, tell: "conflict" }], written(first)).worth.length === 1);
  check("gone for a run and back is new again", issuePlan([red], written(issuePlan([held], written(first)))).worth.length === 0);
}
// A package carried as a file, behind npm: no pull request, the same issue.
{
  const file = vendoredTold({ repo: "aoz-begleitung", path: "package.json", name: "@bitbaum/sitekit", from: "file:vendor/bitbaum-sitekit-0.16.0.tgz", version: "0.16.0", latest: "0.16.1" });
  check("a carried file is named by repository, package and version", file.id === "bitbaum/aoz-begleitung:@bitbaum/sitekit@0.16.0" && file.tell === "vendored");
  check("it says both versions and that nothing was touched", file.why.includes("0.16.0") && file.why.includes("0.16.1") && /does not replace files/.test(file.why));
  const plan = issuePlan([file]);
  check("it stands under its own heading", plan.ids.length === 1 && plan.text.includes("Carried as a file, and behind npm"));
  check("it links the manifest, not a pull request that does not exist", plan.text.includes("https://github.com/bitbaum/aoz-begleitung/blob/HEAD/package.json") && !plan.text.includes("/pull/"));
  check("its id has no comma and no > in it", !/[,>]/.test(plan.ids[0]));
  check("a newer file that is behind again is a new thing", issuePlan([vendoredTold({ repo: "aoz-begleitung", path: "package.json", name: "@bitbaum/sitekit", version: "0.16.1", latest: "0.17.0" })], written(plan)).worth.length === 0);
  const red = { repo: "bitbaum/bitbaum", number: 327, tell: "red", why: "red: preview-check (failure)" };
  const both = issuePlan([file, red]).text;
  check("a red pull request and a carried file stand in one issue", both.includes("bitbaum/bitbaum#327") && both.includes("@bitbaum/sitekit@0.16.0"));
  // The plan failed: the finish job has no list of files. Not known is not gone.
  const unknown = issuePlan([], written(plan), { vendoredKnown: false });
  check("no plan this time: the carried file stays in the issue, which is not closed", unknown.ids.join() === file.id && unknown.text.includes("@bitbaum/sitekit 0.16.0 is a file in the repository") && unknown.state.stuck[file.id] === "vendored");
  check("and it is no news: a file nobody looked at is not told", unknown.worth.length === 0);
  check("one the owner already heard of stays heard", issuePlan([], written(plan, [file.id]), { vendoredKnown: false }).worth.join() === file.id);
  const withRed = issuePlan([red], written(plan), { vendoredKnown: false });
  check("no plan, and a new red one: the issue gains it and keeps the file's line as it stood", withRed.ids.length === 2 && withRed.text.includes("bitbaum/bitbaum#327") && withRed.text.includes("@bitbaum/sitekit 0.16.0 is a file in the repository"));
  check("with a plan that lists no file, the file is gone and the issue closes", issuePlan([], written(plan)).ids.length === 0);
  check("no plan and nothing carried before: nothing is invented", issuePlan([], undefined, { vendoredKnown: false }).ids.length === 0);
  check("a repository given with its owner is not given it twice", vendoredTold({ repo: "bitbaum/klangy", path: "package.json", name: "@bitbaum/soundkit", version: "0.31.0", latest: "0.33.0" }).repo === "bitbaum/klangy");
}
// The AI plans and prices every product shows: one more line, one more id.
{
  check("all read in time → nothing", pricesTold({ due: 0, days: 12, limit: 45 }) === null);
  const due = pricesTold({ due: 3, days: 47, limit: 45 });
  check("pages that are due are one id, with how many and how old", due.id === "prices" && due.tell === "prices" && due.why.includes("3 pages") && due.why.includes("47 days ago") && due.why.includes("more than 45 days"));
  check("they stand in the issue under their own heading", issuePlan([due]).text.includes("AI plans and prices nobody read again"));
  const blind = pricesTold(null);
  check("a look that gave no answer is named, not taken for fresh", blind.id === "prices" && /could not look/.test(blind.why));
  check("the phone reads how old the list is", phoneLine(due, POLICY) === "The list of AI model prices was last read 47 days ago. Every product shows it.");
  check("or that it could not be checked", phoneLine(blind, POLICY) === "The list of AI model prices could not be checked. Every product shows it.");
  check("the same two-runs rule holds for it", issuePlan([due]).worth.length === 0 && issuePlan([due], written(issuePlan([due]))).worth.join() === "prices");
}

// ── telling: what the phone shows ────────────────────────────────────────────
{
  const substrata = { repo: "bitbaum/substrata", number: 450, tell: "red", why: "red: verify (failure)", since: "2026-12-29T08:55:42Z" };
  const evig = { repo: "bitbaum/evig", number: 760, tell: "conflict", why: "conflicts with main", since: "2026-12-28T09:00:00Z" };
  check("how many packages wait on a trial product is counted from the register", trialPackages("bitbaum/substrata", POLICY).length === 7 && trialPackages("bitbaum/causius", POLICY).length === 1 && trialPackages("bitbaum/evig", POLICY).length === 0);
  check("a trial product: who, how long, why, and what waits on it",
    phoneLine(substrata, POLICY, at("2026-12-31T09:35:00Z")) === "Substrata cannot take package updates for 2 days: a check fails. 7 shared packages wait on it for every product.",
    phoneLine(substrata, POLICY, at("2026-12-31T09:35:00Z")));
  check("another product holds up nobody else, and the line says so",
    phoneLine(evig, POLICY, at("2026-12-31T09:35:00Z")) === "Evig cannot take package updates for 3 days: it conflicts with other changes. Only Evig falls behind.");
  check("one day is one day, and the same day is today", / for 1 day: /.test(phoneLine(substrata, POLICY, at("2026-12-30T09:35:00Z"))) && / since today: /.test(phoneLine(substrata, POLICY, at("2026-12-29T09:35:00Z"))));
  check("one package waiting is one package", phoneLine({ ...substrata, repo: "bitbaum/causius" }, POLICY, at("2026-12-31T09:35:00Z")).endsWith("1 shared package waits on it for every product."));
  for (const kind of ["red", "blocked", "conflict", "no-checks", "person", "refused"])
    check(`"${kind}" has its few plain words`, !/undefined|it is stuck/.test(phoneLine({ ...substrata, tell: kind }, POLICY)));
  check("no pull request number, no label and no link reach the phone", !/#|\d{3}|https?:|bitbaum\//.test(phoneLine(substrata, POLICY, at("2026-12-31T09:35:00Z"))));
  const file = vendoredTold({ repo: "heidi", path: "package.json", name: "@bitbaum/adminkit", version: "0.11.0", latest: "0.12.0" });
  check("a carried file in plain words", phoneLine(file, POLICY) === "Heidi keeps its own copy of adminkit and does not get the newer version. Only Heidi falls behind.");
  check("carried by the product that tries it first: everybody waits", phoneLine(vendoredTold({ repo: "heidi", path: "package.json", name: "@bitbaum/speechkit", version: "0.1.0", latest: "0.2.0" }), POLICY).endsWith("Every other product waits for it too."));
  const two = phoneMessage([evig, substrata], POLICY, at("2026-12-31T09:35:00Z")).split("\n");
  check("several: one line each, what holds up the most first", two.length === 2 && two[0].startsWith("Substrata") && two[1].startsWith("Evig"));
  const many = phoneMessage(["a", "b", "c", "d", "e", "f", "g"].map((name, i) => ({ ...evig, repo: `bitbaum/${name}`, number: i + 1 })), POLICY).split("\n");
  check("more than five: five lines and a count", many.length === 6 && many[5] === "and 2 more");
}

// ── telling: the issue and the phone together, against stand-ins ─────────────
// GitHub's issues and Telegram as far as owner-alert.mjs uses them.
function world(issues = []) {
  const w = { issues: [...issues], sent: [], calls: 0, telegram: 200 };
  w.fetch = async (url, init = {}) => {
    w.calls++;
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    const answer = (value, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => value });
    if (url.startsWith("https://api.telegram.org/")) {
      if (w.telegram === 200) w.sent.push(body);
      return answer({}, w.telegram === 200);
    }
    const path = url.replace("https://api.github.com/repos/bitbaum/fleet", "");
    if (method === "GET" && path.startsWith("/issues?")) return answer(w.issues.filter((i) => i.state === "open"));
    if (method === "POST" && path === "/issues") {
      const made = { number: 700 + w.issues.length, state: "open", title: body.title, body: body.body, user: { login: "github-actions[bot]" } };
      made.html_url = `https://github.com/bitbaum/fleet/issues/${made.number}`;
      w.issues.push(made);
      return answer(made);
    }
    const issue = w.issues.find((i) => path === `/issues/${i.number}`);
    if (method === "PATCH" && issue) return answer(Object.assign(issue, body));
    return answer({}, false);
  };
  return w;
}
const KEYS = { GH_TOKEN: "gh", TG_TOKEN: "stand-in", TG_CHAT: "42" };
const runAt = (w, told, iso, more = {}) => tellOwner(told, {
  repo: "bitbaum/fleet", author: "github-actions[bot]", policy: POLICY, runUrl: "https://example.invalid/run",
  env: KEYS, fetch: w.fetch, now: new Date(iso), ...more,
});
{
  // Substrata's update, as it was: opened red by the run of 29 December, red
  // again at the end of the runs of 30 and 31 December, and nobody was told.
  const substrata = { repo: "bitbaum/substrata", number: 450, tell: "red", why: "red: verify (failure)", since: "2026-12-29T08:55:42Z" };
  // And what was on the list on 31 December and gone an hour later.
  const passing = { repo: "bitbaum/evig", number: 760, tell: "refused", why: "GitHub refused to merge in bitbaum/evig: merge already in progress", since: "2026-12-31T17:40:00Z" };
  const w = world();
  const first = await runAt(w, [substrata], "2026-12-29T09:35:19Z");
  check("29 December: the issue is opened and lists it, and the phone is silent", first.issue === "open" && first.message === false && w.sent.length === 0 && w.issues[0].title === ISSUE_TITLE && w.issues[0].body.includes("bitbaum/substrata#450"));
  const second = await runAt(w, [substrata], "2026-12-30T09:35:12Z");
  check("30 December: still red at the end of the next run → one message", second.message === true && second.told === true && w.sent.length === 1);
  check("in words the owner reads in five seconds",
    w.sent[0]?.text === "Substrata cannot take package updates for 1 day: a check fails. 7 shared packages wait on it for every product.", w.sent[0]?.text);
  check("with one button, and it opens the issue", JSON.stringify(w.sent[0]?.reply_markup.inline_keyboard) === JSON.stringify([[{ text: "See what is wrong", url: "https://github.com/bitbaum/fleet/issues/700" }]]));
  await runAt(w, [substrata], "2026-12-31T09:35:00Z");
  check("31 December: the same thing stuck is not said twice", w.sent.length === 1);
  await runAt(w, [substrata, passing], "2026-12-31T18:10:00Z");
  check("something on the list for one run is in the issue and not on the phone", w.sent.length === 1 && w.issues[0].body.includes("bitbaum/evig#760"));
  await runAt(w, [substrata], "2026-12-31T19:10:00Z");
  check("and its going away is not a message either", w.sent.length === 1 && !w.issues[0].body.includes("bitbaum/evig#760"));
  // Every run pushes a stuck update again, and a short run ends before its checks do.
  const running = { repo: "bitbaum/substrata", number: 450, since: substrata.since, why: "its checks had not finished when this run ended: it stands here as the last run left it" };
  await runAt(w, [], "2026-12-31T20:10:00Z", { undecided: [running] });
  check("not judged this run: it stands in the issue as it stood, and the issue stays open", w.issues[0].state === "open" && /\*\*A check failed\*\*\n\n- \[bitbaum\/substrata#450\]\([^)]*\): its checks had not finished/.test(w.issues[0].body) && w.sent.length === 1);
  await runAt(w, [substrata], "2026-12-31T21:10:00Z");
  check("and red again after that is not said a second time", w.sent.length === 1);
  const loki = { repo: "bitbaum/loki", number: 2051, tell: "red", why: "red: check (failure)", since: "2026-12-30T09:00:00Z" };
  await runAt(w, [substrata, loki], "2027-01-01T09:35:00Z");
  await runAt(w, [substrata, loki], "2027-01-02T09:35:00Z");
  check("a second thing stuck for two runs is one message about that one only", w.sent.length === 2 && w.sent[1].text === "Loki cannot take package updates for 3 days: a check fails. Only Loki falls behind.", w.sent[1]?.text);
  await runAt(w, [loki], "2027-01-03T09:35:00Z");
  check("one fewer stuck is not a message", w.sent.length === 2 && recordedSet(w.issues[0].body).join() === "bitbaum/loki#2051");
  const last = await runAt(w, [], "2027-01-04T09:35:00Z");
  check("nothing stuck any more closes the issue, without a message", last.issue === "close" && w.issues[0].state === "closed" && w.issues[0].body === "Nothing is stuck any more." && w.sent.length === 2);
}
{
  // Not known is not gone, and it is not news either.
  const red = { repo: "bitbaum/kivvi", number: 9, tell: "red", why: "red: verify (failure)", since: "2026-12-29T09:00:00Z" };
  const running = { repo: "bitbaum/kivvi", number: 9, since: red.since, why: "its checks had not finished when this run ended" };
  const one = issuePlan([red]);
  const two = issuePlan([], written(one), { undecided: [running] });
  check("red, then checks still running: listed as it stood, no message", two.ids.join() === "bitbaum/kivvi#9" && two.state.stuck["bitbaum/kivvi#9"] === "red" && two.worth.length === 0);
  check("then red again: stuck at the end of two runs, with nothing in between that cleared it", issuePlan([red], written(two)).worth.join() === "bitbaum/kivvi#9");
  check("then merged instead: gone, and the owner never heard of it", issuePlan([], written(two)).ids.length === 0);
  check("a pull request that was not stuck before is not listed for running checks", issuePlan([], undefined, { undecided: [running] }).ids.length === 0 && issuePlan([], written(issuePlan([{ ...red, repo: "bitbaum/evig" }])), { undecided: [running] }).ids.length === 0);
  const unread = issuePlan([], written(one), { undecided: [{ repo: "bitbaum/kivvi", why: "this run could not read the repository" }] });
  check("a repository that could not be read: its pull request stands as it stood", unread.ids.join() === "bitbaum/kivvi#9" && unread.text.includes("could not read the repository") && unread.worth.length === 0);
  check("judged this run wins over standing", issuePlan([{ ...red, tell: "conflict" }], written(one), { undecided: [running] }).state.stuck["bitbaum/kivvi#9"] === "conflict");
  check("a carried file is never taken for a pull request", issuePlan([], written(issuePlan([vendoredTold({ repo: "kivvi", path: "package.json", name: "@bitbaum/sitekit", version: "0.16.0", latest: "0.16.1" })])), { undecided: [{ repo: "bitbaum/kivvi", why: "x" }] }).ids.length === 0);
}
{
  // The issue as the workflow left it on 31 December, before the hand-over:
  // no state, and a record line of everything listed.
  const before = () => ({
    number: 648, state: "open", title: ISSUE_TITLE, user: { login: "github-actions[bot]" }, html_url: "https://github.com/bitbaum/fleet/issues/648",
    body: "Package updates this workflow cannot finish, or may not make. Each stays behind on the shared packages until somebody acts.\n\n**A check failed**\n\n- [bitbaum/loki#2051](https://github.com/bitbaum/loki/pull/2051): red: check (failure)\n- [bitbaum/substrata#450](https://github.com/bitbaum/substrata/pull/450): red: verify (failure)\n\n**Carried as a file, and behind npm**\n\n- [bitbaum/heidi:@bitbaum/adminkit@0.11.0](https://github.com/bitbaum/heidi/blob/HEAD/package.json): @bitbaum/adminkit 0.11.0 is a file in the repository (package.json); npm has 0.12.0.\n\nWritten by https://example.invalid/run/0. It closes itself when the list is empty.\n\n<!-- red: bitbaum/heidi:@bitbaum/adminkit@0.11.0:vendored,bitbaum/loki#2051:red,bitbaum/substrata#450:red -->",
  });
  check("the issue as it stood is read: what was stuck, and of which kind", JSON.stringify([...lastStuck(before().body)]) === JSON.stringify([["bitbaum/heidi:@bitbaum/adminkit@0.11.0", "vendored"], ["bitbaum/loki#2051", "red"], ["bitbaum/substrata#450", "red"]]));
  const w = world([before()]);
  const substrata = { repo: "bitbaum/substrata", number: 450, tell: "red", why: "red: verify (failure)", since: "2026-12-29T08:55:42Z" };
  const did = await runAt(w, [substrata], "2026-12-31T20:00:00Z");
  check("the first run after: the same issue carries on, and the owner hears what nobody told them", did.issue === "update" && w.issues.length === 1 && w.sent.length === 1 && w.sent[0].text.startsWith("Substrata cannot take package updates for 2 days"));
  await runAt(w, [substrata], "2027-01-01T09:35:00Z");
  check("and hears it once", w.sent.length === 1);
  // No plan in that first run: the file's line stands as it stood.
  const kept = world([before()]);
  await runAt(kept, [substrata], "2026-12-31T20:00:00Z", { vendoredKnown: false });
  check("the first run after, without a plan: the carried file's line stands", kept.issues[0].body.includes("@bitbaum/adminkit 0.11.0 is a file in the repository") && lastStuck(kept.issues[0].body).get("bitbaum/heidi:@bitbaum/adminkit@0.11.0") === "vendored");
}
{
  const substrata = { repo: "bitbaum/substrata", number: 450, tell: "red", why: "red: verify (failure)", since: "2026-12-29T08:55:42Z" };
  // Without the secrets: the issue is written, and the caller hears that nobody was told.
  const w = world();
  await runAt(w, [substrata], "2026-12-29T09:35:19Z", { env: { GH_TOKEN: "gh" } });
  const did = await runAt(w, [substrata], "2026-12-30T09:35:12Z", { env: { GH_TOKEN: "gh" } });
  check("without the Telegram secrets the issue is still written", w.issues[0].body.includes("bitbaum/substrata#450") && w.sent.length === 0);
  check("and the run is told that nobody was, in those words", did.told === false && did.why === "nobody was told: the Telegram secrets are missing");
  const again = await runAt(w, [substrata], "2026-12-31T09:35:00Z");
  check("the next run with the secrets sends what did not go", again.told === true && w.sent.length === 1);
  // A dry run.
  const dry = world();
  await runAt(dry, [substrata], "2026-12-29T09:35:19Z");
  const calls = dry.calls;
  const would = await runAt(dry, [substrata], "2026-12-30T09:35:12Z", { dryRun: true });
  check("a dry run reads nothing, writes nothing and tells nobody", dry.calls === calls && dry.sent.length === 0 && would.message === false);
  // An issue somebody else opened under the same title is not ours to read.
  const forged = world([{ number: 7, state: "open", title: ISSUE_TITLE, user: { login: "somebody" }, html_url: "https://github.com/bitbaum/fleet/issues/7", body: alertBody("", ["bitbaum/substrata#450"], true, { stuck: { "bitbaum/substrata#450": "red" } }) }]);
  const fresh = await runAt(forged, [substrata], "2026-12-30T09:35:12Z");
  check("a stranger's issue under the same title neither silences nor triggers anything", fresh.issue === "open" && forged.sent.length === 0 && forged.issues.length === 2);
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
