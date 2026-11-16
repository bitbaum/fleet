# If a vendor is gone tomorrow

On 2026-11-15 GitHub hid the bitbaum organisation without warning, and for a
day nothing could merge, build or deploy. The question that followed was which
other outside service the fleet cannot run without. The answer is not kept in
this page: it is `registers/vendors.json`, one row per vendor with what depends
on it, what stops, what already covers it and the cheapest next step. A new
dependency is a new row; a row with no cover is a gap with a named next step.

## What the register says today, in one line each

- **Three vendors can stop everything:** GitHub (code, CI, deploys, releases),
  the one Hetzner server (every site and every database), and the domain and
  DNS (every address). Of the three the server is the most dangerous: GitHub
  holds the code, the server holds the business, and whether a backup leaves
  the server's company is not something the repositories can answer.
- **Four can stop a capability:** npm (new installs), Resend (sign-in and
  reset mail), Stripe (card payments in two products), the coding agents.
- **Four are absorbed or minor:** model providers (a failover chain already
  walks several vendors), social sign-in (every app owns its accounts),
  Sentry, Telegram alerts (the journal still records them).

## What a contingency means here

Not a second copy of everything. For each severity-3 row, three things exist and
have been tried once: a copy of the data somewhere that is not the vendor, a
written way to keep working without them, and a person other than the owner who
can reach the vendor's support. `loki: docs/infrastructure/without-github.md`
is the first of those written; the others are the register's `nextStep`s.

## Keeping it true

Read `registers/vendors.json` when adding a service, and add the row in the same
change. `scripts/ci/vendors-register.test.mjs` fails on a row missing a field,
so a vendor cannot be added without saying what covers it.
