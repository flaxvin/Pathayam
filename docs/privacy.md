# Privacy within a household

## Model

The household has one budget. Each member may have one personal budget.

```
budgetsFor(member) = [ household budget, that member's personal budget ]
```

Everything a member may see follows from that set, plus the visibility flag on
individual accounts.

## Visibility

`accounts`, `loans`, `family_loans`, `insurance_policies`, `chits`, `helpers`
and `gifts` each carry `visibility` (`household` or `private`) and
`holder_member_id`. A chit's months and a helper's entries are private with
their parent; a helper's entry brought in from a payment in a private account
is also private to whoever may see that payment. Activity's "Undo — later
changes" list, and the same list on "Undo today's AI changes", counts such an
entry as "A change private to another member" without its amount or date. A piece of gold jewellery is private through the commodity
account it is held in. The predicate is identical everywhere:

```sql
(visibility <> 'private' OR holder_member_id IS ?)
```

Private always means private to the member who marks it so. On the loan,
asset, family-lending and policy forms, picking "Private to me" while "Whose is
it" is left at "The household's, jointly" makes the member picking it the
holder, the same as the account form. A private thing can never have somebody
else named as holder.

A private entity is excluded from:

- lists and registers;
- every picker and dropdown, and the write side of every form;
- reports, queries, insights and the CSV and JSON exports;
- the activity log, including event summaries that merely name it;
- payee lists, where a payee has only ever been seen on invisible accounts,
  and the figures and raw aliases beside a shared payee (count, total, last
  amount and date, usual envelope), which count only what the viewer can see;
- **totals**, including net worth, so nothing is recoverable by subtraction.

A net-worth snapshot is one shared row per date, read back by every member (the
history, the change line, `/net-worth.csv`), so it is taken as nobody in
particular: household accounts only, nothing held privately. Each member's live
statement still counts their own private accounts; the history does not.

A forecast what-if (`forecast_scenarios`) is its maker's (`member_id`) unless
shared with the household (`visibility = 'household'`). A shared one may not
name an account, loan or schedule private to anybody, and a change naming
something the viewer cannot see is dropped when the what-if is applied. Its
activity-log events follow the same rule, a member's export carries only their
own and the shared ones, and an erasure removes the member's private ones.

Categories and groups are scoped by `budget_id`: a member sees envelopes in the
household budget and in their own.

A member may pay for the household from their own private account and file it
to a household envelope. The envelope's figures count it for everyone, so
Explain, Reports, Query (and its CSV) and the Overview's "Spent this month"
count it too, as one line per hidden source, envelope and month: "₹3,610 spent
from another member's private account (their commitment to the household
covers it)". The line carries no payee, account, memo or day, and does not link
anywhere. In Query it appears only when the filter is one a total can answer
(period, envelope, scope); an account, payee, text, tag or amount filter leaves
it out. `hiddenSourceSpending` in `src/domain/reports.ts` builds it, and
`src/web/hidden-source-spending.test.ts` checks that nothing about the account
reaches the other member.

## Enforcement

### Response

A request for an entity the viewer may not see returns **404**, never 403. The
existence of a private entity is itself disclosive.

### Guards

Route handlers resolve identifiers through functions that return only what the
viewer may see, then pass the result to the domain:

