# Shared package promotion

## What makes the others wait (since 2026-12-25)

`scripts/ci/currency-reconciler.mjs` offers the trial products (the canaries in
`registers/package-rollouts.json`) the newest release, and every other product
the newest version that **all** trial products of that package already run on
their default branch. A version gets there only through a green pull request.
The run prints what waits: `Waiting for its trial products: …`.

- Releases that keep coming do not stop the others: they get the tried version.
- A product that is already ahead stays where it is.
- A trial product that cannot take a release holds it back for everybody. Its
  open pull request is the place to look, the issue "Package updates that
  need a person" in this repository names it, and the owner is told on the
  phone (below).
- In a hurry (a security fix): raise the version by hand in that product.

The same workflow finishes the pull requests it opens
(`scripts/ci/currency-settle.mjs`): it merges its own when every check is green
and GitHub calls it clean, arms GitHub's auto-merge where a required check is
still running, replaces a conflicting one, and names a red, blocked or held one
in that issue. It never merges a draft, a pull request with a hold label, or
one a person pushed a commit to.

A repository that commits something built from the packages (bitbaum's
`site/dist` bundles) declares a script named `after-floor-bump` in its
`package.json`. The update job runs it after the install and before the commit
(`scripts/ci/after-floor-bump.mjs`), so the pull request arrives with the
bundle rebuilt and is still that job's one commit.

A package carried as a file (`file:vendor/bitbaum-sitekit-0.16.0.tgz`) is never
rewritten. When npm has a newer version, the run summary and the same issue
name it.

Private repositories are not read: the workflow's logs are public.

## Who is told (since 2026-12-31)

The issue alone told nobody. Substrata's pull request was red from 29 to 31
December 2026; Substrata tries seven packages first, so for three days no
product got a new version of those, the issue said so, and nobody read it.

The finish job now hands the issue to `scripts/ci/owner-alert.mjs` (SHARED.md,
"Telling the owner"), which also messages the owner's phone. The issue lists
everything, at once. The phone hears little:

- Only what is still stuck at the end of **two runs in a row**. A refusal that
  is gone by the next run stays in the issue.
- **Once** for each stuck thing. One fewer stuck is not a message.
- One message, one line each, at most five lines and "and N more", in plain
  words: which product, for how many days (since its pull request was opened),
  why, and what waits on it. For a trial product that is the number of shared
  packages every other product waits for, counted from
  `registers/package-rollouts.json`: "Substrata cannot take package updates
  for 2 days: a check fails. 7 shared packages wait on it for every product."
- One button, which opens the issue.

The AI plans and prices every product shows (`scripts/ci/ai-offers-age.mjs`,
the `prices` job of the same workflow) are one more line of the same issue and
the same message, by the same rule: "The list of AI model prices was last read
47 days ago." That job is red only when it could not look.

Without the Telegram secrets the issue is still written, the run summary says
"nobody was told: …" and the run is red, so the next run sends it. A dry run
(`go=false`) writes nothing and tells nobody.

Not covered yet, and each is a red run that tells nobody: an update job that
fails before it opens a pull request (a product whose install is broken), and
a run that breaks before its finish job has read the pull requests.

## What this does not prove

That is the whole gate: a release reaches the other products after every trial
product has merged it through its own green checks. Nothing checks that the
trial product was deployed with it, that it is healthy afterwards, or that a
browser drew its pages. A product's own required checks are what stand between
a release and its default branch, so a journey that matters belongs in those
checks.

Until 2026-12-28 this page described a second gate, since removed: the
release deployed on the trial product, CI and a browser smoke run green on
that exact commit, a live receipt, an observation period. It ran in the merge
sweep, which has been off since 23 December, and the browser smoke workflow
has been off on the trial product since 15 November. So nothing called it, and
it held every pull request it was asked about. It was removed together with
its settings in the register (the observation hours, the deployment workflows
and receipts, the per-product and per-package check lists), rather than left
as a rule nobody could keep. If deploy proof is wanted again, it is built into
`scripts/ci/currency-settle.mjs`, where merges happen.

Changing a package does not mutate a running consumer. Keep immutable releases,
committed lockfiles and consumer-specific CI. A green package suite is necessary
but cannot establish that auth, CSS, navigation and real workflows still work in
an app.

## Withdrawing a release

