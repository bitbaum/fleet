#!/usr/bin/env bash
#
# Merge every open PR that is ready and fully green, then re-arm CI/CD.
#
# THIS IS THE CANONICAL COPY. Adopt it via the reusable workflow
# (.github/workflows/auto-merge-sweep.yml) — do not copy this file into a repo.
#
# It WAS copied, into 22 repos, and drifted into EIGHT distinct versions of
# 245–404 lines. Three of them independently grew different fixes for real
# outages, and each fix reached only the repo that wrote it:
#
#   evig, revampit   infra-failure detection + re-run. An Actions incident left
#                    main `failure` with no failed job; 11 PRs stranded ~14h.
#   loki       DEADLOCK naming — a red base with the fix sitting in the
#                    queue was indistinguishable from "nothing to merge".
#   the other 19     neither.
#
# This file is their UNION, and that is the whole argument for central code: the
# second repo to hit an Actions incident had already been given the answer by
# the first, and never received it.
#
# It is built on the variant 10 repos were already running, with the two fixes
# spliced in — NOT on the longest variant. "Take the biggest file" is not a
# merge strategy: the 404-line version is missing the step-summary reporting
# that the 296-line one has, so picking by size would have silently deleted
# working behaviour from ten repos.
#
# Every repo-specific value is an env var (GH_REPO, BASE_BRANCH, CI_WORKFLOW,
# REARM_WORKFLOWS, MAX_RUN_ATTEMPTS), so there is nothing left to fork over.
# A repository may additionally set REARM_IF_FILES and REARM_IF_WORKFLOWS to
# dispatch an automation only when the merged PR changes one of its inputs.
#
# WHY THIS EXISTS
# ---------------
# Nobody reviews PRs on this fleet — the owner explicitly does not want to be in
# the merge loop, and background-job agent sessions are barred from merging by
# hand. So the policy lives here, in the repo, where it is visible, revocable,
# and applies uniformly to every PR instead of depending on who opened it.
#
# THE POLICY
#   merge a PR  <=>  it is not a draft
#                    AND (its author is a member/owner/collaborator
#                         OR every commit is Signed-off-by AND a maintainer
#                             approved its head commit — the contributor gate)
#                    AND carries no hold label
#                    AND has at least one check
#                    AND every check has finished green
#                    AND GitHub reports it cleanly mergeable
#
# Anything else is left alone for the next sweep. Nothing here forces a merge:
# a red or pending PR simply waits, and a draft waits forever. To hold a ready
# PR back, mark it a draft or add one of the hold labels below.
#
# ONE PR PER SWEEP, OLDEST FIRST, AND ONLY ONTO A GREEN BASE
# ----------------------------------------------------------
# A PR's checks prove *that PR against the base it branched from* — not against
# the other PRs sitting next to it. Merging a batch in one pass would put a
# combination onto the base that nothing ever built. So this script merges at
# most one PR, then hands control back to CI: the merge train advances one car
# per sweep, and every car is verified on the base before the next one couples.
#
# For the same reason it refuses to merge while the base's CI is red or still
# running. Red base => stop adding changes until it is fixed; running CI => the
# answer is not in yet. Both simply defer to the next sweep.
#
# THE RE-ARM (do not remove)
#   A push made with the default GITHUB_TOKEN does NOT trigger workflows. Both
#   CI and the deploy workflow here run on push, so a merge from this script
#   would otherwise land on the base branch and never build or ship. Worse, the
#   green-base guard above keys on "a CI run exists for the current tip" — with
#   no CI run ever produced by an automated merge, the very next sweep would
#   block forever. The explicit workflow_dispatch calls at the end restore both.
#
#   REARM_WORKFLOWS is set by .github/workflows/auto-merge.yml and lists exactly
#   the workflows that would otherwise have fired on push.

set -euo pipefail

SWEEP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

REPO="${GH_REPO:?GH_REPO must be set}"
BASE_BRANCH="${BASE_BRANCH:-main}"
CI_WORKFLOW="${CI_WORKFLOW:-ci.yml}"
REARM_WORKFLOWS="${REARM_WORKFLOWS:-$CI_WORKFLOW}"
REARM_IF_FILES="${REARM_IF_FILES:-}"
REARM_IF_WORKFLOWS="${REARM_IF_WORKFLOWS:-}"

# Workflow that ships the base branch, e.g. deploy.yml. EMPTY DISABLES IT, and
# empty is the default: a repo that does not set this behaves exactly as before,
# so adopting the reconciler is opt-in rather than something that starts firing
# deploys in repos that never asked for one.
DEPLOY_WORKFLOW="${DEPLOY_WORKFLOW:-}"

# URL that reports the commit ACTUALLY SERVING, as JSON with a `.commit` field
# (e.g. https://loki.orangecat.ch/api/health). EMPTY = the reconciler reads the
# last successful Deploy run's headSha instead, which is the old behaviour.
#
# Why a run's label is not enough: GitHub labels a workflow_run-triggered run
# with the default branch's CURRENT tip, not the commit it was triggered for.
# Observed on loki 2026-09-25: Deploy run 36135832127 was triggered by CI for
# f2f6206 (#912), checked out and shipped f2f6206 — the box served f2f6206 —
# but its headSha read 4622869 (#913, merged meanwhile). The reconciler took
# the label as the truth, believed 4622869 was live, and never dispatched:
# merged-but-not-live, invisible to the one mechanism meant to catch it.
#
# The live answer is the state; a run is only a wrapper around it. A missing,
# malformed or unreachable answer is UNKNOWN, and unknown is treated as not
# deployed — dispatch, still behind the in-flight and green-base guards. A
# spurious deploy of the tip costs a few minutes; a missed one strands a merge.
LIVE_COMMIT_URL="${LIVE_COMMIT_URL:-}"

# A PR wearing any of these is never merged automatically.
HOLD_LABELS='["hold","no-automerge","do-not-merge","wip"]'

# How many times a run that produced NO VERDICT may be re-run before the sweep
# gives up on it. Bounded so an endlessly-failing run cannot become an infinite
# re-run loop billing Actions minutes.
MAX_RUN_ATTEMPTS="${MAX_RUN_ATTEMPTS:-3}"

