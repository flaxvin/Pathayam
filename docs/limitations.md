# Limitations

Known constraints of the current build.

## Budgeting

**Past months are recomputed, not frozen.** Viewing an earlier month applies
current data, including assignments made in later months. A past month's Ready
to Assign can therefore read lower than it did at the time. Closed months record
their figures in `month_closes`, which is the durable record. See
[dev/01-engine-derivation.md](dev/01-engine-derivation.md) §4.

**A budget spans at most a hundred years.** The engine walks every month from
the first one with data, and stops after 1,200. A month beyond that is refused
by name (whether you view it or assign money to it) rather than shown with the
last month the walk reached. So is an assignment that would stretch the walk past
it.

**One household per deployment.** There is no multi-tenancy. Two households need
two deployments.

**Overspend model is household-wide.** It cannot differ per budget or per
envelope.

## Projections

**The independence projection is arithmetic, not a forecast.** It extrapolates
a trailing window of spending forward unchanged and applies a fixed real return
every year. Real markets arrive in a sequence, and retiring into a bad first
decade fails on the same average return that succeeds arriving later. This
sequence-of-returns risk is not modelled, and no safe-withdrawal figure removes
it.

**Spending is assumed to stay as it is.** A loan that finishes, a child, a
parent needing care, or a move all change the target, and none of them are
projected. The trailing window is the only input.

**No tax.** Withdrawals are treated as spendable in full. Capital gains on
redemption are not deducted from the corpus, so a portfolio of equity held
outside a retirement account will not stretch quite as far as the figure
suggests.

**A short history scales up whatever it has.** With less than a year of data
the window is annualised from the days that exist (history starts at the first
transaction or the first budget or card account opened, whichever is earlier).
The screen says so, but one unusual month still moves the target a long way.

**Investing is not spending.** Units bought through the portfolio are left out
of the spending the target is built on, even when paid from an envelope, and
out of every other spending figure too (Reports, the Overview and its runway,
the month close). An
investment made any other way, such as a transfer to a tracking account filed
to an envelope, still counts as spending.

## Deposits

**One rate for a deposit's whole life.** A PPF's or EPF's rate is reset by the
government each quarter or year; a deposit's terms carry one rate, and changing
it re-prices every past day too. Net worth snapshots already written keep the
figure they were taken with.

**No interest after maturity, and no renewal.** A matured deposit is held at
its maturity value until somebody records what happened to the money. A bank
pays a savings rate on an overdue deposit and may renew it automatically;
neither is assumed. Nothing is posted at maturity.

**Interest paid out is not projected.** A deposit paying its interest out is
worth its principal; the payouts do not appear on the cashflow calendar unless
they are entered as a schedule.

**A retirement balance created in Portfolio cannot take terms.** Its register
cannot hold contributions. Track a PPF or EPF whose value should be computed as
an "Other asset" tracking account instead.

**Tax deducted at source is not modelled.** The computed value is gross.

## Tax

**It is an estimate, not a return.** Arithmetic on figures the person enters,
under the slabs the app carries. It files nothing, it is not advice, and it is
not a substitute for an accountant.

**What it does not model**, each of which changes the answer: marginal relief
on surcharge, so a figure just over ₹50 lakh, ₹1 crore, ₹2 crore or ₹5 crore
is overstated; losses set off between heads or carried forward, and a let-out
house's loss and rent; clubbing; foreign income and treaty relief; presumptive
schemes under 44AD and 44ADA; and interest under 234A, 234B and 234C, which
the screen names and does not compute.

