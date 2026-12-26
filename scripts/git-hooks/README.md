# The guard on every machine

`pre-push` refuses to publish private material (`scripts/ci/private-material.mjs`).

Install it once per machine, in the global git config (git 2.54 or newer):

```ini
[hook "private-material"]
	event = pre-push
	command = /path/to/fleet/scripts/git-hooks/pre-push
```

A hook declared this way runs **in addition to** a repository's own hooks. The
older `core.hooksPath` does not: husky sets it per repository, and that replaces
the global one, which is how a guard can be written and never run.

What it refuses: `scripts/ci/private-material.mjs`. The daily sweep
(`private-material.yml`) covers pushes from machines without it.