# ── Telling "the code is broken" from "the CI system broke" ──────────────────
#
# A run can end without ever judging the code: cancelled, or failed inside
# GitHub's own "Set up job" step. Treating that as a verdict is what strands a
# queue — and unlike a real failure, nobody gets a signal, because the sweep
# still exits 0 and looks perfectly healthy while merging nothing.
#
# Observed on evig 2026-08-07: an Actions incident left main's run `failure`
# with no failed job at all (one cancelled, the rest green). It held 11 PRs for
# ~14 hours. A genuine failure still blocks — that IS a verdict about the code.
run_failure_is_infra() {
  run_failure_is_infra_id="$1"
  # A run marked FAILURE in which no job failed is GitHub's doing, not the
  # repo's: a job the workflow declares was never created. On orangecat
  # (2026-10-07, twice in 45 merges) CI's post-main hand-off was never
  # scheduled, every real job was green, and the run still read "failure". The
  # guard below then refused every merge and nothing re-ran CI, so main sat
  # un-deployed for ~25 minutes until something unrelated did. It is a
  # non-verdict like "Set up job" — re-run it (bounded by MAX_RUN_ATTEMPTS).
  # Only when jobs ARE listed and none failed: an empty list is the API saying
  # nothing, and absence of evidence is not evidence of an incident (case 4).
  run_failure_is_infra_steps=$(gh api \
    "repos/${REPO}/actions/runs/${run_failure_is_infra_id}/jobs" --paginate \
    --jq 'if (.jobs | length) > 0
             and ([ .jobs[] | select(.conclusion == "failure") ] | length) == 0
          then "NO_FAILED_JOB"
          else [ .jobs[]
                 | select(.conclusion == "failure")
                 | [ .steps[]? | select(.conclusion == "failure") | .name ] ]
               | flatten | unique | join("|") end' 2>/dev/null) || return 1
  [ -n "$run_failure_is_infra_steps" ] || return 1
  if [ "$run_failure_is_infra_steps" = "NO_FAILED_JOB" ]; then
    return 0
  fi
  # ONLY when the sole failing step is GitHub's own runner setup. Anything else
  # is the repo's code failing and must keep blocking.
  [ "$run_failure_is_infra_steps" = "Set up job" ]
}

# Choose the run that speaks for the base commit. Reads `gh run list` JSON on
# stdin (an array; a lone object is tolerated so a stubbed gh still works).
pick_base_run() {
  jq -c --arg sha "$1" '
    (if type == "array" then . else [.] end) as $runs
    | [ $runs[] | select(.headSha == $sha) ] as $mine
    | ( [ $mine[] | select(.status == "completed" and .conclusion == "success") ][0]
        // [ $mine[] | select(.status == "completed" and .conclusion == "failure") ][0]
        // [ $mine[] | select(.status == "completed") ][0]
        // $mine[0]
        // $runs[0] ) // empty'
}

# Is another run for this SHA still in flight?
#
# A cancelled run with a live sibling on the same commit was SUPERSEDED, not
# left un-judged, and re-running it is actively harmful: both runs share the
# workflow's concurrency group, so the re-run cancels the sibling, which the
# next sweep then sees as un-judged and re-runs, cancelling the first. The two
# take turns until the rerun attempt cap stops them — it terminates by
# exhaustion, not by resolving.
#
# Measured on bitbaum/solon 2026-09-17 across two merges. Six sweeps a minute
# apart alternated between the same two ci.yml runs on 2667beb — one `push`,
# one `workflow_dispatch` — ending at n=341 attempt 3 cancelled and n=342
# attempt 3 success, with the Deploy gate failing on a docs-only change each
# time because it sampled a cancelled tip. Found by the loki session, whose
# sweep logs named the path; the post-merge re-arm block, which looks like the
# obvious culprit, is double-gated and had re-armed nothing.
#
# ci-gate.sh already draws exactly this cancelled-vs-superseded distinction
# (its exit 3). The correct behaviour was written down one directory away.
sibling_run_in_flight() {
  printf '%s' "$1" | jq -e --arg sha "$2" --arg id "$3" '
    (if type == "array" then . else [.] end)
    | [ .[] | select(.headSha == $sha
                     and ((.databaseId | tostring) != $id)
                     and .status != "completed") ]
    | length > 0' >/dev/null 2>&1
}

run_conclusion_is_non_verdict() {
  case "$1" in
    cancelled) return 0 ;;
    failure) run_failure_is_infra "$2" ;;
    *) return 1 ;;
  esac
}

rerun_non_verdict_run() {
  rerun_id="$1"
  rerun_what="$2"
  rerun_attempt=$(gh api "repos/${REPO}/actions/runs/${rerun_id}" \
    --jq '.run_attempt // 1' 2>/dev/null || echo "$MAX_RUN_ATTEMPTS")
  if [ "$rerun_attempt" -ge "$MAX_RUN_ATTEMPTS" ]; then
    echo "[auto-merge] ${rerun_what} run ${rerun_id} already at attempt ${rerun_attempt}/${MAX_RUN_ATTEMPTS} — not retrying again" >&2
    return 1
  fi
  echo "[auto-merge] ${rerun_what} run ${rerun_id} produced no verdict (attempt ${rerun_attempt}) — re-running"
  gh run rerun "$rerun_id" --repo "$REPO" \
    || { echo "[auto-merge] could not re-run ${rerun_id}" >&2; return 1; }
}

# Is the base tip ahead of $1 only by commits a workflow made for itself?
#
# A deploy that commits refreshed snapshots back to the base (bitbaum's site
# does, on every run) moves the tip with a commit no CI run will ever judge:
# that push is made with GITHUB_TOKEN, so it triggers nothing. The guards
# below then saw an unjudged tip, dispatched CI, that run committed another
# snapshot, and the next sweep saw a newer unjudged tip. Observed on
# bitbaum/bitbaum 2026-10-19: a snapshot commit every ~6 minutes, each
# differing only in map.json's generatedAt, a redeploy every time, and a green
# repair PR that could never merge because the base never held still.
#
# A commit github-actions[bot] made was written BY a verified run, from the
# tree that run verified, so that run's verdict covers it. Anything else since
# — a person's push, a merge — still needs a verdict of its own.
bot_only_since() {
  [ -n "${1:-}" ] && [ "$1" != "$base_sha" ] || return 1
  local who
  who=$(gh api "repos/${REPO}/compare/$1...${base_sha}" \
    --jq 'select(.status == "ahead") | [.commits[] | (.author.login // "")] | unique | join(",")' 2>/dev/null) || return 1
  [ "$who" = "github-actions[bot]" ]
}

echo "[auto-merge] sweeping open PRs against ${BASE_BRANCH} in ${REPO}"

# Never add changes to a base that is red or mid-verification.
#
# The run has to belong to the CURRENT tip of the base branch. Checking only
# "the latest CI run" is a trap: right after a merge, the newest run is still
# the *previous* commit's — and it is green — so the guard would wave through a
# second merge onto a commit nothing has verified yet. That is exactly the
# batching this script exists to prevent.
base_sha=$(gh api "repos/${REPO}/commits/${BASE_BRANCH}" --jq '.sha')
# Several runs, not one. The concurrency group cancels a duplicate run on the
# same ref, and when the cancelled one is newest the sweep judged the base from
# a run that never reached a verdict, spent its three rerun attempts on it, and
# deferred on every later sweep — with a SUCCESSFUL run for the very same
# commit sitting beside it, ignored. Seen here 2026-09-11, where the stranded
# PR was #44, the fix for the cancellation itself.
#
# A commit that any CI run passed has passed CI, whichever trigger produced
# that run. Order, all within the base sha: a success, then a failure (the
# only other real verdict, and the one the red-base carve-out needs in order
# to name the failing jobs), then any completed run, then the newest. Only if
# no run belongs to the sha at all does the newest run of ALL come back, which
# is what keeps the "CI has not caught up" check below able to fire.
#
# NO `--branch` FILTER, on any run query in this file. GitHub answers a
# branch-filtered run list from an index that can be weeks stale, and does so
# intermittently: on bitbaum/loki 2026-09-25 the same call returned a run from
# 08-31 on one request and today's on the next. Every stale answer read as "no
# CI run for the tip and none in flight", so each sweep dispatched CI, which
# cancelled the run in flight, whose completion woke the next sweep (FLEET_PAT)
# — a loop that ran CI and Deploy every ~3 minutes. The unfiltered list is
# fresh; filter the branch here instead, over enough runs that PR runs cannot
# push the base's out of the window.
all_runs_json=$(gh run list --repo "$REPO" --workflow "$CI_WORKFLOW" --limit 50 \
  --json databaseId,status,conclusion,headSha,headBranch)
base_runs_json=$(printf '%s' "$all_runs_json" | jq -c --arg b "$BASE_BRANCH" \
  '[ (if type == "array" then . else [.] end)[] | select((.headBranch // $b) == $b) ]')
# Runs exist but none on the base: the window is all PR runs. That is NOT "no
# CI history" — reading it so would merge onto a base nothing has judged.
if [ "$base_runs_json" = "[]" ] \
   && [ "$(printf '%s' "$all_runs_json" | jq '(if type == "array" then . else [.] end) | length')" -gt 0 ]; then
  echo "[auto-merge] no ${CI_WORKFLOW} run on ${BASE_BRANCH} among the latest 50 — dispatching one so the next sweep has a verdict" >&2
  gh workflow run "$CI_WORKFLOW" --repo "$REPO" --ref "$BASE_BRANCH" \
    || echo "[auto-merge] could not dispatch ${CI_WORKFLOW} on ${BASE_BRANCH} — is workflow_dispatch declared?" >&2
  exit 0