| Guard | Resolves | Checks |
|---|---|---|
| `requireVisibleAccount` | account id | account visibility |
| `requireVisibleTransaction` | transaction id | its account, its category **and** its split lines' categories |
| `requireVisibleCategory` | category id | the category's budget |
| `requireVisibleGroup` | group id | the group's budget |
| `requireVisibleAttachment` | attachment id | the attachment's transaction |
| `requireVisibleStaged` | staged statement line id (approve, dismiss, merge, the review queue's actions and each row of a batch approval) | the account it was imported into |
| `getPreview` | import preview id (look, confirm, discard) | the member who uploaded it, then `requireVisibleAccount` on its account |
| queue Undo | an `rq:`/`rqb:` key | the key names the member, and every event under it must be theirs |
| `requireVisibleSchedule`, `requireVisibleGoal`, `requireVisibleHolding`, `requireVisibleInstrument` | schedule, goal, holding, instrument id | `memberScope` (what the thing hangs off) |
| `requireVisibleEvent` | event id (undo) | `eventVisibility` |
| `requireVisiblePolicy` | insurance policy id | the policy's own holder and visibility, and the envelope it names (`memberScope.policies`) |
| `requireVisibleRule`, `requireVisibleImportProfile` | rule, profile id | the envelope / account it names |
| `requireVisibleBatch` | import batch id (undo) | the account it was imported into |
| `requireVisibleBudget` | budget id (moving an account between budgets) | the household's, or the viewer's own |
| `requireVisiblePayee` | payee id (merge, confirming a detected schedule) | seen somewhere the viewer can see, or nowhere yet |
| `requireMember` | member id (who spent it, a holder) | existence only; members are no secret inside the household |

A form field naming an account (`/add`, `/transfer`, `/schedules/new`,
`/portfolio/add`, a loan's repayment account, a sale's destination) goes
through `requireVisibleAccount` too, so a private account id and a made-up one
both answer 404. A 422 for one and not the other would confirm which exists.
The same holds for an envelope, group, payee, rule or member named in a form:
one that does not exist, or is not the viewer's, is a 404, never a database
error.

`src/domain/member-scope.ts` computes, once per request, every id a member may
not see: budgets and accounts at the root, and every transaction, schedule,
goal, card, holding, lot, instrument and loan by what it hangs off. A new kind
of private thing belongs there, so the guards, the activity log and the export
learn it at once.

A list that filters in SQL uses the same rule from the same file:
`hiddenTransactionSql` (the account **or** any envelope a transaction is filed
to) and `hiddenAccountSql`. The account register, Query, Search, the reports,
the review queue and its badge, and the import history all read through them.
A household-visible account in a member's own budget is visible; the rows on it
filed to that member's envelopes are not, exactly as on the transaction page.

Domain and query functions that can return data for a viewer take
`viewerMemberId` and apply the predicate in SQL: `listAccounts`,
`listCategories`, `queryTransactions`, `netWorthStatement`, `assetAllocation`,
`casDestinations`, `exportHoldingsCsv`, `exportLotsCsv`, `projectCashflow`,
`spendingInsights`, `listPayees`, `buildBudgetView`, `digestFor`,
`detectSchedules`, `subscriptions`, `eventVisibility` and others.

### Export and backup

`/export.json` and `/export.csv` are a **member's export**
(`src/ops/member-export.ts`): what that member can read on screen, with control
totals recomputed over what is in the file. The **operator's backup**
(`createBackup`, `exportEverything`, restore) stays whole (every member's
private budget included) and runs only on the server, never through a
member's browser.

### Password links

Whoever sets a member's password can sign in as them and read what is private
to them, so a member may make a password link for another only when the other
keeps nothing private from them: no private account or policy, no personal
budget with anything in it, no saved statement details, mailbox or tax figures
(`privateRecordsHeldBy` in `src/auth/setup-links.ts`, asking `memberScope` for
the first three). Otherwise the link comes from the server's command line,
whose operator has the database file already. The refusal says that there is
something private, never what. See [security](security.md#password-links).

### On the device

The write-only queue (`10` §3.7) keeps an Add-form entry in the browser until
the server has it. Each entry is tagged with the id of the member whose page it
was (the only identifier the page exposes, as `data-member` on the body). When
somebody else signs in on the same browser, entries tagged with anyone else are
discarded unsent, and the page says so: sending them would file one person's
spend as another's, and showing them would show one person's spend to another.
While impersonating, the attribute is absent, so nothing is queued, sent or
claimed. An unsent entry is readable by whoever holds the unlocked device; that
is the trade `10` §3.7 accepts.

### NPS and the CAS

A CAS prints the full PRAN. Only its last four digits are kept (`nps_accounts`),
shown and written to the event log; lines shown as not read on the review
screen have any run of six or more digits cut to its last four. The plan
between review and confirmation stays in memory, as for every CAS.

### Employer shares (RSU-1)

A grant and its vests follow the investment account the shares land in
(`requireVisibleGrant` checks the account). A share named only on a private
grant is hidden like one held only in a private account (`memberScope`), so
another member's Activity, export and AI tools never show where somebody
works. Each vest repeats `account_id`, so the export drops it without a join.
The tax page's choices (`foreign_income_choices`) are per member. SBI TT
buying rates are household data, like the reference rates.

### Days in India

A member's stays in India and their answers on the residence screen are
theirs alone, like the tax declaration: read and written only by member id,
nothing in the household's activity log, in their own export only, and erased
with them. Stays are not kept on the public demo. An account's NRE, NRO or
FCNR tag and an EPF's member IDs follow the account: a private account's are
its holder's.

### Event visibility

`eventVisibility(db, viewerMemberId)` returns a predicate over logged events.
An event is hidden when its entity id, or any id recorded in its before/after
state, is one `memberScope` hides, so a deleted private schedule's delete
event stays private too. `assignment`, `target` and `transfer` are judged by the
category or legs their id names; `payee` by whether the payee has been seen on a
visible account.

Kinds that are the household's own business (settings, members, sessions,
backups, the price feed, the shared net-worth snapshot and similar) are listed
explicitly and shown to everyone. **Any other kind is hidden** until it is
declared household business: the default is deny.

Undo (`/activity/:id/undo`) resolves the event through the same predicate, so
another member's private change answers 404.

### Budget-scoped moves

A category group and the envelopes in it always share a `budget_id`. Deleting a
goal hands its envelope back into a "Savings" group of the goal's own budget,
never the household's.

## Automated checks

These test files enforce the model, each covering a different failure mode:

| File | Method |
|---|---|
| `src/web/privacy-sweep.test.ts` | Plants unique strings in each kind of private entity, renders every non-parameterised GET route as a member who cannot see them, fails on any match. The route list is read from the router. |
| `src/web/viewer-required.test.ts` | Reads every function accepting `viewerMemberId` from the source, and requires every call in `app.ts` to pass one or to be listed with a written reason. |
| `src/web/privacy-by-id.test.ts` | Aims every parameterised route at another member's private account, transaction, category, group and attachment, and requires 404. |
| `src/web/privacy-by-url.test.ts` | Per-loan and per-arrangement routes, including that a private loan stays out of the net-worth total. |
| `src/web/member-privacy.test.ts` | Builds one member's private budget with one of everything; as another member, aims every id-addressed route in the router at each of those ids (none may answer 200/303), and checks that undo, the exports, the digest, schedules, allocation, CAS, portfolio CSVs and net-worth history carry none of its names or balances. |
| `src/web/privacy-differential.test.ts` | Builds the same household twice, with and without one member's private things, and fetches every GET route, the exports and every AI tool from both as another member and as a view-only member. The answers must be identical once ids and clock times are normalised, apart from a short list of differences that are decisions, each with its reason. Catches what has no name to search for: a sum, a count, a row more or fewer. |

## Commitments

A personal budget commits money to the household by assigning to an envelope
carrying `commits_to_budget_id`. No money moves between accounts and neither
side sees the other's accounts; the household's means increase by the sum of
commitment envelopes, exposed as `due from other budgets`.

The standing of a commitment is **overfunded**, **underfunded** or **square**.

## View-only members

FAMILY-2 · A member may be **view only** (`members.role = 'viewer'`): a parent
or a grown child who wants to see the family's net worth without budgeting
with it. Any full member sets this from Settings, for anybody but themselves.

- A viewer reads `/net-worth` (and its CSV), `/portfolio`, a holding's page,
  the allocation and portfolio CSVs, `/handbook` and their own settings.
  Every other screen answers 403, including budgets, envelopes, accounts'
  registers, transactions, Activity, Review, reports, exports and the AI pages.
  The list is an allow-list in `src/auth/view-only.ts`: a screen added later is
  closed to a viewer until it is added there. Only an address that is a
  holding's id counts as a holding's page; the jewellery register, employer
  shares and Schedule FA under `/portfolio` are closed to a viewer.
- A viewer changes nothing in the household. Every POST answers 403 before
  any handler runs, except signing out, accepting the privacy notice, the
  theme, their own password, their own devices, and on a hosted plan asking
  for their own data to be erased (and cancelling that request). A test sweeps
  every POST route in `app.ts`.
- The privacy of private items is unchanged: a viewer sees what any member
  sees, so another member's private account is not in their net worth or
  handbook.
- A viewer has no API tokens or AI connections. Making somebody a viewer
  revokes theirs and removes their forwarding address; a token found in a
  viewer's name is refused.
- A viewer has no connected mailbox. Making somebody a viewer deletes their
  Gmail connection and their own Google keys, asks Google to forget the grant,
  and says so in Activity. The household's shared Google keys stay. If they are
  let change things again, they connect Gmail afresh.
- Viewing as a viewer (impersonation) is read-only whatever the write toggle
  says, and shows what they see.
- A household always keeps at least one full member: the last one cannot be
  made a viewer or removed while viewers remain.
- A viewer counts towards `MAX_MEMBERS`, as one more person who can sign in.
- A viewer's Settings has their own devices, named by browser and system
  ("Chrome on Android"), the theme and their password, and the same About card
  as a full member's: the version the instance runs and links to the Terms of
  service and Privacy policy.
- A viewer cannot download `/export.json` or `/export.csv`, which carry the
  household's transactions. The printed handbook is their copy.
- On a hosted plan a viewer is a data principal like any member: from
  Settings, under Your privacy, they ask for their own data to be erased, 48
  hours later, and can cancel it until then. Withdrawing their acceptance of
  the privacy notice is done the same way. They are not offered the
  household's erasure: asking for it is refused, and so is cancelling one a
  full member asked for (`src/web/view-only-erasure.test.ts`).

## Family handbook

FAMILY-1 · `/handbook` lists what its reader can see, by the visibility rule
above: a private account, holding or policy is in its holder's handbook only,
and every count on the page is over what the reader can see. A change to a
nominee is logged under the row it belongs to, so Activity shows it only to
those who can see the row, and its summary never names the nominee. Each
member's note to the family is readable by every member, and the form says
so; it is deleted when the member is erased. The member export carries the
handbook as `familyHandbook`. The AI's `family_handbook` tool shows a nominee as
initials and only whether the papers' location and a contact are recorded,
never what they say. The analysis snapshot carries less: only the items with
something missing, by name and kind, with whether a nominee is needed and
whether the papers' location and a contact are recorded, and no nominee at
all.

## Impersonation

Available only when `ADMIN_DEBUG` is set. A session may view the application as
another member:

- read-only by default; writes require an explicit toggle
  (`impersonation_writes`) and expire;
- a banner appears on every page;
- events record both `actor_member_id` and `real_member_id`;
- display preferences are stored against the real member.

## Departure

Removing a member sets `removed_at`. Nothing they created is deleted and their
name remains on it. Before removal the household settles any balance between
budgets: the whole of their commitment, including what they had already
assigned to later months. A removed member can be restored, and is found by the
same identity.

What let them in, or let the app read on their behalf, does end. Removal
revokes their sessions, API tokens and AI connections, and deletes their
password, their forwarding address, their Gmail connection (the stored access
to their mailbox) and their own Google keys. Pathayam also asks Google to
forget the grant. If Google cannot be reached the removal still goes through,
the stored access is deleted all the same, and the person can remove Pathayam
themselves at myaccount.google.com under third-party access. Activity records
the disconnection. Google keys the household shares are not theirs alone and
stay. Restored, they connect Gmail again.

## Hosted instances

On an instance Flaxvin Technologies runs (`HOSTED`, see
[operations.md](operations.md#hosted-instances-and-the-dpdp-rules)) a few
things are added for the members' own data, under the DPDP Rules, 2025. A
self-hosted install has none of them unless its operator turns them on.

- **The notice comes first.** A member who has not accepted the current
  version of the privacy notice (`/privacy/notice`) is sent to it from every
  page, and a write is refused until they do. It lists what this instance
  holds for the modules its plan includes, why, who else handles it, how long
  it is kept, the rights, and the grievance contact. Acceptance is recorded
  with the version and the time (`privacy_consents`); changing `NOTICE_VERSION`
  asks everyone again. A token (a script or an AI app) is not asked.
- **Gmail and AI apps ask separately.** Connecting Gmail shows its own consent
  before Google's; approving an AI app, or making an AI key, records consent
  for that connection. Disconnecting withdraws it.
- **One place to take it back.** Settings → Your privacy lists each consent
  with its own button, and the erasure requests.
- **Erasure.** A member can ask to be erased, or a full member can ask for
  the whole household to be. Either waits 48 hours, cancellable by the member
  (or, for the household, any full member; a view-only member can neither ask
  for nor cancel the household's). Asking for the household needs the member's
  password, or for a member with none (Google or the household's own
  sign-in) a sign-in in the last 10 minutes; a wrong password counts towards
  the same lockout as at sign-in. Every member then sees a banner on every
  page and, where the instance can send mail (`AppDeps.mail`,
  `src/mail/outbound.ts`), is emailed; the security log records
  `erasure-notified` with how many were emailed, or that mail is not
  configured. A departure balance is settled the way the member
  chose when asking, as Remove settles it ([Departure](#departure)); if it no
  longer fits when due, the request waits and says why. Erasing a member
  deletes their sessions, credentials, Gmail and AI connections and logs,
  statement identity, tax figures and forwarding address, the lines they
  imported that never reached the ledger (waiting in Review, dismissed, or from
  an undone import) and the file names of their imports, replaces their name
  and address with "Former member" and a placeholder (in the event log too,
  and blanks the address on their recent sign-in attempts),
  and keeps every ledger row, so the household's figures and every undo are
  unchanged. Erasing the household empties the database except the request
  and the security log, and the instance then lets nobody in.
- **Backups are not edited.** What was erased stays in earlier backups until
  they age out, and the page says so. A restore runs every completed erasure
  again.
- **The security log** records sign-ins, failed password sign-ins and
  lockouts (by client address only, never the email typed), consents, exports
  and every CSV download, erasures and AI connections for a year or more, then
  prunes. It does not record what a
  member reads.

## AI connections

An AI app connected through `/mcp` acts as the member who connected it, with a
read-scope token, so everything above applies to it unchanged: each tool calls
the query its screen does, with the same viewer. What it reads is sent to that
app's provider; masking and the access log are described in [ai.md](ai.md).

Where the operator allows it (`AI_WRITE`) and the member ticked "allow
changes", a connection can also make a few changes. The same viewer applies to
them: another member's private account, envelope, transaction or payee is "not
found" to a change exactly as to a read, so a member's AI can change only what
that member could change by hand. A suggestion it leaves in Review is shown
only to the member whose connection made it, because the reason is written from
that member's conversation and may mention their private budget. Every change
is in the activity log as the member's, marked as made by an AI and naming the
app ([ai.md](ai.md#changes-an-ai-can-make)).

