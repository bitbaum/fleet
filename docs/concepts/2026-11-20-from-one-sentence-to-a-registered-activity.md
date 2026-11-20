# From one sentence to a registered activity

_Created 2026-11-20. Status: direction set by George; nothing here is built unless it says so._
_Owners: OrangeCat (steps 1–2), Loki (step 3), Solon (step 4). Each product's own
design docs hold the detail; this file holds the journey and the seams between them._

## The point

Make it as short as possible for a person to become engaged in productive
activity. Usually that means three things: a clear idea of what they do, a
place where others can see it and pay for it, and — when they want it — a
legal home for it. **One sentence in; active immediately; everything after
that is an optional upgrade, and no step blocks another.**

## The journey

1. **Say what you do.** One sentence — typed, spoken, or a photo of a document.
   Cat's first question is *what are you doing?*, never *which entity type?*.

2. **OrangeCat — the activity's profile.** Cat picks the entity from the
   purpose (organization, project, cause, service, …) and puts it on a page
   the person OWNS, ready to raise or sell from day one. Set up by someone
   else, it is unclaimed and waits for them (claim link). The page states its
   legal status honestly: *informal* until a register knows it.
   Productive activity starts here — not after registration.

3. **Loki — presence.** From that page, Loki builds the site and whatever else
   the activity needs; the owner steers it through the feedback form with no
   account or skills. (Exists: `send_to_loki`.)

4. **Solon — registration, wherever they choose.** The person picks a
   jurisdiction: the one they live in, one they found, or any that is willing
   to register them — official, disputed or founded alike (Solon's places
   design already holds all three with no special-case code). Solon compares
   them the way `/compare` compares communes for personal income tax: legal
   form, what each asks for, fees, tax. They register; the OrangeCat page moves
   to *registered* under that jurisdiction; taxes are paid there and reach
   whoever runs that jurisdiction's entity on Solon.

Because the choice is open and the comparison is public, jurisdictions compete
for activity, and the ones that are easy and cheap to deal with win it. That is
what Solon is for, from Zürich-city vs a neighbouring commune up to countries.

## Seams

| From → to | What crosses | Exists today |
| --- | --- | --- |
| Cat → OrangeCat entity | purpose → entity kind + owner | `create_project_for_person` (projects only, person-only claims) |
| OrangeCat → Loki | signed handoff to build | `send_to_loki` |
| OrangeCat → Solon | "register this activity" with its purpose + owner | no |
| Solon → OrangeCat | legal record: status, form, jurisdiction, register id | model exists (`collective-kinds` `LegalRecord`), not wired |
| Solon → jurisdiction | tax payment to the jurisdiction entity's treasury | Solon orgs have treasuries; no tax flow |

## Gaps, in build order

1. **OrangeCat entry.** Cat opens from purpose and picks the entity. Today it
   can pick the wrong verb — dogfood 2026-11-20: asked to set up a Georgia LLC
   for someone else, it proposed a plain `create_entity` owned by the asker
   instead of `create_project_for_person`, and the reply showed raw
   ```` ```action ```` text.
2. **Claims carry an organization.** A claim draft holds `kind: 'person'`
   only; it must also carry the organization the person will own, with its
   `LegalRecord` (starting `informal`).
3. **A jurisdiction's offer, as data.** Each jurisdiction publishes whether it
   registers outside activities, which forms, what evidence, what fees and tax.
   Solon may only list a jurisdiction as "will register you" when its offer
   says so — never inferred.
4. **The registration verb** in Solon: register activity X with jurisdiction Y,
   producing the legal record OrangeCat shows.
5. **Tax flow** from the activity to the jurisdiction entity's treasury.

## Decided (George, 2026-11-20)

- **Anyone can claim a jurisdiction.** South Ossetia's government may claim
  South Ossetia; others may claim the same territory under another name
  (Samachablo, Tskhinvali region). Claims are plural and coexist; Solon never
  appoints the "real" one. The person paying chooses which claimant gets the
  money.
- **So scams are fought with reputation and visibility, not gatekeeping.**
  The goal: nobody can be fooled without having been shown it. Before money
  moves, the payer sees who receives it, since when, on what evidence, how
  many others pay them, what they delivered, and every complaint. Money only
  ever goes to the claimant the payer picked by name. No default recipient.
- **Residence is the person's own business, shown plainly.** Someone living in
  Switzerland may register and pay in Liechtenstein; they still owe
  Switzerland while they live there. Solon shows both: what they would pay
  where they are, and what they would pay if they moved across the border.
  That comparison is what makes the competition real.

## Open questions (George's calls)

- **The reputation model**: which signals, who can add them, and how a new
  claimant with no record earns its first payer.
- **Entity choice on OrangeCat**: a new claim kind for organizations, or a
  group carrying a legal record.