**Marginal relief on the new regime's 87A limit is worked out (TAX-4).** Just
over ₹12,00,000 of total income the full rebate is gone, and the tax on slab
income is cut so that it is no more than the income over ₹12,00,000: ₹12,10,000
taxable pays ₹10,000 plus cess, ₹10,400, rather than ₹63,960. The relief runs
out at about ₹12,70,588 and shows on the screen as its own line. It applies to
FY 2025-26 and FY 2026-27 alike (s87A as amended by the Finance Act 2025, and
s156 of the Income-tax Act, 2025). Capital gains at special rates count toward
the ₹12,00,000 but their tax is never relieved; where the Act leaves the
comparison open, the estimate compares only the slab tax with the income over
the limit, which never understates. The old regime has no such relief: its
₹5,00,000 limit is a cliff.

**The old regime's slabs follow age (ENGINE-P2).** The date of birth saved
under statement passwords in Settings picks the table: under 60, nothing on
the first ₹2,50,000; 60 to 79 at any time in the year, nothing on the first
₹3,00,000; 80 or over, nothing on the first ₹5,00,000 and no 5% slab. A
61-year-old with ₹8,00,000 taxable is shown ₹72,800 rather than ₹75,400, and
the change can tip which regime is lower. Somebody born on 1 April counts as
60 or 80 on the 31 March before (CBDT Circular 28/2016). The old regime's card
names the table it used. Limits of this:

- **With no date of birth saved** the under-60 table is used and the card says
  so, which can only overstate a senior's tax.
- **Residence is assumed**: the higher tables are for a resident.
- **The new regime** has one table for every age, so nothing changes there.
- **Checked** on 02-12-2026 against the department's "Tax Rates" page for
  FY 2025-26 (AY 2026-27). FY 2026-27 carries the same tables, as the Finance
  Bill 2026 left the rates alone; that was read on 01-12-2026.

**Home loan interest under 24(b) is carried from the ledger (TAX-1).** A loan
marked as for a house its owner lives in contributes the interest accrued in
the financial year (each instalment's interest spread over the days it pays
for, with instalments not yet recorded taken from the projected schedule) to
its holder's estimate, old regime only (s115BAC allows none under the new),
capped at ₹2,00,000 across every such house. The cap is keyed by year with the
slabs. A let-out house's interest is shown and not deducted. Not modelled:
interest before construction is finished (claimed in five parts from the year
it is; a loan typed "under construction" is not carried), the ₹30,000 limit on
a loan taken before April 1999 or for repairs, and a joint loan's split between
co-borrowers: the whole loan is carried to its holder, and each borrower's
share is entered as an override. Where any of the figure is not the lender's
own split it is marked estimated; the lender's certificate is the number to
use, entered in the same box. Figures as retrieved on 22-10-2026 from secondary
sources (the department's site was not reachable to check against).

**Tax already paid is netted (TAX-2).** TDS for the year is one figure, typed
from Form 16 or 26AS (nothing is read from either) or offered from the member's
Annual Information Statement, and advance and self-assessment tax are entered a
challan at a time. Each regime's estimate, less all three, is shown as a
balance to pay or a refund.

**The Annual Information Statement is read from its PDF (TAX-AIS).** A member
uploads their own AIS on the Tax page; the app reads TDS by deductor, salary,
interest (savings bank, deposits, other), dividends and the sale value of
securities, keeps those figures (never the file, the PAN, the name or any
account number), and offers the TDS and the salary, interest and dividends into
the form, raising a figure and never lowering it, saved only with the form.
Checked against the department (retrieved 13/14-11-2026): the AIS downloads as
PDF, JSON or CSV; the PDF's password is the PAN in lower case followed by the
date of birth as DDMMYYYY; the category names are the AIS Handbook's (v2.0,
March 2022). What is not modelled:

- **The JSON and CSV downloads.** The JSON's fields are not published anywhere
  the app could check, and it is a file for the department's own offline
  utility, opened with a different password (the PAN in capitals). Only the PDF
  is read.
