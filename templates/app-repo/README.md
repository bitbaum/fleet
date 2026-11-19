# New bitbaum app

Created from bitbaum/fleet `templates/app-repo`. Add the app, a `verify`
script (lint + typecheck + test), and copy `templates/ci/ci-pnpm.yml` to
`.github/workflows/ci.yml`.

Merging: the forge merge check (`forge/verify`) verifies each PR on its merge
result and merges it. No timer or sweep workflow is needed — and adding one is
refused at the merge gate.
