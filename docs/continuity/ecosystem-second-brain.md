# Continue the ecosystem and second-brain work

This is the cross-agent continuation record. Read the current remote version,
then [AGENTS.md](../../AGENTS.md), [SHARED.md](../../SHARED.md) and the active
application's instructions. The
[repository completion procedure](../repository-completion.md) governs stage
evidence and safe handoff. Credentials, raw page source, private customer
material and full chat transcripts do not belong in this public record.

## Objective and user direction

The owner wants development to continue easily across Claude, Codex, Grok and
Antigravity when a context window ends. Document work as it happens. Build an
attractive, understandable map of products, capabilities, related/client work,
agents and shared components, usable by both people and agents. Preserve the
broad company-memory and commercial programme; do not reduce it to a graph or
an orchestration repair alone.

## Current ownership and scope

The owner accepted starting the working map in Loki on 2026-11-15, then
clarified: focus on the map, make it understandable to humans and agents,
beautiful, interactive, fun and suitable for extraction into a shared package.
The mention of WhatsApp was withdrawn. Public investor views must remain a
separate published projection, not a filter over private memory sent to a
browser.

The implementation owner for this slice is Codex; check its PR before another
agent edits the same files. The active application is `bitbaum/loki`, branch
`feat/knowledge-map`, initial
implementation commit `36c9bc60`. Read the saved
[application checkpoint](https://github.com/bitbaum/loki/blob/c3709a8e22f7a2fca6f9dde170c47b9d119fe1cd/docs/handoffs/2026-11-15-knowledge-map.md)
for changed files, scope, checks and remaining acceptance criteria. Its
[architecture note](https://github.com/bitbaum/loki/blob/c3709a8e22f7a2fca6f9dde170c47b9d119fe1cd/docs/architecture/knowledge-map.md)
defines the model, adapters, ownership boundary, exports and package extraction
condition. The existing Memory page is the first product surface; the earlier
HTML concept remains historical design material.

[Map PR #1735](https://github.com/bitbaum/loki/pull/1735) merged as
`85192684`; PR and merged-main CI passed. The app and bridge built in Deploy
run `43733398548`, but both the first attempt and one bounded retry stopped at
the repository-visibility API lookup because its installation quota was
exhausted, before shipping.

The active prerequisite is
[Loki PR #1737](https://github.com/bitbaum/loki/pull/1737), branch
`fix/receipt-visibility-from-event`, commit `c3709a8e`. It reuses the existing
visibility resolver and prefers matching, typed GitHub event metadata while
preserving API fallback and rejection of unknown scope. Focused regression and
normal push ops gates passed; full verification is running. The saved
application checkpoint now includes this prerequisite and the resume steps.
Check the live commit rather than treating the merged map as already deployed.
No authenticated production journey is claimed; this sandbox has no Loki
session/private PIN configured.

Check the current PR and deployed revision before assuming the feature is live.
No concurrent orchestration edits are authorized by this record. The outcome
benchmark and orchestration repairs retain their separate application scope.

## Programme carried forward

Two workstreams remain in scope:

1. Trustworthy execution: honest capped outcomes; runner-captured verification;
   repeated-gap exit/reset rules; consequence-based shipping gates; executable
   evaluations including deliberately weakened controls.
2. Context and commercial usefulness: authoritative company memory; a real
   customer workflow; acceptance, cost and human-effort measurement; reusable
   skills/triggers; lessons converted into constraints at their owning layer.

Isenberg's pasted post, Garry Tan's evaluation repository and the m4lkxx article
were reviewed in the preceding work. Buzz and Goose were subsequently reviewed
at documentation level. External skill packs have not each been audited;
runtime adoption and comparative performance remain unproven.

## Completed evidence and known limitations

[Loki PR #1721](https://github.com/bitbaum/loki/pull/1721) merged as
`e599c83fde2bdc3dd93a3f978b9345476a9193f5`. It added 50 regression-derived
development scenarios and an offline outcome ledger. Its normal local push
checks passed 637 unit-test files and 130 home/runtime checks. These are
software checks, not 50 executed agent jobs or a production benchmark result.
Deliberately broken replay fixtures and baseline/candidate runs remain open.

The observed Loki completion gaps are documented in
[its handoff](https://github.com/bitbaum/loki/blob/main/docs/handoffs/2026-11-14-outcome-benchmark.md):
nonblank handoff fields are not execution proof, the model judge was removed,
and an unmet capped goal can retain a success close. Repeated failure counting
does not establish repeated-gap equality. These repairs were discussed but are
not implemented by this documentation change.

No current revenue figure was established. The July document describes July.
No automatic commercial outreach, payments or new model runs were performed.

## Source reconciliation from this session

The public fleet map/register and the relevant repository READMEs were opened.
The repositories matching the spoken names appear to be `causius` and
`diplodoctor`; resolve names through the producers before changing an alias.
The register returned linked public profiles for some products and missing
links for others. A repository README and the current register can differ, so
keep provenance and freshness rather than copying either into a new catalog.

The public map is not the owner's complete private brain. Private tasks,
calendar records, legal/health cases and agent work need scoped authenticated
providers. Hosting is not evidence that a product is a client or a child of
another product. Follow the producers in AGENTS.md for current facts.

## Handoff contract for subsequent changes

Update this record or its linked application checkpoint after each meaningful
stage, before a long check and before switching agents. Record:

- User objective and accepted decisions, separately from proposals.
- One active implementation owner, repository, branch and current commit.
- Changed files and uncommitted work, plus where it is safely published.
- Checks actually run, their results and evidence references.
- PR, merge, deployed revision and exercised journey as separate stages.
- Blockers and exact remaining acceptance criteria.
- One concrete next command or action.

Use the existing merge sweep. Do not hand-merge, rewrite published history,
invent a verification result or equate a successful agent turn with deployment.
Check for current work before editing the same files as another agent. An agent
switch should transfer this record and the relevant source links, not require
the owner to paste a whole conversation.

## Next actions

[Fleet PR #542](https://github.com/bitbaum/fleet/pull/542) merged as
`7fffc1595318037b6bfb00067523f2e1c67b2bdf`. Its shared documentation and dated
interactive concept are published; that documentation batch is closed. The
visual preview remains a concept, not an application deployment.

[Fleet PR #543](https://github.com/bitbaum/fleet/pull/543) published the placement
recommendation. The owner subsequently authorized implementation in Loki.
Bitbaum and OrangeCat remain consumers of appropriate projections while owning
their existing records and experiences. This decision does not publish private
client or personal memory.

The application checkpoint now owns implementation and verification status.
Follow its PR through the fleet sweep and deployment, then exercise the actual
authenticated Memory page. Local fixture rendering and a green PR are separate
from an authenticated production journey. Investor/public projection, calendar
and commitment adapters, and distributed graph storage remain subsequent
slices, not completed features. Extract the reusable map experience before a
second product consumes it; do not copy the Loki renderer into another app.

The broader programme above remains active. This first map slice does not close
the industry-practice audit, outcome measurement or orchestration repairs.
