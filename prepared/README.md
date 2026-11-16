# Prepared 2026-11-15/16 while GitHub had the bitbaum organization hidden (not for merge)

Patches per repository, named NNN-<branch>--<subject>. Each patch applies with
`git am --3way` in the repository it sits under. Two ways to use them:

* As separate pull requests: apply ONE patch (and, where it says `stacked`,
  the patch it stacks on) to a fresh branch from main, push, open a PR.
* Everything at once: apply a repository's patches in file-name order.

Each commit appears once, in shipping order (the file-name number). A branch
stacked on another holds only its own commits, so apply a repository's patches
in file-name order.

Release order across repositories:
  1. chatkit (fix/broken-words-skip-hidden, then feat/improve-selection-cancel: release as
     0.46.0), writingkit (prep/writingkit-composer-slots: 0.5.0) and sitekit feat/nav-bar-layout
     (AppFrame, sheet panels, over-photo, footer fields): merge, release
     chatkit, and sitekit as 0.8.0. Every app below declares sitekit ^0.8.0 (OrangeCat also chatkit ^0.46.0 and writingkit ^0.5.0)
     and needs its lockfile refreshed once that is published.
  2. fleet: all patches (the audit ones last: heidi, Solon, OrangeCat and Loki
     set ceilings that match the fixed audit).
  3. Apps, independent of each other: heidi, Solon, causius, skif, evig, substrata, OrangeCat (shell, then
     text boxes), Loki (shell, text fields, deploy and mirror work), kivvi.
Context and decisions: the plan page "The bitbaum Plan".
