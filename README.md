# Pathayam

Envelope (zero-based) budgeting for one Indian household. Self-hosted,
server-rendered, installable as a PWA. TypeScript on Node 24+, SQLite, no
runtime dependencies. Source-available: free to self-host for any
noncommercial use, every feature, no limits ([licence](#licence)).
Try it with no signup at <https://demo.pathayam.app>.

A product of [Flaxvin Technologies](https://flaxvin.tech).

*Pathayam* (പത്തായം) is the wooden granary of a Kerala house: filled once at
harvest, then drawn from carefully through the year.

```
v6.0.0 · 0 runtime dependencies · 97 migrations · 341 routes
```

**Status: production-ready.** Changes collect on the `dev` branch and reach
`main` as releases; each release that changes the app gets a version under
[Semantic Versioning](https://semver.org/). See [CHANGELOG.md](CHANGELOG.md),
the [releases](https://github.com/flaxvin/Pathayam/releases) and
[docs/versions.md](docs/versions.md).

**Upgrading to 6.0.0.** 6.0.0 refuses a few more requests that gave wrong
figures: holding money for next month above Ready to Assign, a backdated loan
prepayment from Ready to Assign that a later month cannot cover,
`restore.js --from-json` while the app may still have the database open, and,
for a view-only member, the jewellery register, employer shares and Schedule
FA. Migration 0097 adds a *REIT or InvIT unit* holding kind, taxed with listed
equity. What to do for each:
[Upgrading to 6.0.0](docs/operations.md#upgrading-to-600). Coming from 4.x or
earlier, read [5.0.0](docs/operations.md#upgrading-to-500),
[4.0.0](docs/operations.md#upgrading-to-400) and
[3.0.0](docs/operations.md#upgrading-to-300) as well.

![The budget screen: the month grid, Ready to Assign, credit-card payment envelopes, and the in-app digest](docs/screenshots/budget.png)

## What it does

- **Envelope budgeting.** Income is assigned to envelopes until nothing is
  unassigned. Envelope balances roll over. Overspending is resolved explicitly,
  under one of two models.
- **Credit cards.** Spending on a card moves cash into that card's payment
  envelope. The interface reports how much of a card balance no envelope is
  funding, and what clears it. A billing cycle the bank moves is recorded from
  the date it applies, and Cards says when an unpaid bill means new purchases
  may attract interest from the day they are made.
- **Accounts and budgets in other currencies.** With `FEATURE_MULTI_CURRENCY`
  on, each budget has a currency and an account can be in another: a dollar
  salary account in a rupee budget, say. Each transaction keeps the bank's
  figure, the rate on its date and the budget's figure, and the budget's figure
  never moves afterwards. Revalue brings an exchange gain into Ready to Assign
  when you choose; net worth shows it at once, on a line of its own. Transfers
  between currencies take both amounts. Rates come from the European Central
  Bank's daily reference rates at 04:00 IST; the Gulf currencies the ECB does
  not publish are worked out from their US dollar pegs, and the Kuwaiti dinar
  comes from a community daily source; the Bulgarian lev, no longer published
  since Bulgaria took the euro, from its fixed euro rate. Thirty-seven currencies, each in
  its own minor unit.
- **Ask an AI about your money.** A built-in MCP server at `/mcp` lets Claude
  (claude.ai, the Claude apps, Claude Code, Claude Desktop), ChatGPT, Gemini
  CLI and other MCP clients answer questions from your household's own
  figures: where the grocery money went, whether to prepay the home loan, or
  the tax under each regime. It is read-only by default. Where the operator
  sets `AI_WRITE` and a member ticks "allow changes", it can also file, split
  and annotate transactions, and suggest new transactions, assignments and
  transfers for the member to approve in Review. It never deletes anything.
  Each connection sees only what its member sees, and masks account numbers,
  UPI IDs, phone numbers and PAN by default. Every question and change is
  logged, and every change can be undone.
- **Indian banking.** Statement PDFs from twelve banks, with passwords derived
  from name, date of birth, PAN, mobile and customer ID, each read in a worker
  thread with a deadline and a memory cap so one heavy file cannot hold up the
  app. UPI narration
  parsing. Reducing-balance and flat loans, rate changes, prepayment
  comparison, EMI conversion (with the 18% GST on each instalment's interest charged as its own card
  line, and the processing fee counted in the plan's cost). CAS import of
  funds, shares and NPS (one balance per PRAN, both tiers, under PFRDA's
  December 2026 scheme names too), with fund mergers recorded without a sale,
  ready for the bank deposits the CAS is due to carry from January 2027. UPI Lite top-ups and
  money from EPFO are proposed as the transfers they are. Realised gains by financial year. Mutual funds,
  and Indian shares and ETFs from NSE's and BSE's end-of-day files, priced
  without any API key and refreshed again every night at midnight IST.
- **Deposits that value themselves.** An FD, RD, PPF or EPF account given its
  terms (principal or instalment, rate, compounding, start and maturity) is
  valued from them through to maturity, and the maturity shows on the account,
  the cashflow calendar and the overview. A newer value entered by hand still
  takes precedence. Leave the rate empty on a PPF or EPF and it follows the
  government's published rate, quarter by quarter, without re-pricing the past.
- **Review before anything lands.** A CSV or statement PDF shows what
  importing it would do before anything is added. The review queue takes one
  row at a time by keyboard, approves a filtered batch behind one confirmation,
  and undoes it as one. A bank alert already filed and its statement line days
  later are offered as one merge that keeps the envelope.
- **Bank alerts by email.** From Gmail (read-only, your own Google keys) or a
  forwarding address, alert emails become rows in Review: UPI payments and
  money received, card spends, NetBanking, IMPS, NEFT and RTGS, ATM
  withdrawals and loan-account credits from HDFC, Axis, ICICI, IndusInd, SBI
  Card and others, Amazon Pay balance spends, and a careful general reader for
  banks with no reader of their own, such as SBI, Kotak and IDFC FIRST.
  Offers, reminders, declines and one-time passwords are left alone.
- **Coming from another app.** YNAB and Actual Budget CSV exports are
  recognised on the import screen and land in Review with their transfers and
  splits intact.
- **Per-member privacy.** A shared household budget plus an optional personal
  budget per member, excluded from the other members' lists, reports, exports,
  activity log and totals. A private loan's payment envelope lives in its
  holder's own budget, and a private payee nobody uses any more is not shown
  to the others.
- **Schedules that split.** A salary into provident fund, tax and what landed;
  rent into rent and maintenance. The first envelope takes whatever the later
  lines do not claim, so a recurring split cannot be quietly wrong every month,
  and marking the schedule paid records a split transaction.
- **Tax estimate.** Income tax under both regimes, side by side, with 80C, 80D
  and the HRA exemption, and capital gains at their own rates rather than at
  slab rates. It is an estimate based on the figures you enter, and is neither
  a tax return nor advice.
  Home-loan interest under 24(b) comes from the loan ledger; TDS, advance tax
  and self-assessment payments are netted to a balance due or a refund; each
  advance-tax instalment is checked against what was paid by its date. Your
  own Annual Information Statement PDF can be uploaded to read its TDS by
  deductor, salary, interest and dividends instead of typing them; only the
  figures are kept, never the file, and only for the member who uploaded it.
  With an AIS, the standard deduction is given on its salary alone, and the old
  regime takes 80TTA or 80TTB on its interest. Without one, the TDS your banks
  are projected to deduct from FD and RD interest is offered into the TDS box.
  REIT and InvIT units are taxed with listed equity under 111A/112A. FY
  2024-25 gains are split at 23-07-2024, and listed bonds held over a year
  are taxed at 12.5%. From 01-04-2026 the year is "Tax year 2026-27", as the
  Income-tax Act, 2025 names it, with each new section number beside the old
  ("80C (s123)"). Sovereign Gold Bonds and buybacks follow Budget 2026's rules,
  and the old regime uses the slabs for the member's age. Slabs are data keyed by financial year, so a year the
  app does not have rates for is refused rather than computed with last year's.
  For the year in progress it shows how much of the ₹1,25,000 s112A exemption
  on long-term listed equity is still unused, and how many units of each
  holding could be sold, oldest lots first, to use it without crossing it.
  Capital losses are set off and carried forward for eight years, holdings at
  a loss are suggested for harvesting while a gain is still taxable, interest
  under 234A, 234B and 234C is worked out, a Form 121 marked on a deposit
  takes its TDS to nil, and the year's dates are listed with their sections.
- **Employer shares and foreign assets.** RSU, ESOP and ESPP grants vest into
  lots at the employer's price, with the perquisite at SBI's TT buying rate
  offered to the tax estimate, foreign dividends counted, and a printable
  Schedule FA helper for the calendar year. NRE, NRO and FCNR accounts are
  tagged, and a *Days in India* screen runs the residence tests.
- **Where the money is heading.** A forecast for the next 3, 6 or 12 months,
  day by day, from schedules, EMIs, card bills, deposit payouts and premiums,
  with each account's lowest point and saved what-ifs that never touch the
  ledger.
- **Indian household registers.** Gold jewellery valued by weight and karat,
  chit funds with their cost or return (and the prize recorded as money in),
  domestic help pay and advances, and a
  gift register for weddings and functions. EPF member IDs across employers
  are listed, with UANs that need merging flagged.
- **Financial independence.** A target based on what the household actually
  spent, measured against the assets that could fund it (your home belongs on
  the net worth statement, not here). It assumes no further earnings, and
  reports the years a locked provident fund leaves uncovered. NPS follows
  PFRDA's exit rules: Tier II counts now, and of Tier I only the share that can
  come out as a lump sum, judged in the rupees of the exit year.
- **Insurance and paper.** A policy register with premiums due, renewals and
  the 80C / 80D they suggest for the tax estimate. A family handbook lists
  every account, investment and policy with its nominee and where its papers
  are, flags what has no nominee, and prints as an "If I'm not around"
  document. A parent or grown child can be added view only, to see net worth,
  investments and the handbook and nothing of the budget. The tax estimate, reports,
  month close, net worth, a loan's schedule, the forecast, the handbook and
  the Schedule FA helper print as documents.
- **Ownership.** One SQLite file in an open format, a complete export and no
  telemetry. No third-party service holds your data unless you connect an AI
  yourself, and none is needed to sign in. Password sign-in is built in, any
  OpenID Connect provider works, and Google is optional.

## Quick start

```bash
npm install
npm run dev                  # http://localhost:8080
```

With 36 months of generated data:

```bash
DATA_DIR=./demo-data npm run demo
DATA_DIR=./demo-data DEMO_MODE=1 npm run dev
```

With Docker:

```bash
docker compose up -d                  # production; requires BASE_URL in .env
docker compose --profile dev up       # development, with the login bypass
```

Configuration, sign-in (password, OpenID Connect or Google), backups and restore: [docs/operations.md](docs/operations.md). A box with no tunnel or proxy in front can serve HTTPS itself, with a Let's Encrypt certificate it renews on its own ([HTTPS without a proxy](docs/operations.md#https-without-a-proxy)).

### Connect an AI

Claude, ChatGPT, Gemini and other MCP clients connect to `<your Pathayam address>/mcp`:

- **claude.ai, the Claude apps, ChatGPT, the Gemini app:** add a custom
  connector with that address. The app sends you to Pathayam to sign in and
  approve it (OAuth 2.1 with PKCE; access lasts an hour and renews). The
  Gemini app offers custom apps only where Google has rolled them out.
- **Claude Code, Gemini CLI, Claude Desktop:** make a token on **Settings →
  API tokens → Connect an AI** (`/tokens/ai`), which shows the command or
  config to paste. These tokens expire after 30, 90 or 365 days.

```bash
claude mcp add --transport http pathayam https://budget.example.in/mcp \
  --header "Authorization: Bearer <token>"
```

Nineteen read-only tools cover the overview, accounts, transactions, the
month's budget, spending, loans and their schedules, portfolio, realised gains,
net worth, the tax estimate, cashflow, the forecast, insurance, the family
handbook, goals, financial independence, *explain this number*, and a
snapshot. With `AI_WRITE=standard`
or `full` and "allow changes" ticked for a connection, seven more tools file,
split and annotate transactions and propose a payee's envelope directly. They
also add transactions, assign money and record transfers: as suggestions
waiting in Review under `standard`, or directly under `full`. Each connection
can make at most 100 changes a day, all shown in Activity, and one button undoes
an AI's whole day
([docs/ai.md](docs/ai.md#changes-an-ai-can-make)). A connection reads as the
member who approved it: the household budget and their own, never another
member's private accounts. Masking of account numbers, UPI IDs, phone numbers
and PAN is on by default per connection, and is best effort. The Connect an AI
page lists every question each app asked (not the answers) and disconnects any
of them.

What an AI reads is sent to that AI's provider. On a self-hosted instance,
nothing leaves unless you connect something. Without connecting anything,
`/export/analysis.json` downloads a summary (a year of budget, spending by
envelope, accounts, loans, portfolio and tax, without the transaction list)
that you can paste into any chat or spreadsheet.

`FEATURE_AI=false` switches AI connections off entirely: `/mcp`, the sign-in
from an AI app, the Connect an AI page and `/export/analysis.json` all answer
404. The hosted Solo plan
runs that way; self-hosted and the Household and Power plans have it on.

## Plans and modules

One variable sets what an instance offers. `PLAN=solo`, `household` or
`power` applies the hosted tier's limits, and leaving it unset is
self-hosted, with everything on except multi-currency, which waits for
`FEATURE_MULTI_CURRENCY=true` on every plan. Each module can also be switched on its own
with `FEATURE_*` (loans, family lending, investments and net worth, deposits,
insurance, goals, tax, reports, schedules, rules, receipts, the three import
paths, Gmail with the deployment's Google client, Gmail with your own Google
keys, API tokens, AI connections, the forwarding address, multi-currency,
chit funds, domestic help and the gift register). `MAX_MEMBERS`
and `BACKUP_RETENTION_DAYS` set the limits. A module that is off disappears
from every page and keeps its data. The full table, with each plan's values,
is in [docs/operations.md](docs/operations.md#plans-and-modules).
A hosted plan also sets `HOSTED`, which adds what the DPDP Rules, 2025 ask
for: a privacy notice each member accepts first, consents withdrawn from
Settings → Your privacy, and erasure on request with 48 hours to cancel
([docs/privacy.md](docs/privacy.md#hosted-instances)).

| | Self-host | Solo | Household | Power |
|---|---|---|---|---|
| Members | unlimited | 1 | 5 | unlimited |
| Backup retention | 14 newest | 30 days | 90 days | 1 year |
| Loans, investments, net worth, employer shares | ✓ | — | ✓ | ✓ |
| Forecast, tax, family handbook, ledgers | ✓ | ✓ | ✓ | ✓ |
| API tokens, AI connections | ✓ | — | ✓ | ✓ |
| Gmail, with your own Google keys | ✓ | ✓ | ✓ | ✓ |
| Gmail, with the deployment's Google client | ✓ | — | — | — |

Gmail works on every plan once a member, or the household, adds a Google
Cloud OAuth client of their own in Settings → Gmail. The secret is sealed with
`SECRETS_KEY` before it is stored. Making the client takes about ten minutes:
[Create your Google OAuth client](https://pathayam.app/guides.html#gmail-keys).

**Deploying: set `SECRETS_KEY` once per instance.** At least 32 characters
(`openssl rand -base64 32`); it seals the Google client secrets and Gmail
refresh tokens the instance stores. Docker: put it in `.env` beside
`compose.yaml` (see [`.env.example`](.env.example)). Fly.io:
`fly secrets set SECRETS_KEY="$(openssl rand -base64 32)" -a <app>`, then
`fly secrets list -a <app>` to confirm. Keep it outside the data volume; losing
it means re-entering Google keys and reconnecting Gmail, nothing more. Details
in [docs/operations.md](docs/operations.md#on-flyio).

**Hosting on Fly.io with machines that stop when idle: set the `WAKE_URLS`
secret.** Scheduled work (backups and their restore check, price and rate
refreshes, a due erasure) runs only while a machine is awake, so the hourly
workflow [`.github/workflows/wake.yml`](.github/workflows/wake.yml) asks each
on-demand instance for `/healthz`. It wakes nothing until `WAKE_URLS` is set,
and logs a warning saying so. In the GitHub repository, open Settings →
Secrets and variables → Actions → Secrets → **New repository secret**, name it
`WAKE_URLS`, and give one base address per line: each on-demand instance
(such as `https://household-name.pathayam.app`) and the demo
(`https://demo.pathayam.app`). Make it a secret, never a repository variable:
a variable is readable by everyone with access to the repository, and an
address can name a household. Details in
[docs/operations.md](docs/operations.md#waking-on-demand-instances).

## Documentation

| | |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Process model, modules, request lifecycle, storage. |
| [docs/data-model.md](docs/data-model.md) | Every table and its columns. |
| [docs/budgeting.md](docs/budgeting.md) | Engine definitions, formulas, overspend models, targets. |
| [docs/accounts.md](docs/accounts.md) | Account kinds, transactions, transfers, splits, reconciliation, accounts in another currency, card billing cycles, UPI Lite. |
| [docs/money-in.md](docs/money-in.md) | CSV, YNAB and Actual Budget, PDF statements, Gmail, the preview before importing, duplicates, rules, the review queue. |
| [docs/loans-and-assets.md](docs/loans-and-assets.md) | Loans, lending, deposits (and the government PPF and EPF rates), insurance, the family handbook, chit funds, domestic help and gifts, gold jewellery, portfolio, employer shares and Schedule FA, the CAS (NPS and deposits), net worth, tax, financial independence. |
| [docs/privacy.md](docs/privacy.md) | Visibility model and enforcement, view-only members, and the DPDP controls on hosted instances. |
| [docs/security.md](docs/security.md) | Authentication, authorisation, headers, input handling. |
| [docs/screens.md](docs/screens.md) | Every route, and what prints. |
| [docs/operations.md](docs/operations.md) | Deployment, configuration, backup, restore. |
| [docs/testing.md](docs/testing.md) | Running and reading the suite. |
| [docs/limitations.md](docs/limitations.md) | Known constraints. |
| [docs/API.md](docs/API.md) | HTTP API and access tokens. |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each release. |

[`docs/archive/`](docs/archive/) holds the original design specification, cited
from source comments by requirement identifier.

## Verification

Three invariants are checked mechanically rather than against expected values:

1. **The accounting identity:** zero residual, in integer paise, for every
   month in every budget:

   ```
   Σ budget-account balances  +  due from other budgets
       =  Σ category balances  +  Ready to Assign  +  held for next month
          +  Σ future assignments  −  unfunded credit absorbed
   ```

2. **Cache against ledger:** every month computed from the rollup cache and
   from the raw ledger, and required to agree.

3. **Statement reconciliation:** a parsed statement's amounts must satisfy the
   bank's own printed opening and closing balances.

A 36-month simulation of a household of four exercises every mutating domain
function and asserts (1) and (2) after each month. Details:
[docs/testing.md](docs/testing.md).

## Screens

| Screen | Route | What you see |
|---|---|---|
| **Budget** | `/` | The month grid: groups, categories, assigned/activity/available, Ready to Assign, the in-app digest. |
| **Accounts** | `/accounts` | Every account with cleared/uncleared/working balances; each opens a register. |
| **Cards** | `/cards` | Every credit card in the order it falls due: what is owed, what is set aside, what has nothing behind it, and the statement and due date when one has been recorded. |
| **Register** | `/accounts/:id` | A running-balance transaction list for one account, with reconcile. |
| **Transaction** | `/transaction/:id` | Edit, splits, tags, owner; raw imported values; full event history; **receipts**. |
| **Add** | `/add` | One form for money in, money out and transfers. Envelopes are a list of lines, the first taking the remainder; an expense must name one, income may leave it blank and land in Ready to Assign. |
| **Move money** | `/move` | Move between envelopes, with a note explaining that this never changes Ready to Assign. |
| **Hold** | `/hold` | Keep part of this month’s Ready to Assign for next month. This is how you move to spending last month’s income. |
| **Review** | `/review` | Everything awaiting a decision: imports, suspected duplicates, uncategorised (filed inline), overspent, unfunded cards, proposed rules, and money you're owed. |
| **Import** | `/import` | CSV paste / statement-PDF upload with password hints; saved mappings; YNAB and Actual Budget exports. |
| **Reports** | `/reports` | Income vs. spend (card purchases counted on the day), spending by category adding up to Out (money filed to no envelope named under the chart, with a link to Review), category trends, tag spend, loan interest by FY, realised gains by FY split by holding period. |
| **Overview** | `/overview` | Runway, due-soon bills, the month at a glance. |
| **Query** | `/query` | The filterable, groupable table; CSV export. Totals are summed over every matching row, not the page you can see. |
| **Search** | `/search` | Everything, from one box, reachable with `/` from any screen. |
| **Schedules** | `/schedules` | Recurring items and the forward cashflow calendar. |
| **Goals** | `/goals` | Long-horizon savings with progress rings. |
| **Loans** | `/loans`, `/loans/:id` | Each loan's real cost, schedule, drift, prepayment calculator, disbursements. |
| **Family lending** | `/family` | Lent / borrowed, derived balances, write-off. |
| **Tax** | `/tax` | Both regimes side by side, capital gains at their own rates, 24(b) from the loan ledger, tax paid netted, and the advance-tax instalment check. |
| **Financial independence** | `/fire` | A target from what the household spent, against the assets that could fund it, and the years a locked provident fund leaves uncovered. |
| **Insurance** | `/insurance` | Policies, premiums and renewals due, 80C / 80D from your policies. |
| **Portfolio** | `/portfolio` | Holdings as units, XIRR, allocation, CAS import, CSV export. |
| **Valuations** | `/portfolio/valuations` | Every hand-valued pot (gold, retirement, anything outside CAS), updated in one sitting, each showing what it was last worth and when. |
| **Net worth** | `/net-worth` | Statement groups, what changed since the last snapshot (in seven parts that add up to the total), and dated history. |
| **Month close** | `/months` | The monthly ritual and closed-month history. |
| **Payees** | `/payees` | Every payee, what it is usually filed as, and merge. |
| **Rules** | `/rules` | Automatic categorisation: what fires, what the app has proposed from your own filing, and a tester. |
| **Categories** | `/categories` | Rename, set targets, reorder with ↑/↓, hide, delete. Payment and goal envelopes are marked *managed by the app*. |
| **Activity** | `/activity` | Every change ever made, and the undo for it. Where later edits touched the same record, the undo shows what it would discard first. |
| **Connect an AI** | `/tokens/ai` | Connect Claude, ChatGPT or Gemini: the MCP address, a token with copy-paste commands, masking per connection, every question each app asked, and disconnect. |
| **Settings** | `/settings` | Household, theme, devices, Gmail connection, statement identity, notification prefs, API tokens, and the version this instance runs with a link to its release notes. |
| **Health** | `/health` | Backup status, restore verification, price feeds, feature flags, error counts. |
| **Terms / Privacy** | `/terms`, `/privacy` | Public and signed out. Google's consent screen requires both before it grants `gmail.readonly`. |

### Screenshots

Captured from a running instance with the 36-month demo household, dark theme.

| Portfolio | Net worth |
|---|---|
| [![Portfolio: holdings as units, XIRR, other assets](docs/screenshots/portfolio.png)](docs/screenshots/portfolio.png) | [![Net worth: statement groups, the change breakdown, and dated history](docs/screenshots/net-worth.png)](docs/screenshots/net-worth.png) |
| **Allocation** | **Loans** |
| [![Allocation: by class, region and currency](docs/screenshots/allocation.png)](docs/screenshots/allocation.png) | [![Loans: real cost, schedule, drift, prepayment](docs/screenshots/loans.png)](docs/screenshots/loans.png) |

| One loan | A rate reset |
|---|---|
| [![One loan: where it stands, how it pays down, and every instalment recorded against the lender's own split](docs/screenshots/loan.png)](docs/screenshots/loan.png) | [![A rate change with both options the lender must offer, priced side by side and selectable](docs/screenshots/loan-rate.png)](docs/screenshots/loan-rate.png) |

| What a prepayment buys | A charge becoming an EMI |
|---|---|
| [![The prepayment comparison: reduce the tenure against reduce the EMI, with the saving on each](docs/screenshots/loan-prepay.png)](docs/screenshots/loan-prepay.png) | [![A card charge with the form that converts it into an instalment plan](docs/screenshots/convert-to-emi.png)](docs/screenshots/convert-to-emi.png) |
| **Accounts** | **Review queue** |
| [![Accounts: cleared / uncleared / working balances](docs/screenshots/accounts.png)](docs/screenshots/accounts.png) | [![Review: imports, duplicates, uncategorised, proposed rules](docs/screenshots/review.png)](docs/screenshots/review.png) |
| **Import** | **Schedules** |
| [![Import: CSV paste and statement-PDF upload with password hints](docs/screenshots/import.png)](docs/screenshots/import.png) | [![Schedules: recurring items and the forward cashflow calendar](docs/screenshots/schedules.png)](docs/screenshots/schedules.png) |
| **Goals** | **Reports** |
| [![Goals: long-horizon savings with progress rings](docs/screenshots/goals.png)](docs/screenshots/goals.png) | [![Reports: income vs spend, category trends, loan interest by FY](docs/screenshots/reports.png)](docs/screenshots/reports.png) |
| **Health** | **Settings** |
| [![Health: backups, restore verification, price feeds, feature flags](docs/screenshots/health.png)](docs/screenshots/health.png) | [![Settings: household, Gmail, statement identity, API tokens](docs/screenshots/settings.png)](docs/screenshots/settings.png) |
| **Categories** | **Overview** |
| [![Categories: targets, reorder arrows, and app-managed envelopes](docs/screenshots/categories.png)](docs/screenshots/categories.png) | [![Overview: runway, due-soon bills, and the month at a glance](docs/screenshots/overview.png)](docs/screenshots/overview.png) |
| **Activity** | **Cards** |
| [![Activity: every change, with its undo and the reason when it has none](docs/screenshots/activity.png)](docs/screenshots/activity.png) | [![Cards: every card in the order it falls due, with what is unfunded](docs/screenshots/cards.png)](docs/screenshots/cards.png) |
| **Query** | **Valuations** |
| [![Query: the filterable, groupable table, with totals over every matching row](docs/screenshots/query.png)](docs/screenshots/query.png) | [![Valuations: every hand-valued pot updated in one sitting](docs/screenshots/valuations.png)](docs/screenshots/valuations.png) |
| **Tax** | **Insurance** |
| [![Tax: both regimes side by side, capital gains, tax paid and the advance-tax instalments](docs/screenshots/tax.png)](docs/screenshots/tax.png) | [![Insurance: policies, premiums due and the 80C / 80D they suggest](docs/screenshots/insurance.png)](docs/screenshots/insurance.png) |

Every figure, name and account number is generated. No real financial data
appears in this repository.

To regenerate after a UI change:

```bash
DATA_DIR=./demo-data npm run demo
DATA_DIR=./demo-data DEMO_MODE=1 PORT=8080 npm run dev
node docs/dev/capture-screenshots.mjs --port 8080
```

It drives headless Chromium over the DevTools protocol with no driver library,
signs in through the demo or development door, and removes the deployment
banner so the images document the application rather than the instance.

### Charts

Every chart is server-rendered inline SVG. There is no client-side charting
library; the CSP forbids third-party script. Charts follow the theme and each
sits beside the same figures as text.

| Allocation: donuts by class, geography and currency |
|---|
| [![Portfolio allocation as donut charts by asset class, geography and currency](docs/screenshots/charts_allocation.png)](docs/screenshots/charts_allocation.png) |

| Loans: the amortisation curve and tranche drawdown | Reports: income vs spend, net saved |
|---|---|
| [![A loan's projected balance falling to zero over its remaining schedule](docs/screenshots/charts_loan.png)](docs/screenshots/charts_loan.png) | [![Grouped income-versus-spending bars and a net-saved line by month](docs/screenshots/charts_reports.png)](docs/screenshots/charts_reports.png) |

| Schedules: the next 60 days of cashflow | Goals: progress rings |
|---|---|
| [![A forward cashflow calendar over the next sixty days](docs/screenshots/charts_cashflow.png)](docs/screenshots/charts_cashflow.png) | [![A savings goal drawn as a progress ring against its target date](docs/screenshots/charts_goals.png)](docs/screenshots/charts_goals.png) |

Reports carries four more that are easier to read in place than cropped out: a
spending **treemap**, a GitHub-style **spending calendar** heatmap, a **Sankey**
of where the month's money went, and a **sparkline** per category. Net worth adds
an asset-composition donut and a net-worth-over-time line. All of them are in the
full-page [Reports](docs/screenshots/reports.png) and
[Net worth](docs/screenshots/net-worth.png) captures.


---

## Limitations

Fully listed in [docs/limitations.md](docs/limitations.md). The principal ones:

- Past months are recomputed from current data rather than frozen; closed months
  record their figures.
- No bank API connections and no SMS parsing.
- No offline mode beyond the Add form, which keeps an entry on the device until
  the signal returns; everything else requires the server.
- Payee names extracted from some statement PDFs contain spaces inside words.
- The app does not encrypt the database file itself; encryption at rest comes from the disk (an encrypted volume on the hosted service).

## Contributing

```bash
npm run typecheck
npm test
```

Both must pass. New behaviour requires a test that fails without it. Changes
affecting money must leave the accounting identity closing.

Contributions are licensed to Flaxvin Technologies so the licence can be
granted on other terms where needed. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Supporting the project

Pathayam is free to run yourself and always will be. If it saves you money or
time and you would like to put something back:

<img src="docs/img/upi-qr.png" alt="UPI QR code for febinnizar-1@okaxis" width="180" height="180">

**UPI:** `febinnizar-1@okaxis` — or
[tap to pay](upi://pay?pa=febinnizar-1@okaxis&pn=Flaxvin%20Technologies&cu=INR) on a
phone with a UPI app installed.

Entirely optional. Nothing in the software is gated behind it, no feature
depends on it, and nothing asks you for it again. Contributions are a thank-you
to the author rather than a purchase — you get no goods, service or support in
return, and they are not tax-deductible.

## Licence

[PolyForm Noncommercial License 1.0.0](LICENSE.md).

You may use, change and share it **for any noncommercial purpose**: your own
household, study, research, a hobby project, a charity, a school or a
government body. All of this is permitted, with no limits.

**Commercial use is not permitted** under this licence. That includes running it
inside a business, using it to keep the books of a company or a freelance
practice, and offering it to anyone else as a product or service. If you want
to use it commercially, ask: <hello@flaxvin.tech>.

Pathayam is source-available, and the noncommercial limit does not expire.