Add the version (for a Git release, the exact locked artifact) to
`blocked[package]` in `registers/package-rollouts.json`. The reconciler then
offers it to nobody, trial products included, and prints
`Withdrawn, offered to nobody: …`. Fix the package with a regression test and
release a new version; do not move a published tag. Revert the affected
consumer's dependency and lockfile pull request to its previous artifact and
redeploy with its own deployment workflow. Verify public routes and the
affected journey. Database migrations need a separate compatibility and
recovery plan; never automatically undo data.

New bugs become regression tests in the owning package and the affected
consumer. UI packages need phone/desktop, keyboard, auth-state and theme
checks; auth needs database-backed session and authorization tests.

`scripts/ci/package-canary-audit.mjs` verifies that every configured canary
declares its package and has an import/runtime binding in its package plan.
The scheduled `package-canaries.yml` workflow repeats that check against current
default branches. This validates configuration, not deployed journey health.
`bootstrapPr` in the register is that audit's pointer to the pull request that
first bound a trial product to its package; it permits nothing.

The currency reconciler also follows registered immutable Git dependencies.
Published packages move to their canonical npm identity (preserving aliases).
Otherwise only stable Git tags with a matching package version and successful
CI on that exact commit are eligible; installed newer commits are never
downgraded to older tags. `templates/package` supplies `git-release.yml`, which
tags verified stable versions even before npm bootstrap. The template sync
offers missing release files to every registered package, not just newly
extracted packages. Existing files remain owned by their repositories.

## Released but not on npm

`scripts/ci/npm-publish-lag-audit.mjs` runs every three hours
(`.github/workflows/npm-publish-lag.yml`). A registered npm package whose
version on `main` is newer than npm's `latest` for more than two hours is a
finding: it opens or updates one issue in this repository, "npm releases behind
GitHub", with the npm Trusted Publisher link and the exact values to enter, and
closes it when npm catches up. That form needs the npm account's own 2FA, so it
is the one step an agent cannot take; the issue makes it a two-minute task
instead of a red run in a package's Actions tab that nobody reads.

## Account lifecycle evidence

`.github/workflows/shared-auth-journey.yml` builds the consuming app without auth
secrets, applies its committed migrations to an isolated PostgreSQL database,
then starts the production server with synthetic credentials. Consumers provide
`migrate-command`, `sign-in-path`, and `account-path` through a job in their
`browser-smoke.yml`. The driver captures mail locally through the app's real
adapter; it does not send external mail.

The journey checks registration and role escalation protection, verification,
reset response parity for unknown addresses, return paths, token removal from
browser history, password reset and token reuse, session revocation, old and new
passwords, and browser login into the server-rendered account page. It captures
light and dark reset forms at 320, 390, and 1280 pixels and rejects horizontal
overflow. Building without auth secrets is intentional: it catches session pages
incorrectly cached as signed-out redirects. Logs and screenshots contain synthetic
users; mail bodies and recovery tokens remain in memory.

This journey covers the shared email/password runtime. Apps with Supabase,
organizations, or different account routes require equivalent adapter-specific
journeys; installing a package does not establish adoption.

