# Building on a bitbaum project

For a builder invited to work on one project: a client's, or one of
bitbaum's own. What applies to you, in the order you meet it. Where a fact
already has a home, this links to it rather than restating it.

## 1. You are invited to one project

Joining bitbaum is not an organisation membership. You get a builder profile
in Loki, and a project owner invites you to their project
(`loki: docs/architecture/builders-and-booking.md`). On GitHub you become a
collaborator on that project's repository and on nothing else. A client's
project may live in the client's own GitHub account; it is theirs, and they
can remove your access at any time.

## 2. You build on your own runner

Projects are built by agents on the builder's own Fleet Runner, not on
bitbaum's cloud builder, and builders' projects are not deployed onto the
studio's server (`loki: docs/architecture/multitenancy-execution-plan.md`).

## 3. The rules in the repository are the rules

Every repository's `AGENTS.md` starts with the org rules block
(`templates/agent-rules.md`): use the `@bitbaum/*` packages, keep the
experience in the package, one shape per kind, nothing made up. Read it once;
it is short. The shared packages and what each owns are in `SHARED.md`.

## 4. Your pull request is reviewed

The merge sweep merges a pull request when its CI is green. Yours also needs:

- **A sign-off on every commit** (`git commit -s`): it certifies the Developer
  Certificate of Origin. The terms are in `bitbaum/.github` `CONTRIBUTING.md`.
- **An approving review on its latest commit** from the project's owner (a
  client with admin rights on their repository) or a bitbaum maintainer.
  With roles switched on (the organisation variable `FLEET_TRUSTED_AUTHORS`),
  another builder's approval does not count, and neither does your own
  (`scripts/ci/auto-merge-sweep.sh`, "roles").

Changes to `.github/workflows/` always wait for that review: a workflow runs
with the repository's secrets.

## 5. Payment

Bookings and payment go through OrangeCat. bitbaum takes no cut
(`loki: docs/architecture/builders-and-booking.md`, "Decisions taken").
