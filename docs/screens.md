# Screens and routes

162 distinct paths: 79 answer `GET`, 114 answer `POST` (31 answer both). Every screen is a plain URL.

Parameterised routes resolve their identifier through a visibility guard and
answer 404 when the viewer may not see the entity
([privacy.md](privacy.md)).

## Budget

| Route | Purpose |
|---|---|
| `GET /` | The month grid: groups, envelopes, assigned / activity / available, Ready to Assign, underfunded summary, card warnings, digest. Accepts `?month=` and `?budget=`. |
| `GET /categories` | Manage groups and envelopes: rename, reorder, set targets, hide, delete. |
| `GET /move` | Move money between envelopes. |
| `GET /hold` | Withhold part of this month's Ready to Assign for next month. |
| `GET /auto-assign` | Plan filling the viewed budget's targets from that budget's Ready to Assign. |
| `POST /assign` | Set one envelope's assignment for a month. |
| `POST /copy-last-month` | Copy the previous month's assignments. |
| `POST /move` | Move money between envelopes, including to cover an overspend. A move larger than the source holds is refused unless `allow_below_zero` ("Allow it to go below zero") is ticked. A move shows in Activity as two entries, one for each envelope; undoing either reverses the whole move. |
| `GET /explain/ready-to-assign`, `GET /explain/category/:id` | Derivation of a displayed figure. |
| `GET /months`, `GET /months/:month/close`, `POST /months/:month/close`, `POST /months/:month/reopen` | Month close ritual and history. |

## Accounts and transactions