fi
base_ci=$(printf '%s' "$base_runs_json" | pick_base_run "$base_sha")

# Declared before the branch that can skip it: `set -u` is on and the merge
# site below always reads it. A base branch with no CI history takes the
# "proceeding" path, and an assignment living only in the else-branch made
# the entire sweep die with "base_red_jobs: unbound variable".
base_red_jobs=""

if [ -z "$base_ci" ]; then
  echo "[auto-merge] no CI history for ${BASE_BRANCH} — proceeding"
else
  base_status=$(printf '%s' "$base_ci" | jq -r '.status')
  base_conclusion=$(printf '%s' "$base_ci" | jq -r '.conclusion // ""')
  base_ci_sha=$(printf '%s' "$base_ci" | jq -r '.headSha')

  # The tip may have no run of its own only because the last run wrote back to
  # it — see bot_only_since. Then that run's verdict is the tip's verdict.
  adopted=""
  if [ "$base_ci_sha" != "$base_sha" ]; then
    for cand in $(printf '%s' "$base_runs_json" | jq -r '
        [ (if type == "array" then . else [.] end)[] | select(.status == "completed") | .headSha ]
        | reduce .[] as $s ([]; if any(.[]; . == $s) then . else . + [$s] end) | .[:5][]' 2>/dev/null); do
      if bot_only_since "$cand"; then adopted="$cand"; break; fi
    done
    if [ -n "$adopted" ]; then
      echo "[auto-merge] ${BASE_BRANCH} is at ${base_sha:0:8}; every commit since ${adopted:0:8} was written back by github-actions[bot] — judging by ${adopted:0:8}'s verdict"
      base_ci=$(printf '%s' "$base_runs_json" | pick_base_run "$adopted")
      base_status=$(printf '%s' "$base_ci" | jq -r '.status')
      base_conclusion=$(printf '%s' "$base_ci" | jq -r '.conclusion // ""')
      base_ci_sha=$(printf '%s' "$base_ci" | jq -r '.headSha')
    fi
  fi

  if [ "$base_ci_sha" != "$base_sha" ] && [ -z "$adopted" ]; then
    # THE DEADLOCK THIS GUARD BUILDS FOR ITSELF.
    #
    # "Wait for CI to catch up" assumes CI is coming. For an automated merge it
    # never is: a push made with GITHUB_TOKEN emits no workflow events, so the
    # merges this script performs land on the base and produce NO CI run. The
    # base tip then has no verdict, `pick_base_run` falls through to its last
    # resort — the newest run of all, belonging to some older commit — and the
    # sha comparison above fails. Forever.
    #
    # The re-arm at the bottom of this script is exactly the cure, and it is
    # unreachable from here: it is gated on `merged_any`, and nothing can merge
    # while this guard holds. The block sits upstream of its own remedy.
    #
    # Measured on bitbaum/loki 2026-09-22: base CI history stopped on 09-13,
    # every sweep since exited in ~7s reporting success, and FOUR non-draft
    # green PRs sat unmerged for up to fifteen days — the oldest from 09-07.
    # A stall that exits 0 is indistinguishable from "nothing to merge", which
    # is the fourth time that shape has cost this fleet real time.
    #
    # The fix does NOT relax the guard — merging onto an unverified base stays
    # refused. It supplies the missing evidence: dispatch CI for the tip so the
    # next sweep has a real verdict to judge. Self-healing, and it fails safe —
    # if that run comes back red, the red-base path below handles it properly
    # instead of this branch hiding it.
    base_in_flight=$(printf '%s' "$base_runs_json" | jq -r '
      [ (if type == "array" then . else [.] end)[]
        | select(.status != "completed") ] | length' 2>/dev/null || echo 0)
    if [ "${base_in_flight:-0}" -gt 0 ]; then
      echo "[auto-merge] ${BASE_BRANCH} is at ${base_sha:0:8} but the newest CI run is for ${base_ci_sha:0:8} — waiting for CI to catch up"
      exit 0
    fi
    echo "[auto-merge] ${BASE_BRANCH} is at ${base_sha:0:8}, no CI run exists for it and none is in flight — an automated merge emits no workflow events, so nothing will ever produce one" >&2
    echo "[auto-merge] dispatching ${CI_WORKFLOW} on ${BASE_BRANCH} so the next sweep has a verdict instead of deferring forever" >&2
    gh workflow run "$CI_WORKFLOW" --repo "$REPO" --ref "$BASE_BRANCH" \
      || echo "[auto-merge] could not dispatch ${CI_WORKFLOW} on ${BASE_BRANCH} — is workflow_dispatch declared?" >&2
    exit 0
  fi
  if [ "$base_status" != "completed" ]; then
    echo "[auto-merge] ${BASE_BRANCH} CI is still running — deferring to the next sweep"
    exit 0
  fi
  # A red base must not become a trap for the PR that repairs it.
  #
  # "Never merge onto red" is right for an unrelated change: it stops a broken
  # base quietly collecting more of them and getting harder to diagnose. But
  # when the PR *is* the repair, the same rule deadlocks the repo — the fix
  # cannot travel the path its own redness blocks, and only a human can move
  # it. Seen in bitbaum/aoz-begleitung on 2026-08-07: E2E red on the base, the
  # fix sitting green in a PR, every sweep refusing politely.
  #
  # So identify WHICH jobs are red and let a PR through only if its own checks
  # pass every one of them. Not a weakening: a PR's checks run on the MERGE
  # result (refs/pull/N/merge), so green-on-those-jobs is direct evidence the
  # post-merge base is better than the pre-merge base. Still refused: a PR that
  # does not cover the failing jobs, one that covers only some of them, and a
  # base failure whose jobs cannot be identified at all.
  if [ "$base_conclusion" != "success" ]; then
    base_run_id=$(printf '%s' "${base_ci}" | jq -r '.databaseId')

    # THE OTHER DEADLOCK: the only thing that produces a new CI run on the base
    # is a merge, and merges are exactly what this guard blocks. So a base run
    # that ended without a verdict strands every open PR until a human notices,
    # and nothing signals that they should.
    if run_conclusion_is_non_verdict "$base_conclusion" "$base_run_id"; then
      # Superseded, not un-judged — the live sibling will produce the verdict,
      # and re-running this one would cancel it. See sibling_run_in_flight.
      if sibling_run_in_flight "$base_runs_json" "$base_sha" "$base_run_id"; then
        echo "[auto-merge] ${BASE_BRANCH} run ${base_run_id} was superseded — another run for ${base_sha:0:8} is still in flight; waiting for it rather than re-running"
      else
        rerun_non_verdict_run "$base_run_id" "${BASE_BRANCH}" || true
      fi
      echo "[auto-merge] deferring to the next sweep to judge ${BASE_BRANCH}"
      exit 0
    fi

    # NAME THE DEADLOCK. A red base is usually transient; it becomes a deadlock
    # when the only PR that repairs it is sitting in the queue. The guard below
    # already lets a PR through if it is green on the failing jobs — but when
    # none qualifies, the sweep exits 0 and the stall is indistinguishable from
    # "nothing to merge". That is the third time in this fleet a permanent stall
    # looked like an ordinary skip, so make it loud and name the candidates.
    ready=$(gh pr list --repo "$REPO" --state open --base "$BASE_BRANCH" --limit 50 \
      --json number,title,isDraft,mergeStateStatus,labels \
      --jq "[ .[]
              | select(.isDraft | not)
              | select(.mergeStateStatus == \"CLEAN\")
              | select([.labels[].name] - ${HOLD_LABELS} == [.labels[].name])
              | \"  #\(.number) \(.title)\" ] | .[]" 2>/dev/null)
    if [ -n "$ready" ]; then
      echo "[auto-merge] ⚠ DEADLOCK RISK: ${BASE_BRANCH} is red and these green PRs are waiting — one may be the fix:" >&2
      printf '%s\n' "$ready" >&2
    fi

    base_red_jobs=$(gh run view "${base_run_id}" --repo "$REPO" --json jobs \
      --jq '[.jobs[] | select(.conclusion == "failure") | .name] | .[]' 2>/dev/null || true)
    if [ -z "${base_red_jobs}" ]; then
      echo "[auto-merge] ${BASE_BRANCH} CI is ${base_conclusion} and no failing job could be identified — refusing to merge onto a broken base" >&2
      exit 0
    fi
    echo "[auto-merge] ${BASE_BRANCH} CI is ${base_conclusion} — failing: $(printf '%s' "${base_red_jobs}" | tr '\n' ' ')" >&2
    echo "[auto-merge] only a PR that is green on those exact jobs may merge (its checks run on the merge result)"
  fi
fi

# ── Reconcile: a green base must be what is LIVE ─────────────────────────────
#
# Deployment is a RECONCILER, not a chain. A push made with GITHUB_TOKEN emits
# no workflow_run event, and — one level deeper than anyone expects — neither
# does a run that GITHUB_TOKEN itself dispatched. So nothing downstream ever
# wakes on an automated merge. Observed on loki 2026-08-05: three PRs
# merged, main green, zero Deploy runs created. Invisible, because CI itself ran
# and went green.
#
# So instead of trusting a trigger, compare desired state (the base's tip) with
# actual state (the last successful deploy) and close the gap. That is
# self-healing by construction: a deploy that never fired, or fired and failed,
# is retried by the next sweep instead of leaving a commit merged-but-not-live.
#
# THE GREEN GUARD IS NOT OPTIONAL. The variant this came from exited on a red
# base, so reaching the reconciler there proved the tip was green. This script
# deliberately does NOT exit on red — it lets a PR that repairs the base through
# — so the same code placed here without `-z "$base_red_jobs"` would ship a tip
# whose CI is failing. Same lines, different surrounding control flow, opposite
# meaning.
if [ -n "$DEPLOY_WORKFLOW" ] && [ -n "${base_ci:-}" ] && [ -z "${base_red_jobs}" ]; then
  deploy_running=$(gh run list --repo "$REPO" --workflow "$DEPLOY_WORKFLOW" --limit 5 \
    --json status --jq '[.[] | select(.status != "completed")] | length' 2>/dev/null || echo 0)
  if [ -n "$LIVE_COMMIT_URL" ]; then
    deployed_source="live"
    deployed_sha=$(curl -fsS --max-time 10 "$LIVE_COMMIT_URL" 2>/dev/null \
      | jq -r '.commit // ""' 2>/dev/null || true)
    if ! [[ "$deployed_sha" =~ ^[0-9a-f]{40}$ ]]; then
      echo "[auto-merge] ${LIVE_COMMIT_URL} gave no full commit sha (got '${deployed_sha:0:40}') — live commit UNKNOWN, treating as not deployed" >&2
      deployed_sha=""
    fi
  else
    deployed_source="last run label"
    # No --branch: see base_runs_json above.
    deployed_sha=$(gh run list --repo "$REPO" --workflow "$DEPLOY_WORKFLOW" \
      --status success --limit 20 --json headSha,headBranch \
      --jq "[.[] | select(.headBranch == \"${BASE_BRANCH}\")][0].headSha // \"\"" 2>/dev/null || echo "")
  fi
  deployed_short="${deployed_sha:0:8}"
  echo "[auto-merge] deployed commit source: ${deployed_source} → ${deployed_short:-unknown}"

  if [ "${deploy_running:-0}" -gt 0 ]; then
    echo "[auto-merge] a deploy is already in flight — not dispatching another"
  elif [ "$deployed_sha" = "$base_sha" ]; then
    echo "[auto-merge] ${BASE_BRANCH} ${base_sha:0:8} is already deployed (${deployed_source})"
  elif bot_only_since "$deployed_sha"; then
    # The deploy that shipped deployed_sha also wrote the commits after it.
    echo "[auto-merge] ${BASE_BRANCH} ${base_sha:0:8} is already deployed — every commit since ${deployed_short} was that deploy's own write-back"
  else
    echo "[auto-merge] ${BASE_BRANCH} is at ${base_sha:0:8}; deployed (${deployed_source}) is ${deployed_short:-unknown} — shipping"
    gh workflow run "$DEPLOY_WORKFLOW" --repo "$REPO" --ref "$BASE_BRANCH" \
      || echo "[auto-merge] could not dispatch ${DEPLOY_WORKFLOW} — is workflow_dispatch declared?" >&2
  fi
fi

prs_json=$(gh pr list --repo "$REPO" --state open --base "$BASE_BRANCH" --limit 50 \
  --json number,title,isDraft,mergeable,mergeStateStatus,labels,statusCheckRollup,createdAt,headRefOid)

count=$(printf '%s' "$prs_json" | jq 'length')
if [ "$count" -eq 0 ]; then
  echo "[auto-merge] no open PRs"
  exit 0
fi

merged_any=0
conditional_rearm_workflows=""

# OLDEST FIRST. `gh pr list` returns newest-first, and this loop merges the
# first eligible PR and stops — so the newest green PR wins every sweep and an
# older one can wait indefinitely. Observed in bitbaum/loki on
# 2026-08-06: two consecutive sweeps merged the two newest PRs while three
# older green ones were never even evaluated. With several agent sessions
# opening PRs continuously, "newest wins" is starvation, and it starves the PR
# whose checks were proven against the most now-stale base.
#
# PR numbers increase monotonically with creation, so sorting ascending is FIFO.
for number in $(printf '%s' "$prs_json" | jq -r 'sort_by(.number) | .[].number'); do
  pr=$(printf '%s' "$prs_json" | jq -c --argjson n "$number" '.[] | select(.number == $n)')
  title=$(printf '%s' "$pr" | jq -r '.title')

  # A rollup entry is either a CheckRun (status + conclusion) or a commit
  # StatusContext (state) — external services report as the latter.
  verdict=$(printf '%s' "$pr" | jq -r --argjson hold "$HOLD_LABELS" '
    def ok:
      if has("state") then (.state == "SUCCESS")
      else ((.status == "COMPLETED")
            and ((.conclusion // "") | test("^(SUCCESS|NEUTRAL|SKIPPED)$"))) end;
    def pending:
      if has("state") then (.state == "PENDING")
      else (.status != "COMPLETED") end;

    . as $pr
    | (($pr.statusCheckRollup) // []) as $checks
    | if $pr.isDraft then "skip: draft"
      elif ([$pr.labels[]?.name] | any(. as $l | $hold | index($l) != null))
        then "skip: hold label"
      elif ($checks | length) == 0 then "skip: no checks reported yet"
      elif ($checks | map(pending) | any) then "skip: checks still running"
      elif (($checks | map(ok) | all) | not) then "skip: checks not green"
      else "merge" end
  ')

  if [ "$verdict" != "merge" ]; then
    echo "[auto-merge] #${number} ${verdict} — ${title}"

    # "No checks reported yet" is transient for a PR opened seconds ago and
    # PERMANENT for an old one: GitHub does not retroactively run workflows on
    # a PR nobody has pushed to, so it will sit here forever looking patient.
    # Report it; only a push, or a close/reopen, will ever produce checks.
    if [ "$verdict" = "skip: no checks reported yet" ] && [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
      created=$(printf '%s' "$pr" | jq -r '.createdAt // ""')
      if [ -n "$created" ] && [ "$created" \< "$(date -u -d '2 hours ago' +%Y-%m-%dT%H:%M:%SZ)" ]; then
        echo "- ⚠️ #${number} has no checks and is over 2h old — it will never gain any on its own — ${title}" >> "$GITHUB_STEP_SUMMARY"
      fi
    fi

    # A CANCELLED check is not a verdict, it is noise: CI workflows in this
    # fleet use `concurrency: cancel-in-progress`, so an unrelated newer run on
    # the same ref can kill a PR's build. Nothing ever re-runs it, the PR is
    # never green, and it would sit in this queue forever. Re-run it and let a
    # later sweep judge the real result. Genuine failures are left alone; only a
    # run with no real failure is retried.
    if [ "$verdict" = "skip: checks not green" ]; then
      retry_urls=$(printf '%s' "$pr" | jq -r '
        [ .statusCheckRollup[]?
          | select(has("state") | not)
          | select((.conclusion // "") == "CANCELLED")
          | .detailsUrl ] as $cancelled
        | [ .statusCheckRollup[]?
            | select(((.conclusion // .state // "")
                      | test("^(FAILURE|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE|ERROR)$"))) ] as $failed
        | if ($failed | length) == 0 then $cancelled[] else empty end
      ')
      for url in $retry_urls; do
        run_id=$(printf '%s' "$url" | grep -oE '/runs/[0-9]+' | grep -oE '[0-9]+' || true)
        [ -z "$run_id" ] && continue
        echo "[auto-merge] #${number} re-running cancelled run ${run_id}"
        gh run rerun "$run_id" --repo "$REPO" || echo "[auto-merge] #${number} could not re-run ${run_id}" >&2
      done
    fi
    continue
  fi

  # ── the contributor gate ─────────────────────────────────────────────────
  #
  # This is the one place every repo's PRs pass through, so it is where an
  # OUTSIDE pull request is held to two separate things:
  #
  #   1. its licence terms — every commit carries a Signed-off-by line, which
  #      under the org-wide bitbaum/.github/CONTRIBUTING.md certifies the
  #      Developer Certificate of Origin and the licence grant that keeps
  #      relicensing possible; and
  #   2. a maintainer's review — an APPROVED review, from an owner, member or
  #      collaborator, on the commit actually being merged.
  #
  # (2) was missing until 2026-09-15, and its absence was a supply-chain hole:
  # every repo this sweep serves deploys on merge, so a stranger's
  # signed-off, CI-green pull request went from "opened" to "running in
  # production" with no human looking at it. Signing off is a statement about
  # licensing; it says nothing about whether code is safe to run. The approval
  # must be on the HEAD commit, or a contributor gets v1 approved and pushes v2.
  #
  # Members, owners and collaborators are exempt from both — they are the
  # copyright holder's own hands (agents commit under Cato's identity). An
  # association the API could not tell us is treated as outside: fail closed.
  #
  # Read only when the PR is otherwise ready, so it costs nothing on the skip
  # path. The two properties have separate switches on purpose: REQUIRE_DCO=0
  # is for a repo with its own licence terms, and must never also switch off
  # review. REQUIRE_OUTSIDE_REVIEW=0 exists only so a repo that has no deploy
  # can opt out deliberately.
  pull_json=$(gh api "repos/${REPO}/pulls/${number}" 2>/dev/null || echo '{}')
  association=$(printf '%s' "$pull_json" | jq -r '.author_association // "UNKNOWN"' 2>/dev/null || echo UNKNOWN)
  case "$association" in
    OWNER|MEMBER|COLLABORATOR) outside=0 ;;
    *) outside=1 ;;
  esac
  # author_association is computed for the TOKEN asking, and GitHub hides
  # PRIVATE org membership from a token that cannot read the org. A private
  # repo on the Free plan gets no org secrets, so this sweep runs there on the
  # default token — and the owner's own agent (MEMBER, private) reads as
  # CONTRIBUTOR. Every agent PR on every private repo was then held for a
  # "maintainer review" of the maintainer's own work (bitbaum/farmhouse#2,
  # 2026-09-26). So ask the question the association stands in for: can this
  # author already write to the repo? Push access means they could merge by
  # hand; requiring a review from them of themselves protects nothing.
  # Bots and strangers get 404 or "read"; an unreadable answer stays outside.
  if [ "$outside" = "1" ]; then
    author=$(printf '%s' "$pull_json" | jq -r '.user.login // ""' 2>/dev/null || echo "")
    perm=""
    if [ -n "$author" ]; then
      perm=$(gh api "repos/${REPO}/collaborators/${author}/permission" --jq '.permission' 2>/dev/null || echo "")
    fi
    case "$perm" in
      admin|maintain|write)
        outside=0
        echo "[auto-merge] #${number} author ${author} has ${perm} access to ${REPO}; not an outside PR (the API said ${association})"
        ;;
    esac
  fi

  # ── roles, once people other than the owner can push ─────────────────────
  #
  # Push access used to mean "the owner's own hands": every writer was the
  # owner or an agent under the owner's identity. Builders and clients change
  # that: a builder added to ONE repo can push, so under the rule above their
  # PR, workflow files included, merged with nobody looking. With
  # TRUSTED_AUTHORS set (a comma-separated list of logins, normally the owner
  # and the identity agents push as), only those logins merge unreviewed;
  # every other writer's PR needs an approving review, as an outside PR does,
  # and the approval must come from a trusted login or from someone with
  # admin or maintain on this repo (a client who owns it, a maintainer) —
  # never from another writer. Unset, nothing changes.
  if [ -n "${TRUSTED_AUTHORS:-}" ] && [ "$outside" = "0" ]; then
    role_author=$(printf '%s' "$pull_json" | jq -r '.user.login // ""' 2>/dev/null || echo "")
    if ! printf ',%s,' "${TRUSTED_AUTHORS// /}" | grep -qiF ",${role_author},"; then
      outside=1
      echo "[auto-merge] #${number} ${role_author:-an unknown author} can write to ${REPO} but is not in TRUSTED_AUTHORS — needs an approving review"
    fi
  fi

  # Dependabot's routine updates merge on green CI, like the owner's own PRs.
  #
  # The review rule above exists so a STRANGER's code cannot reach production
  # unread. Dependabot is not that: it is GitHub's own bot, and it writes no
  # code, only version numbers in manifests. Holding every one of its PRs for
  # a human review meant none ever merged — orangecat had 26 open alerts, 2
  # critical, while its fixes sat waiting (2026-10-08) — and the owner asked
  # for that toil to go away. So it is trusted, narrowly, when ALL hold:
  #   - the author IS the bot (login dependabot[bot] AND user type Bot), not a
  #     person who picked a lookalike name;
  #   - the PR touches ONLY dependency manifests/lockfiles — a workflow file is
  #     not one (it runs with the repo's secrets), so Actions bumps still wait;
  #   - no update in it crosses a major version (for 0.x, a minor), read from
  #     the "Bumps/Updates X from A to B" lines Dependabot writes.
  # A bad upstream release is the residual risk; pnpm's minimum release age
  # already refuses versions too new to have been looked at. Majors — which
  # break things — still wait for a person. DEPENDABOT_AUTOMERGE=0 turns this off.
  if [ "$outside" = "1" ] && [ "${DEPENDABOT_AUTOMERGE:-1}" = "1" ] \
     && [ "$(printf '%s' "$pull_json" | jq -r '"\(.user.login // "")/\(.user.type // "")"' 2>/dev/null)" = "dependabot[bot]/Bot" ]; then
    why=""
    files=$(gh api "repos/${REPO}/pulls/${number}/files?per_page=100" --jq '.[].filename' 2>/dev/null || echo "?unreadable")
    other=$(printf '%s\n' "$files" | grep -vE '(^|/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|requirements[^/]*\.txt|poetry\.lock|Pipfile(\.lock)?|Cargo\.(toml|lock)|go\.(mod|sum)|Gemfile(\.lock)?)$' | grep -v '^$' | head -3 | tr '\n' ' ' || true)
    # `|| true` above and `if` here, not `[ ] && x=`: under set -e + pipefail an
    # empty grep or a false test is a fatal exit — and both are exactly what a
    # CLEAN Dependabot PR produces.
    if [ -z "$files" ]; then
      other="?no files listed"
    fi
    if [ -n "$other" ]; then
      why="touches more than dependency manifests (${other% })"
    fi
    if [ -z "$why" ]; then
      bumps=$(printf '%s\n%s\n' "$(printf '%s' "$pull_json" | jq -r '.title // ""')" "$(printf '%s' "$pull_json" | jq -r '.body // ""')" \
        | grep -E '^(deps: |chore\(deps\): |build\(deps\): )?([Bb]umps?|Updates) ' \
        | grep -oE 'from v?[0-9][0-9A-Za-z.+-]* to v?[0-9][0-9A-Za-z.+-]*' | sort -u || true)
      if [ -z "$bumps" ]; then
        why="no 'from A to B' version line to check"
      else
        while read -r _ from _ to; do
          fm=${from#v}; tm=${to#v}
          f1=${fm%%.*}; t1=${tm%%.*}
          f2=$(printf '%s' "$fm" | cut -d. -f2); t2=$(printf '%s' "$tm" | cut -d. -f2)
          if [ "$f1" != "$t1" ] || { [ "$f1" = "0" ] && [ "$f2" != "$t2" ]; }; then
            why="a breaking-version update (${from} → ${to})"
            break
          fi
        done <<< "$bumps"
      fi
    fi
    # A grace period before a routine update merges. Loki lets each project's
    # owner choose how package updates arrive (automatic, ask me, stay on these
    # versions) and enforces "ask" by putting `hold` on the PR from a timer
    # that runs every 15 minutes. CI on a lockfile bump can finish sooner, and
    # this sweep wakes on CI completion — so without a wait, an update the
    # owner asked to approve could merge before Loki ever saw it. Thirty
    # minutes covers two of Loki's passes; a weekly update arriving half an
    # hour later costs nothing. DEPENDABOT_GRACE_MINUTES=0 turns it off.
    if [ -z "$why" ]; then
      grace="${DEPENDABOT_GRACE_MINUTES:-30}"
      created=$(printf '%s' "$pr" | jq -r '.createdAt // ""')
      if [ "$grace" -gt 0 ] && [ -n "$created" ] \
         && [ "$created" \> "$(date -u -d "${grace} minutes ago" +%Y-%m-%dT%H:%M:%SZ)" ]; then
        echo "[auto-merge] #${number} Dependabot, opened less than ${grace}m ago — waits so the project's update setting can hold it first"
        continue
      fi
    fi
    if [ -z "$why" ]; then
      outside=0
      echo "[auto-merge] #${number} Dependabot, manifests only, no major update — merges on green like our own"
    else
      echo "[auto-merge] #${number} Dependabot but ${why} — needs a maintainer's review"
    fi
  fi

  if [ "$outside" = "1" ] && [ "${REQUIRE_DCO:-1}" = "1" ]; then
    commits_json=$(gh pr view "$number" --repo "$REPO" --json commits)
    unsigned=$(printf '%s' "$commits_json" \
          | jq -r '[.commits[] | select((.messageBody // "") | test("(^|\\n)Signed-off-by: .+ <.+@.+>") | not) | .oid[0:8]] | join(" ")')
    if [ -n "$unsigned" ]; then
      echo "[auto-merge] #${number} skip: outside PR (${association}) without a Signed-off-by on every commit (${unsigned}) — ${title}"
      echo "- ✋ #${number} needs a DCO sign-off on ${unsigned} before it can merge — ${title}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
      continue
    fi
    echo "[auto-merge] #${number} outside PR (${association}), every commit signed off"
  fi

  if [ "$outside" = "1" ] && [ "${REQUIRE_OUTSIDE_REVIEW:-1}" = "1" ]; then
    head_sha=$(printf '%s' "$pull_json" | jq -r '.head.sha // ""' 2>/dev/null || echo "")
    # gh api prints an error BODY to stdout on failure; jq then fails on it and
    # the count falls back to 0, which holds the PR. Fail closed, never open.
    approvals=$(gh api "repos/${REPO}/pulls/${number}/reviews" 2>/dev/null \
      | jq -r --arg head "$head_sha" '[.[] | select(.state == "APPROVED" and .commit_id == $head and ((.author_association // "") | test("^(OWNER|MEMBER|COLLABORATOR)$")))] | length' 2>/dev/null \
      || echo 0)
    # With roles on, an approval counts only from a trusted login or from
    # someone with admin or maintain here; a fellow writer's does not.
    if [ -n "${TRUSTED_AUTHORS:-}" ] && [ "${approvals:-0}" -ge 1 ]; then
      approvers=$(gh api "repos/${REPO}/pulls/${number}/reviews" 2>/dev/null \
        | jq -r --arg head "$head_sha" '.[] | select(.state == "APPROVED" and .commit_id == $head) | .user.login' 2>/dev/null | sort -u || true)
      approvals=0
      for approver in $approvers; do
        if printf ',%s,' "${TRUSTED_AUTHORS// /}" | grep -qiF ",${approver},"; then approvals=1; break; fi
        approver_perm=$(gh api "repos/${REPO}/collaborators/${approver}/permission" --jq '.permission' 2>/dev/null || echo "")
        case "$approver_perm" in admin|maintain) approvals=1; break ;; esac
      done
    fi
    if [ -z "$head_sha" ] || [ "${approvals:-0}" -lt 1 ]; then
      echo "[auto-merge] #${number} skip: outside PR (${association}) has no approving review from a maintainer on its head commit — ${title}"
      echo "- 👀 #${number} is an outside PR: it needs a maintainer's approving review on its latest commit before it can merge — ${title}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
      continue
    fi
    echo "[auto-merge] #${number} outside PR (${association}), approved by a maintainer on ${head_sha:0:8}"
  fi

  # ── the docs gate ─────────────────────────────────────────────────────────
  #
  # Agents read README / CLAUDE.md / AGENTS.md / .claude/ before code and act
  # on them, so a PR that makes a doc lie about the tree costs every later
  # session. docs-truth-audit.mjs compares the PR's head with its base and
  # lists only what the PR ADDS: a path, link or script a doc names that is not
  # there (including because this PR deleted it), a stack major package.json
  # contradicts, or a retired name. Prose is never judged, and a line that
  # says the thing is gone is history, not a claim.
  #
  # It sits here, in the one workflow every repo already calls, so it needs no
  # copy per repo. It holds the PR (no merge, one comment per head commit that
  # names each line and the fix); it never fails the sweep, and "could not
  # look" (exit 2: network, token, a repo too large) never blocks a merge.
  # DOCS_TRUTH=0 turns it off for a repo; DOCS_TRUTH_CMD replaces the checker
  # (tests use it to stay offline).
  if [ "${DOCS_TRUTH:-1}" = "1" ]; then
    docs_rc=0
    if [ -n "${DOCS_TRUTH_CMD:-}" ]; then
      docs_out=$(${DOCS_TRUTH_CMD} "$REPO" "$number" 2>&1) || docs_rc=$?
    elif command -v node >/dev/null 2>&1 && [ -f "$SWEEP_DIR/docs-truth-audit.mjs" ]; then
      docs_out=$(ORG="${REPO%%/*}" node "$SWEEP_DIR/docs-truth-audit.mjs" --repo "$REPO" --pr "$number" 2>&1) || docs_rc=$?
    else
      docs_out="docs-truth-audit.mjs or node unavailable"; docs_rc=2
    fi
    if [ "$docs_rc" = "1" ]; then
      echo "[auto-merge] #${number} skip: adds docs drift — ${title}"
      printf '%s\n' "$docs_out" | head -40
      echo "- 📄 #${number} would make its docs disagree with its code — see the PR comment — ${title}" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
      docs_head=$(printf '%s' "$pull_json" | jq -r '.head.sha // ""' 2>/dev/null || echo "")
      marker="<!-- docs-truth ${docs_head} -->"
      already=$(gh api "repos/${REPO}/issues/${number}/comments?per_page=100" --jq "[.[] | select(.body | contains(\"${marker}\"))] | length" 2>/dev/null || echo 0)
      if [ "${already:-0}" = "0" ] && [ -n "$docs_head" ]; then
        body=$(printf '%s\n\n%s\n\n```\n%s\n```\n\n%s\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_\n' \
          "${marker}" \
          "**Held by the docs gate.** This PR would leave a doc saying something the code no longer says. Fix each line below — correct the name, or say on that line that the thing is gone (\"removed\", \"retired\", \"there is no …\") — and the next sweep merges it." \
          "$(printf '%s\n' "$docs_out" | head -60)" \
          "Checker: \`bitbaum/fleet/scripts/ci/docs-truth-audit.mjs\` · run it locally with \`node docs-truth-audit.mjs --dir .\`")
        gh pr comment "$number" --repo "$REPO" --body "$body" >/dev/null 2>&1 \
          || echo "[auto-merge] #${number} could not comment the docs findings" >&2
      fi
      continue
    elif [ "$docs_rc" != "0" ]; then
      echo "[auto-merge] #${number} docs gate could not look (exit ${docs_rc}) — not holding the PR: $(printf '%s' "$docs_out" | tail -1)"
    fi
  fi

  # Shared artifacts roll out to the canary first. Missing evidence holds,
  # including network/API failures; never turn an unreadable result into approval.
  rollout_rc=0
  if [ -n "${PACKAGE_ROLLOUT_CMD:-}" ]; then
    rollout_out=$(${PACKAGE_ROLLOUT_CMD} "$REPO" "$number" 2>&1) || rollout_rc=$?
  else
    rollout_out=$(node "$SWEEP_DIR/package-rollout-gate.mjs" "$REPO" "$number" 2>&1) || rollout_rc=$?
  fi
  if [ "$rollout_rc" != "0" ]; then
    echo "[auto-merge] #${number} held by shared-package rollout gate (exit ${rollout_rc})"
    printf '%s\n' "$rollout_out"
    continue
  fi

  # Mergeability is computed lazily by GitHub and is invalidated every time the
  # base branch moves — so right after a merge (exactly when this workflow runs)
  # every PR reports UNKNOWN. Poll until GitHub has an answer instead of
  # treating "not computed yet" as "not mergeable"; otherwise the fast path can
  # never merge anything and the whole train falls back to the cron.
  mergeable=""
  state=""
  for attempt in 1 2 3 4 5 6; do
    fresh=$(gh pr view "$number" --repo "$REPO" --json mergeable,mergeStateStatus)
    mergeable=$(printf '%s' "$fresh" | jq -r '.mergeable')
    state=$(printf '%s' "$fresh" | jq -r '.mergeStateStatus')
    [ "$mergeable" != "UNKNOWN" ] && break
    echo "[auto-merge] #${number} mergeability not computed yet (attempt ${attempt}) — waiting"
    sleep 5
  done

  # A conflicted PR is not "not ready yet" — it is stuck, and nothing else will
  # unstick it. Skipping it quietly is how a PR sits DIRTY while the base moves
  # on: every sweep passes over it in silence and no signal ever reaches a
  # human. Say it loudly, and put it in the job summary where it is seen.
  if [ "$mergeable" = "CONFLICTING" ]; then
    echo "[auto-merge] #${number} CONFLICTS with ${BASE_BRANCH} and will never merge itself — ${title}" >&2
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
      echo "- ⚠️ #${number} conflicts with \`${BASE_BRANCH}\` and needs resolving — ${title}" >> "$GITHUB_STEP_SUMMARY"
    fi
    continue
  fi

  if [ "$mergeable" != "MERGEABLE" ]; then
    echo "[auto-merge] #${number} skip: not mergeable (${mergeable}/${state}) — ${title}"
    continue
  fi

  # Keep the branch current instead of merging a PR that was proven against an
  # older base. This is also how conflicts surface EARLY: a branch updated on
  # the sweep after the merge that broke it fails here, minutes later, rather
  # than hours later when someone finally looks. One update per sweep, for the
  # same reason only one PR is merged per sweep.
  if [ "$state" = "BEHIND" ]; then
    echo "[auto-merge] #${number} is behind ${BASE_BRANCH} — updating it before merging: ${title}"
    # Updating the PR head is a write, just like merging. A GITHUB_TOKEN update
    # produces a pull_request run that GitHub marks action_required without
    # creating jobs; the checks the sweep is waiting for never start. Use the
    # owner-scoped token when available so the refreshed head gets real CI.
    if [ -z "${MERGE_TOKEN:-}" ]; then
      echo "[auto-merge] #${number} needs the shared write token to refresh its branch and start CI — leaving it untouched" >&2
    elif GH_TOKEN="$MERGE_TOKEN" gh api -X PUT "repos/${REPO}/pulls/${number}/update-branch" --silent 2>/dev/null; then
      echo "[auto-merge] #${number} updated; its checks now run against current ${BASE_BRANCH}"
    else
      echo "[auto-merge] #${number} update-branch failed — leaving for the next sweep" >&2
    fi
    break
  fi

  # Red base: this PR merges only if it proves every failing job green.
  if [ -n "${base_red_jobs}" ]; then
    pr_green=$(printf '%s' "$pr" | jq -r '
      [ .statusCheckRollup[]?
        | select(((.conclusion // .state // "") | test("^(SUCCESS|NEUTRAL|SKIPPED)$")))
        | (.name // .context) ] | .[]')
    uncovered=""
    while IFS= read -r job; do
      [ -z "$job" ] && continue
      grep -Fxq "$job" <<<"$pr_green" || uncovered="${uncovered}${job}; "
    done <<INNER_EOF
${base_red_jobs}
INNER_EOF
    if [ -n "$uncovered" ]; then
      echo "[auto-merge] #${number} skip: ${BASE_BRANCH} is red on [${uncovered%; }] and this PR does not prove those green — ${title}"
      continue
    fi
    # GREEN ON A STALE BASE PROVES NOTHING ABOUT THE RED ONE. A PR's checks run
    # on the merge result GitHub computed when the PR's CI was triggered. With
    # no "require up to date" rule that state is never BEHIND, so a PR whose
    # last CI predates the commit that turned the base red still shows
    # verify=SUCCESS, and the carve-out read that as a repair. bitbaum/solon,
    # 2026-11-10: #491 turned main red at 10:16 UTC and the sweep then merged
    # seven unrelated PRs onto it as "repairs" (#493-#497, #500, #501), each
    # green on a base without #491, while every deploy stayed blocked.
    # So the PR's newest CI run must have been created AFTER the current base
    # tip was committed. (A run's pull_requests[].base.sha is the base as it is
    # NOW, not as it was then, so it cannot answer this; the times can.) If it
    # was not, refresh the branch so its CI runs on the red base, and judge it
    # on a later sweep.
    head_oid=$(printf '%s' "$pr" | jq -r '.headRefOid // empty')
    base_time=$(gh api "repos/${REPO}/commits/${base_sha}" --jq '.commit.committer.date' 2>/dev/null || true)
    proven_at=""
    if [ -n "$head_oid" ]; then
      proven_at=$(gh api "repos/${REPO}/actions/runs?head_sha=${head_oid}&event=pull_request&per_page=20" \
        --jq "[.workflow_runs[] | select(.path | endswith(\"/${CI_WORKFLOW}\"))] | sort_by(.created_at) | last | (.created_at // empty)" 2>/dev/null || true)
    fi
    if [ -z "$base_time" ] || [ -z "$proven_at" ] || [[ ! "$proven_at" > "$base_time" ]]; then
      echo "[auto-merge] #${number} is green on the failing jobs, but its CI (${proven_at:-unknown}) predates the red ${BASE_BRANCH} ${base_sha:0:8} (${base_time:-unknown}) — refreshing it so its checks run on the red base: ${title}"
      if [ -z "${MERGE_TOKEN:-}" ]; then
        echo "[auto-merge] #${number} needs the shared write token to refresh its branch — leaving it untouched" >&2
      elif GH_TOKEN="$MERGE_TOKEN" gh api -X PUT "repos/${REPO}/pulls/${number}/update-branch" --silent 2>/dev/null; then
        echo "[auto-merge] #${number} updated; it is judged on the red base on a later sweep"
      else
        echo "[auto-merge] #${number} update-branch failed — leaving for the next sweep" >&2
      fi
      break
    fi
    echo "[auto-merge] #${number} is green on every job ${BASE_BRANCH} fails — merging it to repair the base: ${title}" >&2
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
      echo "- 🔧 #${number} merged onto a red \`${BASE_BRANCH}\` because it passes every failing job — ${title}" >> "$GITHUB_STEP_SUMMARY"
    fi
  fi

  # A LOCKFILE IS MERGED AS TEXT. Two PRs that each change pnpm-lock.yaml can
  # each be green alone and merge, one after the other, into a lockfile that
  # is not YAML: bitbaum/kivvi, 2026-11-15, #289 then #290 left a duplicated
  # mapping key on main, every install failed in 12 seconds, the deploy failed,
  # and kivvi is the canary that six packages' rollouts wait on. With no
  # "require up to date" rule GitHub never reports such a PR as BEHIND, so the
  # green-base path above does not catch it. A PR that changes a lockfile must
  # have CI that ran after the current base tip landed; otherwise its branch is
  # refreshed so that CI runs on the merge it will actually make.
  lock_changes=$(gh api "repos/${REPO}/pulls/${number}/files?per_page=100" --paginate --jq '.[].filename' 2>/dev/null || echo "?unreadable")
  if [ "$lock_changes" = "?unreadable" ]; then
    echo "[auto-merge] #${number} skip: its changed files could not be read, so a lockfile change cannot be ruled out — ${title}"
    continue
  fi
  if grep -qE '(^|/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock)$' <<<"$lock_changes"; then
    lock_head=$(printf '%s' "$pr" | jq -r '.headRefOid // empty')
    lock_base_time=$(gh api "repos/${REPO}/commits/${base_sha}" --jq '.commit.committer.date' 2>/dev/null || true)
    lock_proven_at=""
    if [ -n "$lock_head" ]; then
      lock_proven_at=$(gh api "repos/${REPO}/actions/runs?head_sha=${lock_head}&event=pull_request&per_page=20" \
        --jq "[.workflow_runs[] | select(.path | endswith(\"/${CI_WORKFLOW}\"))] | sort_by(.created_at) | last | (.created_at // empty)" 2>/dev/null || true)
    fi
    if [ -z "$lock_proven_at" ] || [ -z "$lock_base_time" ] || [[ "$lock_proven_at" < "$lock_base_time" ]]; then
      echo "[auto-merge] #${number} changes a lockfile and its CI (${lock_proven_at:-unknown}) predates ${BASE_BRANCH} ${base_sha:0:8} (${lock_base_time:-unknown}) — refreshing it so CI checks the merged lockfile: ${title}"
      if [ -z "${MERGE_TOKEN:-}" ]; then
        echo "[auto-merge] #${number} needs the shared write token to refresh its branch — leaving it untouched" >&2
      elif GH_TOKEN="$MERGE_TOKEN" gh api -X PUT "repos/${REPO}/pulls/${number}/update-branch" --silent 2>/dev/null; then
        echo "[auto-merge] #${number} refreshed; it merges once CI passes on the new head"
      else
        echo "[auto-merge] #${number} update-branch failed — leaving for the next sweep" >&2
      fi
      continue
    fi
  fi

  echo "[auto-merge] #${number} green and ready — merging: ${title}"
  if [ -n "$REARM_IF_FILES" ] && [ -n "$REARM_IF_WORKFLOWS" ]; then
    changed_files=$(gh api "repos/${REPO}/pulls/${number}/files?per_page=100" \
      --paginate \
      --jq '.[].filename' 2>/dev/null || true)
    for changed_path in $REARM_IF_FILES; do
      if grep -Fxq "$changed_path" <<<"$changed_files"; then
        conditional_rearm_workflows="$REARM_IF_WORKFLOWS"
        break
      fi
    done
  fi
  # Keep the owner-scoped token out of the sweep's many reads: those belong to
  # the repository's own GITHUB_TOKEN and its separate API quota. Use the
  # optional merge token for this one write only. This preserves push-triggered
  # workflow_run events and permission to merge workflow-file changes.
  if [ -n "${MERGE_TOKEN:-}" ]; then
    if merge_result=$(GH_TOKEN="$MERGE_TOKEN" gh pr merge "$number" --repo "$REPO" --squash --delete-branch 2>&1); then
      merge_status=0
    else
      merge_status=$?
    fi
    printf '%s\n' "$merge_result"
  else
    merge_status=0
    gh pr merge "$number" --repo "$REPO" --squash --delete-branch || merge_status=$?
  fi
  if [ "$merge_status" -eq 0 ]; then
    merged_any=1
    echo "[auto-merge] #${number} merged"
    # One car per sweep: let CI verify this on the base before the next couples.
    break
  else
    # Losing a race (someone merged first, or the base moved underneath) is
    # normal; the next sweep re-evaluates from fresh state.
    echo "[auto-merge] #${number} merge failed — leaving for the next sweep" >&2
  fi
done

if [ "$merged_any" -eq 1 ]; then
  # A merge made with a PAT already triggers the push workflows; only a
  # GITHUB_TOKEN merge is silent. Dispatching CI on top of a push-triggered
  # run put two runs on the same ref, and the workflow's concurrency group
  # cancelled one — under a burst of merges on loki (2026-09-10, five
  # merges in twenty minutes) main's CI cancelled itself over and over and
  # nothing deployed for half an hour. Re-arm only when no run for the new
  # tip exists.
  #
  # ...and LOOK FOR IT FOR A WHILE before concluding there is none. The check
  # used to run once, seconds after the merge, before GitHub had registered the
  # push-triggered run — so it found nothing, dispatched a second run, and the
  # concurrency group cancelled the first. On orangecat that happened on 28 of
  # 45 merges (2026-10-02..07): a cancelled run per merge, and the bare deploy
  # reconcilers then read "no green CI for the tip" and left a red CD run.
  # A GITHUB_TOKEN merge still gets its re-arm, just REARM_WAIT_SECONDS later.
  tip=$(gh api "repos/${REPO}/commits/${BASE_BRANCH}" --jq '.sha' 2>/dev/null || true)
  rearm_poll="${REARM_POLL_SECONDS:-5}"
  # How many times to look: one now, then one per poll across the wait.
  rearm_looks=$(( ${REARM_WAIT_SECONDS:-45} / (rearm_poll > 0 ? rearm_poll : 1) + 1 ))
  rearm_workflows="$REARM_WORKFLOWS"
  for wf in $conditional_rearm_workflows; do
    case " $rearm_workflows " in
      *" $wf "*) ;;
      *) rearm_workflows="$rearm_workflows $wf" ;;
    esac
  done
  for wf in $rearm_workflows; do
    seen=0
    look=0
    while [ -n "$tip" ] && [ "$look" -lt "$rearm_looks" ]; do
      look=$((look + 1))
      # No --branch: see base_runs_json above.
      if gh run list --repo "$REPO" --workflow "$wf" --limit 30 \
           --json headSha,headBranch --jq ".[] | select(.headBranch == \"${BASE_BRANCH}\") | .headSha" 2>/dev/null | grep -qx "$tip"; then
        seen=1
        break
      fi
      [ "$look" -lt "$rearm_looks" ] && sleep "$rearm_poll"
    done
    if [ "$seen" -eq 1 ]; then
      echo "[auto-merge] ${wf} already running for ${tip:0:8} (push-triggered) — no re-arm needed"
      continue
    fi
    echo "[auto-merge] re-arming ${wf} on ${BASE_BRANCH}"
    gh workflow run "$wf" --repo "$REPO" --ref "$BASE_BRANCH" \
      || echo "[auto-merge] could not dispatch ${wf} — is workflow_dispatch declared?" >&2
  done
else
  echo "[auto-merge] nothing merged; no re-arm needed"
fi
