# Prepared 2026-11-15/16 while GitHub had the bitbaum organization hidden (not for merge)

Patches per repository, named NNN-<branch>--<subject>. Each patch applies with
`git am --3way` in the repository it sits under. Two ways to use them:

* As separate pull requests: apply ONE patch (and, where it says `stacked`,
  the patch it stacks on) to a fresh branch from main, push, open a PR.
* Everything at once: apply a repository's patches in file-name order.

Stacks inside fleet (the later one edits what the earlier one edits):
  prep/daily-package-train  ->  prep/fleet-app-token
  prep/sweep-lockfile-freshness  ->  prep/sweep-roles
and in loki:
  prep/deploy-gate-oidc  ->  prep/without-github
Everything else is independent.

Release order across repositories:
  1. sitekit feat/nav-bar-layout (2 patches) and chatkit fix/broken-words-skip-hidden: merge, release.
  2. heidi prep/heidi-sitekit-header (2 patches): bump to those releases, merge.
  3. fleet prep/experience-audit-kebab-chrome LAST (heidi and Solon set localChrome to match it).
  4. loki and solon patches are independent.
Context and decisions: the plan page "The bitbaum Plan".