- **The PDF's layout is checked against real statements** for 2024-25,
  2025-26 and 2026-27 (14-11-2026): part headings ("Part B1-Information
  relating to tax deducted or collected at source" and the rest), the category
  headings above each table, information lines with their detail tables, the
  page band, and from 2026-27 the "Tax Year (T.Y.)" heading and the Income-tax
  Act, 2025's codes (TDS-392, TDS-393(1)…). Those statements were saved from
  the portal through a browser; a PDF downloaded straight from the portal may
  place its text differently [inferred]. A line of another shape is counted as
  not read rather than guessed at. Only a detail row marked Active adds to TDS.
- **Parts not read:** TCS, payment of taxes, demand and refund, and every other
  category (rent, cash deposits, purchases, foreign remittances and the rest).
  Each shows on the page as not used, with its amount where it had one, or as a
  count of lines. TCS lines (codes TCS-206C…) sit in the same part as TDS and are
  counted as not read under their own name; tax collected is never added to the
  TDS offered. A line in that part of a kind this does not read keeps its TDS
  only when its code says TDS.
- **Duplicates** are handled as the Handbook describes: the same income reported
  by one bank or company twice (with its TDS and in its SFT return) is counted
  once, at the higher figure. Two names for one source that differ by more than
  a bracketed code are taken as two sources.
- **The taxpayer's feedback on the AIS** (marking a line wrong or a duplicate on
  the portal) is not seen; the figures are as printed.
- **Securities sold** are shown beside the sale proceeds this app recorded for
  the member's own holdings, as a hint to reconcile. The capital gains in the
  estimate still come only from the sales recorded here. Proceeds here are
  after charges; the AIS's are the sale consideration.
- **Ownership** is checked against the PAN saved for the member under statement
  passwords; with none saved the import goes ahead with a warning. One member
  cannot import, see or remove another's AIS.
- **The demo refuses the upload**, because an AIS is a whole tax year of
  somebody's figures and the demo is public.

**With an AIS, the estimate knows which income is salary (DECA-1).** The saved
gross is split each time the page is drawn, and nothing new is stored: salary
is at least the AIS's salary, plus anything typed above the AIS's figures
(income the AIS does not know of, taken as salary as before); the rest is the
AIS's interest and dividends. The standard deduction is "₹75,000 (₹50,000
old regime) or the amount of salary, whichever is lower", so it is capped at
that salary and interest and dividends get none. Under the old regime the
AIS's interest takes 80TTB (bank, post-office and co-operative deposit
interest, savings and fixed, up to ₹50,000) when the date of birth saved under
statement passwords makes the member 60 or over at any time in the year, and
80TTA (savings-bank interest only, up to ₹10,000) otherwise; with no date of
birth saved it takes 80TTA and says so. The new regime allows neither. Limits
of this:

- **Without an AIS** the whole gross is still taken as salary, and 80TTA or
  80TTB belong in "Other deductions".
- **Counted twice** if a member has an AIS *and* typed 80TTA into "Other
  deductions": the stored figure cannot say what it holds, so the hint beside
  it asks for it to be taken out.
- **While "Use these figures" is pending**, the estimate is still on the saved
  gross; the split applies once the form is saved.
- **Residence is assumed**, as elsewhere in the estimate (80TTB is for a
  resident senior citizen). Somebody born on 1 April counts as 60 on the
  31 March before (CBDT Circular 28/2016).
- **FY 2026-27** carries the same limits. The ₹50,000 senior-citizen deduction
  under the Income-tax Act, 2025 (s153(1)(b), normal regime only) was checked
  on 21-11-2026; the ₹10,000 savings-interest deduction's place in that Act
  could not be read and is taken as unchanged.

**Advance tax is measured against what was paid (TAX-3).** Where the year's
tax under the lower regime, less TDS, is ₹10,000 or more, the four instalments
(15%, 45%, 75% and 100% by 15 June, 15 September, 15 December and 15 March)
are shown with what was paid by each date and any shortfall. The threshold and
dates are keyed by year; they are unchanged under the Income-tax Act, 2025.
Nothing is scheduled or reminded. Where the date of birth in Settings makes the
member 60 or over at any time in the year, the instalments give way to one
sentence: a resident senior citizen with no business income pays no advance
tax (section 207; section 403 of the Income-tax Act, 2025 from FY 2026-27).
The app models no business income, so it does not ask; somebody 60 or over
who does have business income still owes advance tax, and the page does not
show it.

