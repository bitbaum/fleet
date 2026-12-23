# New bitbaum app

Created from bitbaum/fleet `templates/app-repo`. Add the app, a `verify`
script (lint + typecheck + test), and copy `templates/ci/ci-pnpm.yml` to
`.github/workflows/ci.yml`.

Merging: GitHub Actions checks each PR. Merge only when those checks are green
and the PR has no hold label. No timer or sweep workflow is needed — and adding
one is refused at the merge gate.
