# GitHub delivery stall — investigation and proposed repairs

Investigated 2026-11-16. This records evidence and a proposed implementation
sequence, not a claim that the repairs are implemented. The connected-workspace
correction remains in [Loki PR #1740](https://github.com/bitbaum/loki/pull/1740).

## What is established

- [Sweep run 43747386481](https://github.com/bitbaum/loki/actions/runs/43747386481)
  failed on 2026-11-15 with an installation API rate-limit HTTP 403.
- The original execution of [sweep run 43754844782](https://github.com/bitbaum/loki/actions/runs/43754844782)
  aborted with `GraphQL: Could not resolve to a Repository with the name
  'bitbaum/loki'`. Earlier PRs were processed; later ones were not reached.
  The log does not establish whether that lookup failure was authorization,
  quota-related, transient, or another provider problem. It predates #1740 and
  must not be presented as the cause of that PR's missing CI.
- #1740 and [Fleet PR #565](https://github.com/bitbaum/fleet/pull/565) remain
  open without CI checks. An exact-head Actions query for
  `e60ad5899eb8cf29246753f104686886d88881c2` returned zero workflow runs.
  Queued third-party check suites are not GitHub Actions CI runs.
- Dispatching #1740's existing CI workflow still returns HTTP 500 on
  2026-11-16. Both the CLI's 2022 API version and an explicit documented
  `2026-03-10` request failed. The latter response reported 14,996 of 15,000
  core requests remaining. Today's dispatch failure is not explained by
  exhaustion of that caller's reported core quota.
- Diagnostic request IDs for GitHub support: `FBAE:B2EB3:1744CC5A:2353809A:6AFAC0F6`
  at 08:38:22 UTC and `E2EA:298E61:17D2951F:2423BE0C:6AFAC1CF` at 08:42:08 UTC
  on 2026-11-16. No credentials belong in a support packet.
- The bounded close/reopen attempt did not create CI. The accepted retry of
  sweep 43754844782 remained queued overnight; accepted is not executed.
- The production health endpoint still reports `626290a9`, preceding the
  correction. Local verification of the correction passed, but that does not
  satisfy GitHub CI or prove production behavior.
- Another branch's [CI run 43753888205](https://github.com/bitbaum/loki/actions/runs/43753888205)
  really failed `widget-kit-browser.ts`. A transport recovery policy must not
  reinterpret genuine failed acceptance checks as infrastructure noise.

No GitHub-wide outage, leaked credential, expired fleet token, or specific
cause of the missing PR events has been established by this investigation.

## Browser follow-up: check account status before implementing recovery

A subsequent browser investigation found that the Bitbaum organization page
and Loki Actions page return genuine GitHub 404 pages to a signed-out browser,
while the authenticated API still identifies Loki and Fleet as public,
non-disabled repositories. A control public repository loaded normally.
Cached search results are not evidence that those pages remain visible today.
This adds an account/organization availability problem to the investigation;
it is not adequately explained by a test failure in the map PR.

[GitHub's account-controlled Actions disablement documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)
explains that some disabled states require GitHub Support review and are not
repaired by changing repository settings. The observed combination warrants
checking organization restrictions before building more retry automation.
The current integration cannot read organization Actions settings or billing;
no specific enforcement flag or billing lock has been confirmed.

GitHub's public incident history describes earlier November Actions outages,
and its troubleshooting documentation describes abnormal stuck runs. Those
are useful diagnoses to check, not proof that an earlier outage caused this
organization's current failure. Private account notices are not copied into
this public record. First resolve the account-status question; the Fleet
hardening below remains a subsequent resilience proposal.

## The repair belongs in Fleet

The shared merge policy is `scripts/ci/auto-merge-sweep.sh`, called through
`.github/workflows/auto-merge-sweep.yml`. Its missing-checks branch skips the
PR and adds a summary warning after two hours; it does not start CI. Several
per-PR GitHub reads are unguarded under `set -euo pipefail`, allowing an API
failure to end the batch. Preserve fail-closed merge decisions while making
transport failures explicit and recoverable.

The existing `scripts/ci/deploy-reconciler.mjs` handles a later stage: main
is stale and needs a green checked revision deployed. It cannot repair an
unmerged PR with no CI. `scripts/ci/sweep-wake.mjs` primarily selects green
dependency PRs and treats queued/running sweeps as active without an age check.
It is not coverage for arbitrary PRs that never received a CI run.

The independent clock already exists in `scripts/hetzner/`: the
`fleet-reconciler.timer` and service run `deploy-reconciler-tick.sh`. The tick
retries dispatch three times and fails on rejection, but returns success on
acceptance without checking that GitHub executed the workflow. Extend this
producer; do not create competing clocks or a second merge authority.
Its current installed state was not verified: SSH was unavailable here.

## Proposed implementation order

1. **Reconcile PR delivery before deployment.** After a short grace period,
   an eligible PR with no CI must become an explicit missing-CI incident and
   receive a bounded attempt to start its configured workflow. Distinguish
   missing, approval-required, queued, running, failed and unreadable states.
   Never substitute local test results for the required GitHub verdict.
   Limit automatic repair to eligible trusted refs/workflows; an external or
   approval-required change retains its existing approval boundary. Do not
   dispatch a privileged workflow supplied by an untrusted PR head.
2. **Use one tested GitHub interaction policy.** Retry transport/5xx failures
   with bounded exponential backoff and jitter; honor rate-limit reset and
   retry headers; stop retrying authentication/permission failures blindly.
   Retain request IDs, workflow identity, head SHA, action and retry time.
   Cache/batch reads, preserving the existing separation of repository reads
   from privileged merge writes. Do not move all polling onto FLEET_PAT.
   A candidate-specific lookup failure must not starve other candidates; a
   repository-wide failure must visibly degrade that repo rather than turn
   missing evidence into an empty/green result.
3. **Track accepted → started → completed.** Associate recovery with the
   exact repository, PR head and workflow; deduplicate concurrent attempts
   and recheck the head before acting. The current documented dispatch API
   returns a run ID and URLs. Use that receipt, then verify progress and the
   exact checked SHA. Acknowledgment alone is not recovery. Suggested initial
   alarms: no CI after five minutes, queued without a start after fifteen;
   tune against observed normal durations before enforcing cancellation.
4. **Make the independent clock observe progress.** Extend the existing box
   timer to check the last successful reconciliation and delivery stage ages,
   not merely its own successful dispatch. Surface one deduplicated incident
   through existing Loki/host monitoring, including its next safe action.
   Do not depend solely on another GitHub workflow to notice GitHub is stuck.
5. **Prove recovery, then roll it out.** Extend Fleet's existing fake-GitHub
   regression tests for missing CI, approval requirements, accepted-but-never-
   started runs, quota exhaustion, HTTP 500, a failed lookup partway through a
   batch, duplicate controllers, changed PR heads and real failed tests.
   Pilot in Loki, then Bitbaum's publishing path, then OrangeCat and client
   repositories. Preserve branch protection and shared-package canary gates.

Prefer scoped, short-lived GitHub App credentials for durable fleet automation
where supported; audit actual capabilities and renewal before replacing the
existing token arrangement. No token rotation or permission expansion was
performed or shown necessary by this investigation.

## Product consequences

[Bitbaum's current website contract](https://github.com/bitbaum/bitbaum/blob/main/README.md) describes the studio, reviewed project readiness and
shared packages, and routes self-serve builders into Loki. Reliable delivery is
part of that journey, not an internal convenience. Keep public editorial
readiness distinct from a process being served or CI being green.

Loki should render a delivery view derived from GitHub checks, merge state,
deployment receipts and the served revision, with a small attempt journal for
recovery. Do not introduce a competing writer to orchestration status. Humans
and agents should receive the same stage, blocked reason and next safe action.
The connected-workspace map can link to that evidence; it cannot manufacture it.

OrangeCat owns identity, value and settlement. Recovery must preserve its
authorization and consequential-change gates. An infrastructure outage is not
permission to weaken verification or approve an authentication, payment or
migration change. Existing source ownership and client boundaries remain intact.

Acceptance for the repairs: injected failures either recover within the agreed
budget or create a visible owned incident; unrelated eligible work can proceed;
failed or stale checks cannot permit a merge; and a release is reported as
verified only after the expected deployed revision and relevant user journey
have been observed. Measure time to CI, time to deployment, recovery time and
human interventions, rather than counting commits as successful outcomes.

## Source qualifications and resume

[GitHub's current trigger documentation](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-when-your-workflow-runs/triggering-a-workflow)
now states that GITHUB_TOKEN-created PR opened/synchronize/reopened events can
create approval-required runs; workflow_dispatch/repository_dispatch are also
exceptions to suppression. Older blanket comments about token-created PR
events must not be used as a proven diagnosis. No Actions approval-required
run for #1740 was found here.

[The current workflow dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
documents Actions write permission and a 200 response containing run identity.
Explicitly selecting the current API version did not resolve this incident.

The canonical repositories and public map identify Bitbaum at
bitbaum.orangecat.ch and OrangeCat at orangecat.ch. The supplied bitbound.app
currently describes a BitBound games/web/cloud studio. Whether it is a new
name/domain for this ecosystem remains a clarification, not an inferred fact.

Next: establish provider-side evidence for the dispatch failure using the
request IDs; check the existing timer's actual installation and execution;
implement the tested PR-stage recovery in Fleet. Then resume CI and ordinary
fleet merge/deploy for #1740 and perform its saved production acceptance flow.
The infrastructure repairs above remain proposals, not completed work.