**Section 80D is modelled as the Act has it** (old regime only): premiums for
yourself, spouse and children up to ₹25,000 (₹50,000 where one of them is a
senior citizen), and premiums for parents as a second deduction up to ₹25,000
(₹50,000 for a senior parent), so up to ₹1,00,000 in all, with preventive
check-ups counted up to ₹5,000 across both, inside each group's ceiling. An
uninsured senior's medical bills are entered in that group's premium figure,
under the same ceiling. A declaration saved before migration 0059 had one 80D
figure; it is kept as the self-and-family one, and the parents' part has to be
entered again.

**Capital gains are computed, with caveats.** Realised gains from the portfolio
are sorted by asset class and holding period and taxed at their own rates:
12.5% above ₹1,25,000 on long-held listed equity (112A), 20% on short-held
(111A), 12.5% on gold, property and foreign shares held over 24 months (112)
(12 months for a gold or international ETF listed in India, as for any listed
unit) and on debt-fund units bought before 1 April 2023 and held as long,
slab rates on other debt (s50AA) and on those held shorter. A share whose instrument
is international (or, with no region set, not in rupees) is never 111A/112A,
which are for equity listed in India. Listed equity bought before 1 February
2018 is grandfathered (its cost is the higher of what was paid and the lower
of its price on 31 January 2018 and the sale proceeds) where a price for that
day is recorded on the instrument; where none is, the parcel is reported as
unplaced rather than taxed on its whole gain. "Over 12 (or 24) months" is counted in calendar months, as the Act
words it, not days. Bought 2024-02-28 and sold 2025-02-28 is exactly twelve
months and so short-term, though it is 366 days. The sale preview, the
gains report and the estimate all use the same test. What the app cannot
place, it refuses to place: an instrument with no
asset class, a hybrid fund (whose treatment turns on an equity ratio not
tracked here), and a sale with no recorded lots are excluded from the
computation and reported on the screen instead of being guessed into a bucket.
A gain is the account holder's: a member's estimate takes sales from the
accounts they are named holder of, whoever else can see them. A sale in an
account with no holder is the sole member's in a one-member household and is
otherwise reported as unplaced until a holder is named.
Listed bonds held more than 12 months are taxed at 12.5% under 112 with no
indexation; an unlisted bond, or one whose listing has not been recorded, is
taxed at slab rates whatever the holding period (s50AA), because guessing
"listed" would understate the tax. Bonds are marked listed on the instrument.
An Indian share marked not listed on a recognised stock exchange is never
111A/112A: it is long-term after 24 months, then 12.5% under 112 without
indexation and with no ₹1,25,000 exemption (20% with indexation before 23 July
2024, reported rather than computed), and slab-rated before that. A share whose
listing is not recorded is taxed as listed.