| Route | Purpose |
|---|---|
| `GET /accounts`, `GET /accounts/new` | List with cleared / uncleared / working balances. |
| `GET /accounts/:id` | Register with running balance. |
| `POST /accounts/:id/edit`, `/close`, `/reopen` | |
| `POST /accounts/:id/deposit`, `POST /accounts/:id/deposit/remove` | A deposit's terms, on its account page: what they make it worth today ("computed from terms" or "valued by hand"), its maturity, and forms to change or remove them. |
| `POST /accounts/:id/deposit/epf-ids`, `/accounts/:id/deposit/epf-ids/:mid/transferred`, `/accounts/:id/deposit/epf-ids/:mid/delete`, `/accounts/:id/deposit/epf-settings` | EPF-2 · On an EPF's page: its member IDs (employer, dates, transferred or not, passbook shares), flagged when a balance was left untransferred or there is more than one UAN; and whether the register is the member's own share, for the taxable interest over ₹2,50,000 (₹5,00,000 with no employer contribution). |
| `POST /accounts/:id/residence` | NRI-1 · *Held as* on a savings, current or deposit account: NRE, NRO or FCNR, read by the tax estimate. Behind the tax module. |
| `GET /accounts/:id/reconcile`, `POST` | Reconcile against a bank balance; on a card, loan, EMI or liability account, against what the statement says you owe (with an "It's in credit" tick, or the statement's `Cr`). |
| `GET /accounts/:id/cards`, `POST`, `POST /accounts/:id/cards/:cardId/close` | Physical cards on a credit account. |
| `GET /accounts/:id/statement`, `POST` | Record a card statement. |
| `GET /add`, `POST /add` | Money in, money out. With no signal, the entry is kept on the device and sent later (`10` §3.7). |
| `GET /transfer`, `POST /transfer` | Between accounts. |
| `GET /transaction/:id`, `POST` | Edit, splits, tags, owner, raw values, history. |
| `POST /transaction/:id/categorise`, `/settled`, `/delete`, `/attach` | |
| `GET /attachment/:id`, `POST /attachment/:id/delete` | Receipts. |
| `GET /cards` | Every credit card in due order, with funded and unfunded amounts. |
| `POST /transaction/:id/convert-to-emi` | Convert a card charge into an instalment plan. |

## Import and review

| Route | Purpose |
|---|---|
| `GET /review` | Everything awaiting a decision: staged rows, duplicates, uncategorised, overspent, unfunded cards, proposed rules. Imported rows are shown 200 at a time (`?page=N`). |
| `POST /review/approve`, `/review/merge`, `/review/reject` | Act on one staged row; `page` returns to that page of Review. |
| `GET /review/queue` | The review queue: imported rows one card at a time, keys to act, filters (`account`, `source`, `payee`, `min`, `max`, `direction`, `from`, `to`), 200 a page. |
| `POST /review/queue/act`, `POST /review/queue/undo` | Accept, split, transfer, merge, keep both or dismiss one row; undo the member's last queue action. |
| `POST /review/bulk` | Approve the filtered set: first a confirmation listing the rows, then with `confirm=1` and their `ids` (at most 200). |
| `GET /import` | CSV paste, PDF upload, saved profiles, batch history. |
| `POST /import`, `POST /import/pdf`, `POST /import/map` | With `preview=1` (the forms send it) the file is kept as a preview and nothing is imported; without it, imported at once. |
| `GET /import/preview/:id`, `POST /import/preview/:id/confirm`, `/discard` | Check before importing: what the file would add, its first rows, and the button that imports it. The uploader's only. |
| `POST /import/budget-app` | A YNAB or Actual Budget export, after `POST /import` recognised it and asked which account each of its accounts is (and, when every date reads both ways, which comes first). Transactions only: budget assignments are not imported, and the screen says why. |
| `POST /import/undo` | Undo an entire batch. |
| `POST /import/profiles/:id/delete` | |
| `GET /rules` | Rules, proposals and a tester. |
| `POST /rules/new`, `/rules/test`, `/rules/confirm`, `/rules/dismiss`, `/rules/:id/apply`, `/rules/:id/delete` | |
| `GET /payees`, `POST /payees/merge` | |
| `GET /gmail/connect`, `GET /gmail/callback`, `POST /gmail/fetch`, `POST /gmail/card-digits`, `POST /gmail/disconnect`, `POST /gmail/keys` | |

## Analysis

| Route | Purpose |
|---|---|
| `GET /overview` | Runway, due-soon bills, month at a glance, insights. |
| `GET /reports` | Income vs spend (Out is envelope spending, as Overview's "Spent this month", so card purchases count on the day), spending by category on the same basis (the chart and the spending map are the envelopes alone and add up to Out; money out filed to no envelope is named under the chart with a link to Review), category trends, tag spend (a tagged transfer is money moved and is left out), spending calendar, Sankey (this month, spending counted as Out is), loan interest by financial year, realised gains by financial year. |
| `GET /query`, `GET /query.csv` | Filterable, groupable transaction table. *Group by* takes category, payee, account, who spent it, month or tag; by tag, a row counts under each of its tags (so the groups can add up to more than the total) and under "No tag" when it has none. Totals cover every matching row. Transfers and a loan's own ledger rows are left out, so an EMI is counted once, where the money moved; filter on the loan's account to see its rows. With `FEATURE_MULTI_CURRENCY` on, totals and groups are in the base currency at today's stored rate, a foreign row shows its own amount, and the CSV adds `currency`, `own_amount` and `own_currency` once a row is foreign (see limitations.md). |
| `GET /search` | Everything from one box. |
| `GET /net-worth`, `GET /net-worth.csv` | Statement groups, the change breakdown (adds up to the total), and dated history. |
| `GET /household` | Per-member standing, commitments, squaring up. |
| `POST /household/pick-up`, `/call-it-even` | Settle a lopsided month. |
| `GET /activity` | Every change, with undo. |
| `POST /activity/:id/undo` | |

## Schedules and goals

| Route | Purpose |
|---|---|
| `GET /schedules`, `GET /schedules/new` | Recurring items and a cashflow calendar, 60 days ahead unless `?days=` asks for more (up to 3,650; beyond that is refused). |
| `POST /schedules/new`, `/schedules/:id/edit`, `/schedules/:id/delete`, `/schedules/:id/paid`, `/schedules/:id/skip`, `/schedules/confirm`, `/schedules/dismiss` | |
| `GET /forecast` | Cash-flow forecast for 3, 6 or 12 months (`?months=`): each Budget account's lowest point, the first day below zero or below `?floor=` (rupees), the month-end balances and every dated item, with `?scenario=` laying a saved what-if over it and comparing. Follows the budget switcher. Prints. |
| `POST /forecast/scenarios`, `/forecast/scenarios/:id/edit`, `/forecast/scenarios/:id/delete`, `/forecast/scenarios/:id/changes`, `/forecast/scenarios/:id/remove-change` | What-ifs: start, rename, share with the household or keep private, remove (undoable), add or take out a change. Nothing here writes to the ledger. |
| `GET /goals`, `POST /goals/new`, `/goals/:id/edit`, `/goals/:id/complete`, `/goals/:id/delete` | |

## Loans and lending

| Route | Purpose |
|---|---|
| `GET /loans`, `GET /loans/new`, `GET /loans/what-if` | |
| `GET /loans/:id` | Cost, schedule, drift, payments, disbursements. |
| `GET /loans/:id/pay`, `POST` | Record an instalment. |
| `GET /loans/:id/prepay`, `POST` | Compare and apply reduce-tenure against reduce-instalment. |
| `POST /loans/:id/payments/:paymentId/remove` | Remove one recorded payment from the loan's Payments table, at any age. |
| `GET /loans/:id/rate`, `POST` | Record a rate change. |
| `GET /loans/:id/statement`, `POST` | Record the lender's figure and resolve drift. |
| `GET /loans/:id/schedule.csv` | |
| `POST /loans/:id/disburse`, `/loans/:id/close`, `/loans/:id/settle`, `/loans/:id/holder` | |
| `POST /loans/:id/property` | Whether the house the loan paid for is lived in or let out, for the tax estimate (TAX-1). |
| `GET /family`, `GET /family/:id` | Lending to and from people. |
| `POST /family/new`, `/family/:id/advance`, `/family/:id/repayment`, `/family/:id/write-off`, `/family/:id/close` | |
| `GET /insurance`, `GET /insurance/:id` | The policy register: in force, then lapsed and ended. |
| `POST /insurance/new`, `/insurance/:id/edit`, `/insurance/:id/paid`, `/insurance/:id/status`, `/insurance/:id/delete` | Paid moves the due date on and posts nothing. |

## Ledgers

Each register has its own flag (`FEATURE_CHIT_FUNDS`, `FEATURE_DOMESTIC_HELP`, `FEATURE_GIFT_REGISTER`); `/ledgers` is served while any is on.

| Route | Purpose |
|---|---|
| `GET /ledgers` | The three registers this deployment offers, with a link to gold jewellery. |
| `GET /ledgers/chits`, `GET /ledgers/chits/:id` | Chit funds: paid, received, standing; one chit month by month, with its cost or return a year. |
| `POST /ledgers/chits/new`, `/ledgers/chits/:id/edit`, `/ledgers/chits/:id/month`, `/ledgers/chits/:id/win`, `/ledgers/chits/:id/delete` | A month takes the auction discount (the dividend is worked out) or the dividend itself, and what was paid. |
| `GET /ledgers/help`, `GET /ledgers/help/:id` | Domestic help: each person's balance either way, the advance still out, and the ledger with pay as it fell due. |
| `POST /ledgers/help/new`, `/ledgers/help/:id/edit`, `/ledgers/help/:id/entry`, `/ledgers/help/:id/entry/:entry/delete`, `/ledgers/help/:id/bring-in`, `/ledgers/help/:id/delete` | Bring-in adds a payment to the helper's payee from the register as pay handed over. |
| `GET /ledgers/gifts?q=`, `GET /ledgers/gifts/:id` | Gifts by family (or person), then every gift; `q` finds a person, family or occasion. |
| `POST /ledgers/gifts/new`, `/ledgers/gifts/:id/edit`, `/ledgers/gifts/:id/delete` | A transaction's page offers "Record this as a gift", which links the two. |

## Portfolio

| Route | Purpose |
|---|---|
| `GET /portfolio`, `GET /portfolio/add` | Holdings as units, XIRR, cost and market value. |
| `GET /portfolio/:id` | One holding: lots, events, returns. |
| `GET` and `POST /portfolio/:id/sell`, `/portfolio/:id/split`, `/portfolio/:id/merge`, `/portfolio/:id/price` | Sell, split, merge, record a manual price. |
| `POST /portfolio/add` | Buy: opens or adds to a holding. |
| `POST /portfolio/instrument/:id/classify` | Set asset class and region. |
| `POST /portfolio/instrument/:id/listed` | Whether a bond is listed on an exchange, from its holding page; decides its capital gains rate. |
| `POST /portfolio/instrument/:id/identifier` | A share's or ETF's ISIN and NSE symbol or BSE code, from its holding page, so its closing price is fetched from the exchanges' end-of-day files. |
| `GET /portfolio/allocation` | By class, region and currency. |
| `GET` and `POST /portfolio/equity`, `/portfolio/equity/:id/vest`; `POST /portfolio/equity/:id/cancel`, `/portfolio/equity/:id/delete`, `/portfolio/equity/vest/:id/delete` | Employer shares: RSU, ESOP and ESPP grants, their schedule, vests with sell-to-cover, unvested value (not in net worth). |
| `GET` and `POST /portfolio/rates/sbi`, `POST /portfolio/rates/sbi/delete` | SBI TT buying rates, entered by hand or pasted. |
| `GET` and `POST /portfolio/:id/foreign-dividend` | A foreign share's dividend with the tax withheld abroad. |
| `GET /portfolio/schedule-fa` | Schedule FA helper for a calendar year: initial, peak and closing values, dividends, proceeds, foreign account balances; printable. |
| `POST /tax/foreign-income` | Whether the estimate adds the perquisite and foreign dividends. |
| `GET /portfolio/valuations`, `POST` | Update every hand-valued account in one pass. |
| `GET /portfolio/asset/new`, `GET /portfolio/asset/:id/revalue` and their `POST`s | |
| `GET`/`POST /portfolio/asset/:id/dispose` | Record a hand-valued asset as sold or gone, with where the proceeds landed. |
| `GET` and `POST /portfolio/cas`, `POST /portfolio/cas/confirm` | CAS import: plan, then confirm. |
| `GET` and `POST /portfolio/safegold`, `GET /portfolio/safegold/review`, `POST /portfolio/safegold/confirm` | SafeGold statement import: plan, then confirm. |
| `GET /portfolio/holdings.csv`, `/lots.csv`, `/prices.csv` | |
| `GET /portfolio/jewellery`, `GET /portfolio/jewellery/:id` | Gold jewellery: the day's gold rate, each piece with weights, karat, owner, where kept and its worth; one piece, with its photo through its purchase. |
| `POST /portfolio/jewellery/rate`, `/portfolio/jewellery/new`, `/portfolio/jewellery/:id/edit`, `/portfolio/jewellery/:id/sell`, `/portfolio/jewellery/:id/delete` | The rate revalues every piece; a sale is the portfolio's sale. |
| `POST /portfolio/refresh` | Refresh prices from the providers, at most once every five minutes; on the demo, shows the prices already fetched. |

## Family handbook

| Route | Purpose |
|---|---|
| `GET /handbook` | FAMILY-1 · Every account, deposit, investment, property, active insurance policy, loan and card the reader can see, grouped, each with who holds it, the institution, the nominee, where the papers are, whom to contact and what it is worth (or owes, or covers). Flags each one that takes a nominee and has none, counts them at the top, and carries each member's note to the family. Printable as an "If I'm not around" document. |
| `GET`/`POST /handbook/account/:id` | One account's nominee, papers and contact, and a nominee and papers for each holding nominated differently from its account. A policy's are on its own form. |
| `POST /handbook/note` | The member's own note to the family; every member reads it. |

## Tax

| Route | Purpose |
|---|---|
| `GET`/`POST /tax` | Income tax estimate for the signed-in member, per financial year (`fy`). Both regimes side by side, 80C/80D/HRA, home loan interest under 24(b) carried from loans marked as for a house lived in (with an override), TDS, the balance to pay or refund under each regime, and the advance-tax instalments with what has been paid against each. Capital gains for 2024-25 are split by sale date at 23-07-2024. For the year in progress, a card (`#harvest`, HARVEST-1) shows the s112A exemption still unused, the long-term lots of each listed equity holding of the member's own (shares, ETFs, equity funds, and REIT or InvIT units listed in India whatever their asset class) at the latest stored price, and the units that could be sold FIFO without crossing the exemption; unlisted, hybrid, international and unpriced holdings are listed as left out, and holdings at a loss are listed while a gain is still taxable after set-off. Further cards: capital losses (set off, carried forward, brought forward), interest under 234A, 234B and 234C with the filing date, TDS on deposit interest by bank with Form 121 (the same projected FD/RD interest is an editable line of gross income, *Deposit interest projected from terms*, unless an AIS is imported for the year), the year's dates with their sections, employer shares and foreign dividends, and residence (with NRE, NRO and FCNR accounts and PF interest over the limit). Refuses a year whose rates the app does not carry. |
| `POST /tax/payments`, `/tax/payments/:id/delete` | Record or remove an advance or self-assessment tax payment of the member's own. |
| `POST /tax/losses`, `/tax/losses/delete` | LOSSES-1 · The member's own capital loss brought into the year from an earlier one (short-term and long-term, still unused), replacing the app's own figure for that year of origin. The *Capital losses* card shows this year's losses, the set-off under the lower regime and what carries forward. |
| `POST /tax/filing-date` | TAX-5 · The day the return was or will be filed, for 234A and 234B on the *Interest* card. Needs the year's declaration saved first. |
| `POST /tax/form121`, `/tax/form121/payer` | FORM121-1 · Mark a Form 121 as given for the year on one deposit, or on every deposit at a bank; the *TDS on deposit interest* card then shows that deposit's likely TDS as nil. |
| `GET`/`POST /tax/residence`, `POST /tax/residence/stays`, `/tax/residence/stays/:id/delete` | NRI-2 · *Days in India*: the member's own stays in India (arrived, left), the answers the residence tests ask, and year by year the days, the four-year look-back and the result (resident, RNOR or non-resident) with the clause of section 6 each step rests on. Reached from the residence card on `/tax`. The estimate uses a year's result once the answers are saved. |
| `POST /tax/ais`, `/tax/ais/delete` | TAX-AIS · Read the member's own Annual Information Statement PDF (`statement`, optional `password`, `fy`) into figures for that year, replacing any earlier import; or forget them. Refused for another PAN than the member's saved one, a year other than `fy`, a year without slabs, and on the demo. `GET /tax?from=ais` fills the form's gross income and TDS from it (raising, never lowering; nothing saved until the form is). Without an AIS, `?from=deposit-tds` raises the TDS box to the TDS projected on deposit interest (TAX-61). |

## Financial independence

| Route | Purpose |
|---|---|
| `GET /fire` | Target from trailing spending (loan prepayments left out and listed as one-off lines), drawable corpus, years at the assumed real return, and the bridge to a locked retirement balance. Assumptions are query parameters: `swr`, `ret`, `age`, `locked`, and `infl` (inflation, used only to pick the NPS exit rule; default 6). |

## Household and settings

| Route | Purpose |
|---|---|
| `GET /settings` | Household, theme, members, devices, Gmail, statement identity (including the Axis and HDFC customer IDs and an HSBC card's last six, shown masked), notifications, API tokens, and an About card with the version this instance runs ("Pathayam" and the number, linked to that version's release notes on GitHub) and the Terms of service and Privacy policy. *Your devices* names each signed-in device by browser and system ("Chrome on Android") rather than the raw browser identifier. A view-only member's Settings has the same devices and About cards. |
| `POST /settings/theme`, `POST /settings/theme-toggle` | |
| `POST /settings/overspend-model`, `/settings/identity`, `/settings/digest`, `/settings/learning` | |
| `POST /members/invite`, `GET` and `POST /members/:id/remove` | The invite takes `email`, `role` and an optional `name` (at most 80 characters). Without one the member is named after the front of the address until their first sign-in gives a name. Somebody removed earlier and added back takes the `role` posted; with none posted they keep the one they had. |
| `POST /members/:id/password-link` | A one-time link that sets another member's first password, shown once on the page it returns. |
| `POST /members/:id/role` | FAMILY-2 · Make another member view only, or give them full access again. The invite form also offers *View only*. |
| `GET /privacy/notice`, `POST /privacy/notice/accept` | Hosted only · The privacy notice each member reads and accepts before anything else, and again when it changes. |
| `GET /settings/privacy`, `POST /settings/privacy/erasure`, `/settings/privacy/erasure/:id/cancel` | Hosted only · *Your privacy*: each consent with its own way to withdraw it, and erasure of yourself or (for a full member) the whole household, run after 48 hours unless cancelled. A view-only member sees and uses only their own erasure. |
| `POST /budgets/personal` | Start a personal budget. |
| `GET` and `POST /tokens`, `POST /tokens/:id/revoke` | |
| `POST /sessions/revoke` | |
| `POST /impersonate/start`, `/writes`, `/exit` | Only when `ADMIN_DEBUG` is set. |
| `GET` and `POST /setup`, `POST /setup/blank` | First-run household setup. |

## Operations and public

| Route | Purpose |
|---|---|
| `GET /health` | Backups, restore verification, schema version, feature flags, stale inputs, error counts, and a read-only list of rows written onto an account in another currency before that was refused. |
| `GET /healthz` | Machine-readable; the container health check. |
| `POST /health/backup`, `POST /health/verify` | Run either by hand. A backup is not taken within ten minutes of the newest one. Both refused on the demo. |
| `POST /net-worth/snapshot` | Take a net-worth snapshot. |
| `GET /export.json`, `GET /export.csv` | Complete export, excluding secrets. |
| `GET /signin`, `POST /signout` | |
| `GET` and `POST /auth/setup/:token` | A password link, opened signed out: choose a password, and be signed in. Works once, for 72 hours. The page also asks *Your name* (optional `name`); left empty, the name is kept. |
| `GET /auth/google`, `GET /auth/google/callback` | |
| `POST /demo/enter` | Only when `DEMO_MODE` is set. |
| `GET /terms`, `GET /privacy` | Public; required by Google's consent screen. |
| `GET /more` | Navigation index for narrow viewports. |

## Navigation

Primary: Budget, Accounts, Add, Review, More. Secondary, grouped under
*Analyse*: Household, Overview, Cards, Reports, Query, Schedules, Forecast, Goals, Insurance, Ledgers, Loans,
Portfolio, Net worth, Family handbook, Independence, Tax. Under *Manage*: Payees, Rules, Import, Activity, Health,
Settings.

A view-only member (FAMILY-2) sees only Net worth, Portfolio, Handbook and
Settings, in the sidebar and in the bottom bar alike, and no Add button.

On viewports below 900px the sidebar is replaced by a bottom bar and `/more`;
the budget switcher moves into the header.

## Interface conventions

- Every figure that is derived carries an explanation link.
- Colour is never the only signal; every state carries a word.
- Tap targets are at least 44px; text meets WCAG AA against its actual
  background.
- Wide tables scroll within their own container.
- Three themes: light, dark, system. The theme is applied in the first response.
- Entries waiting on the device (the Add form's write-only queue) show as a
  banner above every page with **Send now**; a refused one offers **Open in the
  Add form** and **Discard**. Nothing read is ever shown from the device.

## Printing

Browser print and save-as-PDF give a document rather than a screenshot of the
app, on every screen; the ones people take to paper also carry a **Print**
button: `GET /tax`, `GET /reports` (loan interest and realised gains by
financial year), `GET /months` and `GET /months/:month/close`,
`GET /net-worth`, `GET /loans/:id` (the schedule in full), `GET /handbook`
(the family handbook, each entry kept whole on its page) and `GET /forecast`
(the what-if forms are left off; the day-by-day list prints open), and
`GET /portfolio/schedule-fa` (with the caveat that it is working figures, not a
filing).

- Black on white whatever the theme. Charts keep the light theme's colours so
  their series stay distinguishable.
- Navigation, header, banners, the digest, toasts, buttons and forms are left
  off. The exception is the tax estimate's inputs, which print as values,
  because the estimate is arithmetic on them.
- Short cards and table rows are not split across pages; table headers repeat
  on each page; collapsed sections print open.
- Only links that leave the app print their address.
- A footer line names the household, the screen and the generated date
  (DD-MM-YYYY, IST). On the tax estimate it repeats "An estimate, not a return,
  and not advice."
- The button is progressive enhancement: rendered hidden and revealed by the
  client script, so without JavaScript there is no button that does nothing.
  The browser's own Print menu gives the same result.

![The tax estimate in print preview](screenshots/print-tax.png)