The existing Loki [self-host deployment workflow](https://github.com/bitbaum/loki/blob/main/.github/workflows/selfhost-deploy.yml)
uses atomic releases and includes health-check and page-regression rollback.
Those checks do not establish correctness of every authenticated or domain flow;
keep those in the consumer test suite.

## Generated release registry coverage

The shared registry producer discovers every tracked project `package.json`
from each repository tree, including workspaces, examples and starters. Generated
build output and fixture directories are excluded. Truncated trees, malformed
manifests and unavailable APIs prevent publication of a partial registry.

The `adopters` field counts dependency declarations, including development,
workspace, example and starter declarations; it does not prove runtime use or
deployment. Canary bindings and browser journeys supply separate evidence.

Public `registers/packages.json` contains public, active, non-fork repositories.
Use `--include-private` only for a local internal audit; it cannot be combined
with `--emit`, so private adopter names cannot enter the public site.

Release recommendations compare stable npm artifacts with immutable Git tags
that match the package version and passed exact-commit CI. A newer verified Git
release can win over lagging npm; equal versions prefer npm. The record includes
the chosen source and immutable Git commit where applicable. Old consumer pins
and unpublished repository versions never establish the current target.

## Live artifact receipts

`scripts/ci/release-receipt.mjs` records the clean checked-out commit, the selected
lockfile digest, and the canonical locked/installed first-party package versions.
It refuses a dirty or untracked source tree, missing installed packages,
unverified workspace links, mutable branch references, unsupported locks and
mismatched npm versions. It uses the actual Git checkout rather than the
workflow run's label.

A pnpm `workspace:` dependency locked to `link:` may be attested as the owning
repository's immutable Git commit. The CLI checks that the installed package's
real filesystem target is inside the clean checkout, its manifest is tracked,
and its name/version and source path match the locked link. A version number
alone cannot identify a local package. External links, wrong targets and dirty
workspace source still fail; no raw local path is published.

The deployment integration writes the result into the staged public directory
as `/.well-known/fleet-release.json`. It contains no environment, user data,
local paths or unrelated dependency inventory. Public output requires `--public`;
the caller must establish repository visibility before passing that flag.
Private inventory stays internal. pnpm importers and npm v2/v3 project locks
are read by `scripts/ci/locked-dependencies.mjs`, as in the reconciler.

Nothing reads a served receipt before a merge today (see "What this does not
prove").

## Obsolete AccountKit downgrade proposals

Dependabot proposed replacing deployed AccountKit 0.6.3 with 0.2.1 in Heidi
#218 and Solon #304. That artifact lacks the current account runtime and recovery
exports. Both proposals were closed; the obsolete commit and npm version are
in `blocked`, so the reconciler never offers them. Dependabot does not read
that list: a proposal from it is stopped by the product's own checks or by a
person.

## Release freshness

The package template's `release-notify.yml` listens to successful release,
publish and CI completions. It requests reconciliation only for a stable tagged
commit with successful exact-commit CI; it never executes workflow artifacts or
pull-request code. Fleet then independently resolves available releases rather
than trusting the notification's version claim. The same event starts consumer
currency planning and the serialized shared inventory refresh, which dispatches
Bitbaum with the exact changed registry commit. Scheduled reconciliation remains
the fallback when a publisher notification fails. Template synchronization adds
this missing workflow to existing packages through their normal checked PRs.

A version bump merged by pull request is tagged by `git-release.yml` a few
seconds after CI completes, so the CI-time notice finds no tag and stands
down, and Publish cannot repeat it (a run started by `GITHUB_TOKEN` chains no
further). `release-notify-tagged.yml` asks again when the tag workflow
completes. Its step is `release-notify.yml`'s, held equal by
`scripts/packages/test-release-notify.mjs`. Until 13 Nov 2026 every ai-kit
release reached consumers only on the six-hourly schedule.

## More than one trial product

A package policy may add `additionalCanaries`, each with its own `canary`. A
release is tried only when every one of them runs it on its default branch
(`triedVersions` in `scripts/ci/canary-currency-plan.mjs`), so an embedded page
supplements a workspace representative and does not replace it. The canary
binding audit inspects each.

The reusable account lifecycle accepts `integration-check-script`, an optional
product-owned `.mjs` exporting `run({page, base, userId})`. It runs once after
verification of a synthetic account on the local production build; all existing
account lifecycle assertions still run. The check receives an authenticated
browser, not customer credentials. Missing/invalid scripts and failed assertions
fail the workflow. Product tests may intercept model routes with synthetic data
while exercising their actual page, components, styles and scrolling layout.

## Avoiding cross-canary dependency cycles

A trial product gets all its updates in one pull request: the newest release of
the packages it tries, and of every other package the version that was tried.
So two trial products never wait on each other's untried release. Until
2026-12-25 its other updates were deferred until its own packages were current,
which for a package released several times a day was never.

## Content sites
### Content sites

A site with no accounts, database or journeys of its own can still be drawn
in a real browser: tokens and faces change how it looks. Its
`browser-smoke.yml` calls
`.github/workflows/static-browser-smoke.yml`, which builds the site, serves the
production build, draws each listed path in Chromium at 320, 390 and 1280px
(`scripts/test/static-browser-smoke.mjs`) and fails on an error status or any
request to Google Fonts. Overflow is reported as a warning. Screenshots are
kept as the `browser-smoke` artifact. It counts for a package update only
where the product made it a required check.