**FY 2024-25 is split at the sale date.** The Finance (No. 2) Act 2024 changed
the rates part-way through the year, so a sale is taxed by the rules in force
on the day it was made. Before 23-07-2024: 15% under 111A, 10% under 112A and
20% with indexation under 112, with gold, fund units and listed units other
than equity long-term only after 36 months. From 23-07-2024: 20%, 12.5% and
12.5% without indexation. The ₹1,25,000 112A exemption applies to the whole
year, on either side of the date. A gain held long and sold before the date
that would take indexation under 112 (a listed bond's included) is reported
as not computed rather than taxed: the app does not carry the cost inflation
index and will not invent one. The gains rates are keyed by year like the
slabs; a sale in a year the app has no rates for (it has 2024-25 to 2026-27)
is refused rather than given another year's.

The tax page's "tax-free long-term gains" card (HARVEST-1) is arithmetic on
stored prices, not advice. Its "sell up to" figure follows the app's FIFO and
stops before any short-term lot; it uses the last stored price (dated, and
marked when stale), and leaves out exit loads, STT and brokerage, and any
short-term loss that could absorb the gain. It covers only listed equity and
equity-classed funds and ETFs priced in rupees, in accounts the member is named
holder of; unlisted shares, hybrid funds, international holdings, anything
without a price, and a lot bought before 01-02-2018 with no 31-01-2018 price
are listed as left out. Whether a fund is "equity-oriented" under s112A is
taken from the asset class the household set, not from the fund's portfolio.
A fund chosen from the scheme search starts with the class AMFI's category
settles: an "Equity Scheme" as equity, a "Debt Scheme" as debt. Hybrid, index
and fund-of-fund schemes start unclassified, because their treatment turns on
what they actually hold.
Buying back after selling is the person's choice; the card says nothing about
it.

Losses are floored at zero per bucket rather than set off between heads, so a
year with losses is overstated. The gains are measured against the rest of the
person's income the way the Act does it: the 87A ceiling and the surcharge
band are tested on total income including them; where other income is below
the basic exemption, the unused part is set against 111A, then 112, then 112A
gains (the order most favourable to the person; the Act fixes none); 87A never
relieves 112A tax, and under the new regime relieves no special-rate tax at
all; and the surcharge on special-rate tax stops at 15%. The basic-exemption
adjustment assumes a resident, and under the old regime it uses the age table
the date of birth chooses (₹2,50,000, ₹3,00,000 or ₹5,00,000).

**Income is not derived from the ledger, only prefilled.** Income is
prefilled from money that arrived in visible budget accounts, which is not
taxable income (money a loan paid in, and a sale's proceeds, are left out): it misses a salary paid
elsewhere and includes receipts that are not income at all. Deductions are entered, never inferred. The standard
deduction is set only against the gross income entered, which is the only
salary the estimate knows, and never exceeds it. Gains alone earn none. The loan
interest report is still not carried in: it is cash paid across every loan. What
is carried is the accrued interest of loans marked as for a house, above.

**Charges are not interest.** A prepayment penalty or a foreclosure charge is a
cost of closing early, not interest on borrowed capital, and the interest report
excludes both. It did not always: the prepayment charge was stored with its
whole amount in the interest column, so a ₹2,000 penalty on a loan that had paid
no interest was reported as ₹2,000 of interest for the year, and counted twice
in the total cost of borrowing, once as interest and once as a fee. Fixed, with
migration 0042 correcting rows already written that way.

**Policy premiums are suggested, never declared for you.** The tax page offers what the
premiums of a member's own policies (those they are named holder of) come to
in the year, per 80C / 80D group: every premium falling due in the year,
paid or not. A life policy's premiums count only up to 10% of the sum
assured in a year (20% for a policy issued before 1 April 2012), as 80C
allows; the 15% share for a person with a disability is not modelled. It does not spread a multi-year health premium across the years
it covers, cannot tell a premium paid in cash (which 80D excludes), and knows
nothing of 80C's other items. Applying it raises each figure to the policies'
and never lowers one; nothing is saved until the form is. A household policy
with no holder is nobody's deduction until one is named.

**Rates go stale.** Slabs change with each Finance Act. A year the app does not
have is refused rather than computed with the previous year's, and the health
page reports when the current financial year is newer than the rates carried.

## Prices

**Indian shares and ETFs at the day's close, not live.** The exchanges' end-of-day
files are read once each is published (after 18:00 IST); there are no intraday
prices. A share is matched by ISIN or exchange symbol only, never by name, and
one not traded on the latest day is not in that day's file, so it keeps its
last price with that price's date. NSE is read first; a share listed on both is
priced at NSE's close. Debt and other segments' files (bonds, derivatives) are
not read. The download URLs and columns were verified on 13-11-2026; if an
exchange changes them, the fetch fails with a stated reason and the last price
stays.

## Currency

**Rupee by default.** `FEATURE_MULTI_CURRENCY` is off unless set. With it off,
every budget and every budget account is in the base currency, and the screens,
files and AI answers are exactly as they were before the module existed.

**One currency per budget.** With the module on, a budget has a currency, picked
when it is opened (rupees unless you choose otherwise). Every envelope, Ready to
Assign, target and report in that budget is in it. An envelope cannot hold a
different currency from its budget. The currency can be changed in Settings only
while the budget has no transactions, opening balances or assignments.

**An account may differ from its budget.** A dollar account can fund a rupee
budget. Each transaction keeps the bank's figure, the rate on its date and the
budget's figure, and the budget's figure never moves afterwards, so a rate that
changes later does not quietly change last month. The register shows the bank's
balance with the budget's beside it, and reconciliation is in the bank's
currency. The gap between the two (what the dollars were worth when they came
in against what they are worth now) stays out of the budget until you choose
**Revalue**, which posts it to Ready to Assign as one dated line.

**Moving money between currencies.** A transfer or card payment between two
currencies takes both amounts, what left and what arrived, and shows the rate
they imply. Approving one line of such a transfer from an imported statement is
refused, because the statement has only one of the two figures.

**Across budgets.** A commitment envelope, filing a purchase into another
budget and paying its card only work between budgets in the same currency. Net worth adds
everything up in the household's base currency at today's rate, with the
difference against what the foreign balances were booked at shown on a line of
its own, marked not yet realised.

**Totals across budgets.** Net worth, the Overview's net-worth figure, the
allocation view and the AI connector's spending and cashflow totals add every
budget up in the base currency at today's rate. Each names the rates it used
with their dates; a rate older than five days is marked stale, and a missing
one is counted at 1 and marked too, as net worth does. One budget's own figures
(its Ready to Assign, its spending, its cashflow) stay in that budget's
currency. The household and reports screens are one budget each and are not
converted.

**Changing an account's currency.** It can change while the account is empty:
no opening balance and nothing recorded in it (transactions, deleted ones
included since undo can bring them back, schedules, statements,
reconciliations, valuations, imported rows). After that it is fixed. Schedules
in a foreign account post at the rate on the day they post.

**Minor units.** Amounts are whole minor units of their currency: yen and won
have none, the Gulf dinars three. A conversion rounds half to even, once, when
the amount is entered.

**Missing rate.** Where no rate exists for a pair, a valuation is carried at 1
and marked stale rather than dropped. Entering a foreign transaction with no
rate stored on or before its date is refused until you type one. A purchase or sale of a
foreign instrument is refused the same way.

## Import

**Payee names from PDF statements can contain spaces inside words.** Some
statement generators draw a single word as several positioned text runs; the
layout pass places each at the column its position implies, which can insert a
space. Roughly 29% of payee names extracted from one real corpus are affected,
for example `Fino P A Ym` for `Fino Pay`. Dates, amounts and table headers are read
correctly despite this; the residue is cosmetic and affects payee grouping.

The information needed to reconstruct the original word boundaries is not
present after layout. Approaches evaluated and rejected are recorded in
[archive/18-second-top-down.md](archive/18-second-top-down.md).

**Scanned statements cannot be read.** A PDF with no extractable text is
refused with an explanation. Use the bank's CSV.

**Some banks require a detail beyond name, date of birth and PAN** to derive a
statement password: SBI account statements need the registered mobile (its
last five digits); SBI Card and Canara need the card's last four, recorded on
the account; HSBC needs the card's last six, saved in Settings; Axis and HDFC
account statements need the customer ID, saved in Settings; ESAF needs the
registered mobile (its last four). Without them the file cannot be opened. For
each of these but ESAF, which the app does not recognise as a bank, the
interface (Gmail import's notice included) says which detail is missing.

**Importing from YNAB or Actual Budget brings transactions only.** Budget
assignments, goals and targets are not read: they were worked out against the
other app's own balances and months, and copied into envelopes they would
count the same money twice. Amounts are taken as written, in whatever currency
the other budget used. Nothing is converted. "Starting Balance" rows are left
out, since a Pathayam account has its own opening balance. Actual Budget's
column names are from memory of its export code, not checked against a file
it produced, so its columns are found by name and most are optional
[unverified]. An account is never created by an import: one without a
counterpart is left out until it is added, and the file imported again.

**No bank API connections.** There is no consumer open-banking surface in India
usable by a self-hosted application, and the application does not automate bank
logins.

**No SMS parsing.** It would require a device-side agent to forward message
bodies. iOS does not permit reading SMS at all.

**Gmail ingestion is opt-in and read-only**, restricted to recognised sender
addresses. The fetch loop is tested against a stubbed Gmail; against Google
itself it cannot be tested automatically, because that requires a live grant.

## Offline and sync

**No offline mode, except for entering a spend.** The application is
server-rendered and requires the server for everything it shows. There is no
local replica, no read cache, no service worker and no sync protocol. Installing
it as a PWA gives it an icon and a standalone window, not offline operation.

**The Add form can be used without signal** (`10` §3.7). An entry that cannot
reach the server is kept on the device with its idempotency key and sent when
the connection is back; a count shows on every page until it has gone. Its
limits:

- Only the Add form, and only with JavaScript. Transfers, edits, assigning and
  every other write still need the server.
- The page has to be open: there is no service worker, so nothing is sent in
  the background. It sends on the next page load, when the browser reports the
  connection is back, every thirty seconds while a page is visible, or on
  "Send now".
- The page itself has to have loaded once. With no signal at all, a fresh tab
  shows the browser's own offline page, not the form.
- The entry is checked when it arrives, against the budget as it is then. A
  refusal is kept with the server's message to correct or discard.
- An entry kept for more than six days is no longer sent automatically, because
  the server forgets idempotency keys after seven; the person is asked to check
  it was not already recorded.
- It is stored unencrypted in the browser, readable by anyone with the unlocked
  device until it is sent. Signing out clears it, and another member signing in
  discards it unsent.

## Scale

**Single process, single SQLite file.** Suitable for a household's ledger over
many years. There is no horizontal scaling story and none is intended.

**The rollup cache bounds month-opening cost**, but a query across the full
history reads the full history.

## Security boundaries

**The application does not encrypt the database file itself.** Encryption at
rest comes from the storage underneath: an encrypted volume on the hosted
service, your own disk encryption when self-hosting. Anyone with a decrypted
copy of the file has everything.

**Privacy between members is not an adversarial boundary.** It separates people
who trust each other and want some things kept personal. Any member can see the
household budget in full.

**No protection against a compromised host.** Sessions, tokens and data are all
readable with root.

## Operational

**Backups are local unless configured otherwise.** The scheduled job writes to
`BACKUP_DIR` on the same volume and verifies a restore. Copying backups off the
machine is the operator's responsibility.

**`HEARTBEAT_URL` is the only mechanism that can report the deployment being
down**, because every other alert originates from the deployment itself.

**Migrations are one-way.** There is no down-migration. Recovery from a bad
upgrade is restoring a backup.

## Interface

**No native mobile application.** The web interface is responsive and
installable.

**Printing is the browser's, not a generated PDF.** The tax estimate, reports,
month close, net worth statement and a loan's schedule print cleanly (black on
white, no navigation or controls, page numbers, a footer naming the household
and the date) through browser print or save-as-PDF; see
[screens](screens.md#printing). There is no server-side PDF, no letterhead, and
page breaks are the browser's best effort: a card taller than a page still
splits, between table rows. Page numbers need a browser that supports `@page`
margin boxes (current Chromium does); others print without them. Exports for
other software are CSV and JSON.

**English only.** Indian number formatting (lakh, crore) is used throughout for
figures.
