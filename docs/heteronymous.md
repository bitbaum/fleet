# Heteronymous: identity without a master number

Status: direction set by the owner (2026-10-30 to 2026-11-01; renamed from the
earlier internal name on 2026-12-30). Shared primitives live in
`@bitbaum/accountkit/heteronyms` (0.49.0+); the broker's `/choose-life`
`"Sign in as…"` picker and `/account` life management screens are live in
`bitbaum/heteronymous` (`heteronymous.orangecat.ch`).

## What

**Heteronymous is the fleet's identity system.** It works like a passport
office, with one difference: there is no single identity per being, and no
number that follows anyone around.

- **Anyone or anything can hold identities, as many as it wants.** A person
  can live several full lives, as Pessoa wrote as dozens of complete
  heteronyms. An AI agent can hold identities, and so can a robot, an
  organisation or an animal.
- **Each identity has its own name, face, languages, place and history,** and
  it can act and transact under that name. Two heteronyms of the same keeper
  can even converse with each other as distinct participants.
- **Every identity has a keeper:** the root that controls it, which is a
  person, an organisation or an agent. The keeper can stay private. An
  identity's *kind* (`human`, `agent`, `robot`, `organization`, `other`) is
  something it declares; Heteronymous does not verify it, and other parties
  decide what they accept.

## What people see

- **Signing in stays "Sign in with OrangeCat" / "Continue with Google, GitHub…"**
  while the shared broker runs underneath.
- **Heteronymous's own screens (`heteronymous.orangecat.ch`) are where
  identities and linked providers are managed:** link Google, GitHub, X,
  passkeys and email once on the root keeper; create heteronyms; give each a
  name and face; choose which identities are shown as linked; see which apps
  each one has used; hand an identity over; or switch one off.
- **In every product header (`@bitbaum/accountkit`):** switch between active
  identities in one tap through `AccountMenu`, with unread waiting counts.

## Where it lives: one service + one package

- **Shared package:** `@bitbaum/accountkit/heteronyms` and
  `createHeteronymTables()` in `@bitbaum/accountkit/auth/schema` (circles,
  one-level ownership, D6a permanent independence, D6 circle sign-out, D9
  atomic SHA-256 handovers, `sameKeeper` disclosure, `pairwiseSubject`, and
  `personTag`).
- **Central sign-in broker:** deployed from repo `bitbaum/heteronymous` at
  `https://heteronymous.orangecat.ch` (renamed from the retired earlier name
  and host on 2026-12-31).
  Identities hang off the root keeper that service holds — there is never a
  second account store with two recoveries and two sets of passkeys.
- Apps keep owning their accounts, as `STACK.md` requires.

## Design rule: no master number

What makes a state number a tracking tool is one identifier, the same
everywhere, shared by every system. Heteronymous never creates one.

1. **A different ID for every identity in every app.** Built and pinned in
   `pairwiseSubject`: two apps comparing records cannot tell they hold the same
   being.
2. **The root never leaves the broker.** The link between a keeper and its
   identities is not sent to any app, so there is nothing to collect or hand
   over.
3. **Prove a fact, not an identity.** "This identity is an adult", "a human
   stands behind this agent", "unique human in this Solon organisation"
   (`personTag`), "these two identities share a keeper" (`sameKeeper`): each is
   shown to one party, revealing nothing else.
4. **Keys held by the keeper.** Long term, each identity is backed by keys on
   the keeper's own device, so the broker itself cannot hand identities to
   anyone. An agent gets its own keys, limited to what its keeper allows.
5. **Collect almost nothing.** No legal name, document scan or phone number is
   required. What is not stored cannot be demanded or leaked.

## Subjects

The pairwise subject derivation (OIDC Core 8.1), implemented and pinned in both
`@bitbaum/accountkit/heteronyms` (`pairwiseSubject`) and the broker's
`lib/subject.ts`:

- root: `base64(HMAC-SHA256(secret, "<sector>.<userId>"))`, where `sector` is
  the host of the app's first redirect URI.
- an identity: `base64(HMAC-SHA256(secret, "<sector>.<userId>|persona|<lifeId>"))`.
- "root" means no persona, or a persona equal to `userId`. An identity id is
  `life_<uuid>`; any other non-root value is refused, never hashed.

**Broker-side per-life OIDC subjects:** shipped in `bitbaum/heteronymous#69`
(2026-12-31). Keepers with one or more extra lives land on `/choose-life`
through `oauthProvider`'s `postLogin` hook, pick Root or any owned
`life_<uuid>`, and the server continues OAuth with a server-only shadow user
(`${keeperId}|persona|${lifeId}`) whose pairwise `sub` matches
`pairwiseSubject` byte-for-byte. Keepers with no extra lives skip the picker.

## Rules

| Who decides | What | Default |
|---|---|---|
| The keeper | Identities are shown as linked | On; can be switched off per identity |
| The keeper | Each identity's name, kind, place, languages | Free choice |
| The organisation (its Solon constitution) | Whether identities may join and vote; one vote per identity or per keeper; which kinds it accepts, and for which decisions; whether disclosed links or a state-verified identity are required | The organisation's choice |

- Identities are legitimate by default, from any country or from places that
  are not nation states (a municipality, an area, a network state, a DAO).
- **Which kinds may vote, and on what, is each organisation's own rule**, set
  in its Solon constitution. Decided 2026-11-01.
- **A state-verified identity is an option, never a requirement.** A keeper may
  attach a check against a passport or a state number (such as Swiss e-ID /
  `swiyu` SD-JWT) to one identity if they choose. The proof attaches to that
  one identity only and never links sibling identities. Decided 2026-11-01.
- An identity never makes claims with legal consequences (tax residency, KYC,
  contracts, payment rails). Those come from the keeper's legal identity,
  which stays private unless the keeper shares it.
- An identity may pledge voluntary contributions to a place it is affiliated
  with. Pledges are non-custodial, like every payment in the fleet.
- A review, endorsement or backing that one identity gives to a sibling
  identity's project is always marked "same keeper" (`sameKeeper`), even when
  links are switched off. The mark names no other identity (EU and Swiss
  consumer law forbid undisclosed self-reviews). Decided 2026-10-31.

## Build order

Each step ships on its own.

1. The shared sign-in service: built and running.
2. Shared heteronymity primitives in `@bitbaum/accountkit/heteronyms` (0.49.0):
   built and tested.
3. Host & repo migration to `heteronymous.orangecat.ch` + root-keeper provider
   linking (`accountLinking.enabled: true`) + `"Sign in as…"` picker and
   management screens.
4. Header switcher across fleet apps through `@bitbaum/accountkit`.
5. Places and pledges, through Solon.
6. Verifiable proofs (SD-JWT / OpenID4VP / Swiss e-ID), as in rule 3 above.
7. Keeper-held keys, as in rule 4 above.
