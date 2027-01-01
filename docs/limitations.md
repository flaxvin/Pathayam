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

**The cash-flow forecast is what is scheduled, nothing more.** It projects
schedules, loan instalments, card bills, deposit interest paid out, insurance
premiums and the member's own advance tax. Spending nobody scheduled (groceries
paid by UPI, say) is not in it, so an account with no schedules on it stays
flat. A card's bill, a deposit's interest, a premium and advance tax are not
tied to one account and count in the total only. A premium is left out when a
schedule already pays the policy's envelope, and an overdue premium is not
projected. Advance tax is the current financial year's instalments from the
Tax screen's estimate; a 12-month look does not guess the next year's. A loan
rate change dated ahead applies from the first instalment due on or after its
date, not part-way through the month. A budget kept in another currency is
projected in that currency, account by account, without converting.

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
transaction or the first budget or card account opened, whichever is earlier; a
transaction dated before its own account's opening date does not count, and
the buffer's thirty days of ledger are reckoned the same way).
The screen says so, but one unusual month still moves the target a long way.

**Investing is not spending.** Units bought through the portfolio are left out
of the spending the target is built on, even when paid from an envelope, and
out of every other spending figure too (Reports, the Overview and its runway,
the month close). An
investment made any other way, such as a transfer to a tracking account filed
to an envelope, still counts as spending.

**The NPS pension is not counted.** The share of an NPS that must buy an
annuity is left out of the corpus, and the pension it pays is not added as
income either. The exit rule is judged on Tier I projected to the unlock age
at the assumed real return and inflation (today's balance when no age is
given), not on the balance actually reached at exit, and the projection does
not assume continued contributions. The ₹8 lakh and ₹12 lakh lines are taken
as fixed for good; if PFRDA raises them, the rule picked here is too strict.

**Loans against NPS are not modelled.** PFRDA's December 2025 rules let a
regulated lender take a lien of up to 25% of the subscriber's own
contribution. A loan like that can be tracked as an ordinary loan; nothing
reduces the NPS balance or its exit split for it, and this app does not know
how much of the balance was the subscriber's own contribution.

## CAS: NPS and bank deposits

**The deposits layout is a guess.** No depository had published how bank
deposits will appear in the CAS when this was written. Anything the reader does
not recognise is listed as not read rather than imported, so a different layout
shows up as a list of unread lines, not as wrong figures. A deposit row whose
amounts are printed in whole rupees ("100000", with no paise) is one of them:
it is listed with the reason, never skipped without a word.

**NPS: holdings only, and no cost.** A CAS gives units and NAV, so NPS schemes
are a dated snapshot, not lots: there is no gain, XIRR or tax figure for them.
NPS transactions in the statement are not imported. The NSDL layout of the NPS
section has not been seen.

**A deposit's rate and maturity are not saved as terms.** The statement does
not print a start date, which the deposit arithmetic needs. They are shown on
the review; add the terms on the account to have its value worked out.

**A savings or current account not already here is not added.** Add it under
Accounts with its last four digits.

**A deposit is linked only on a clear match.** One entered without its account
number is offered as a link only when the bank and the principal, maturity date
or amount agree, and only when one account fits. Otherwise it is added as new
or left for you, so a duplicate is still possible when the figures differ.

**A scheme merger cannot be undone**, and one whose two sides are not both in
the same statement is not recorded: add it on the holding by hand.

**NPS renames are paired by the fund manager's first word** when no scheme ID
is printed. A fund house whose new short name is not the first word of its old
name ("ABSL" for Aditya Birla Sun Life) pairs only when it is the one scheme
left in that tier.

## Deposits

**The government rate table is updated by release.** A PPF or EPF can follow
the government's rate, quarter by quarter (see loans-and-assets.md), but the
table is data in the code: a new quarter's rate counts only once a release adds
it, and until then the last known rate is assumed and the page says so. A
deposit with its own rate still has one rate for its whole life, and changing
it re-prices every past day too. Net worth snapshots already written keep the
figure they were taken with.

**Electronic Gold Receipts are priced by hand.** Gold ETFs are priced each
evening from the NSE and BSE closing files. EGRs trade in NSE's separate EGR
segment, whose prices are in a file of their own that is not read; add an EGR
as a commodity holding (it counts as gold) and enter its price.

**No interest after maturity, and no renewal.** A matured deposit is held at
its maturity value until somebody records what happened to the money. A bank
pays a savings rate on an overdue deposit and may renew it automatically;
neither is assumed. Nothing is posted at maturity.

**Interest paid out lands in no particular account.** A deposit paying its
interest out is worth its principal, and each payout appears on the cashflow
calendar and the forecast on its compounding date, as money coming in. The
deposit's terms do not say which account the bank pays into, so the forecast
counts it in the total only. Each payout is a twelfth, a quarter or a half of
the year's interest (a bank paying monthly often pays slightly less, having
discounted the quarterly figure), and the last broken period to maturity is
paid for its days. A payout entered as a schedule as well is counted twice:
remove one of them.

**A retirement balance created in Portfolio cannot take terms.** Its register
cannot hold contributions. Track a PPF or EPF whose value should be computed as
an "Other asset" tracking account instead.

**Tax deducted at source is not modelled.** The computed value is gross.

## Tax

**It is an estimate, not a return.** Arithmetic on figures the person enters,
under the slabs the app carries. It files nothing, it is not advice, and it is
not a substitute for an accountant.

**Residence is an estimate from the days entered (NRI-2).** The Act does not
say how a day is counted; both the day of arrival and of departure count here.
The answers about citizenship, a job abroad, visiting, Indian income over ₹15
lakh and tax elsewhere are one set per member, applied to every year. The one
exception is the tax year the member left India for a job abroad, asked
separately: only that year has the 60-day test lifted (s6(3), "leaves India in
any tax year"; 1961 Act, Explanation 1(a)). In later years a member working
abroad is taken as coming on a visit (s6(4), and 120 days under s6(5) with
Indian income over ₹15 lakh); before it, as living in India. Answers saved
before this have no year, and no year has the exception until one is given. Days on a
foreign-bound ship, treaty tie-breakers and anything a non-resident is taxed
on beyond the estimate's own changes are not modelled. For a non-resident the
estimate drops the 87A rebate and its marginal relief, the old regime's senior
tables and 80TTB, and the unused basic exemption against special-rate gains;
80TTA is still allowed on savings interest. A treaty rate on NRO interest, the
TDS actually deducted, and foreign income are not read. NRE and FCNR interest
is found from lines whose memo or payee says interest, or from a deposit's
terms; a deposit paying interest out is counted where the payout lands.

**PF interest over the limit is shown, not added (EPF-2).** It is worked out
only when an EPF's register is the member's own share, and the member adds it
to their gross income.

**Marginal relief on the surcharge** just over ₹50 lakh, ₹1 crore, ₹2 crore
or ₹5 crore is worked out in every case. Where capital gains take income over
the line, the income above it is taken off slab income down to the nil slab
and then off the lowest-taxed gain (112A, then 112, then 111A), the reading
that gives the least relief, so the figure can still be a little high.

**What it does not model**, each of which changes the answer: losses under
heads other than capital gains and a lived-in house's interest, and a let-out
house's loss and rent; clubbing; foreign income other than employer shares and foreign
dividends, and the treaty credit for tax withheld abroad (Form 67 is named,
not computed); and
presumptive schemes under 44AD and 44ADA.

**Capital losses are set off and carried forward (LOSSES-1).** A short-term
capital loss goes against any capital gain and a long-term one only against
long-term gains (s108(2) of the Income-tax Act, 2025; old s70); what is left
is carried into the next eight tax years on the same terms (s111; old s74).
Both read on incometaxindia.gov.in on 03-12-2026. The Act fixes no order, so
the estimate tries every one, under each regime, and keeps the least tax (of
equal tax, the most left to carry): a loss goes against a slab-rated or 20%
gain before a 12.5% one, and against long-term listed equity last, because of
its ₹1,25,000 exemption. A short-term loss may also be split: besides each
whole order, the estimate tries stopping the loss against slab-rated gains at
each slab boundary and sending the rest to the other gains, since a slab rate
below 12.5% or 20% is worth less to cancel; the page names the boundary when a
split is kept. Splits at other points (the 112A exemption, the rebate's and
the surcharge's marginal relief) are not searched, so a slightly lower figure
can exist. This year's losses go before brought-forward ones,
and those oldest first. The working and what carries into next year are on
the page. Limits of this:

- **Brought-forward losses** are the member's own figures per year of origin
  (from the last return's schedule of losses), or else worked out from the
  sales recorded here from 2024-25 on. That chain assumes each loss year's
  return was filed by its due date (which the Act requires for a loss to be
  carried), that nothing else was brought into those years, and sets off in a
  fixed order, highest rate first. A year it cannot work out, or one with
  gains it could not place, drops what came before rather than carry it past.
  A year entered by hand replaces the app's figure for that year, never adds.
- **Gains that could not be placed** take no loss.
- **The card's rows** show each head's gain as it came; the estimate's tax is
  on what is left after set-off, and the card says how much was set off.
- **The new section numbers** for the filing condition (old s80) were not read.

**Interest under 234A, 234B and 234C is worked out (TAX-5).** On the lower
regime's figure less TDS: 234C (s425) at 3% on each of the first three
instalments' shortfall and 1% on March's, with nothing for June at 12% paid or
September at 36%; 234B (s424) at 1% a month from 1 April after the year where
less than 90% was paid in advance, stopping on what self-assessment tax paid,
from the month after it is paid; 234A (s423) at 1% a month from 1 August to a
filing date after 31 July, on what was unpaid by then. Each shortfall is taken
down to a multiple of ₹100 and part of a month is a month (Rule 119A, as the
department's page on interest gives it; its number under the Income-tax Rules,
2026 was not read). Read 03-12-2026: /w/section-424-6, /w/section-425-5 and
the department's FAQ on interest under sections 423 to 426. Limits: with no
filing date saved, 234B is worked as if the return is filed on 31 July; a
filing date is kept with the year's declaration, so it needs one saved first;
the proviso excusing a shortfall caused by a capital gain or dividend that
arose after an instalment (s425(4)) is named, not applied, so 234C can be
overstated in a year with a late gain; a due date the department extends is
not known here.

**The year's dates (TAX-6).** For tax years under the 2025 Act the page lists
the four advance-tax instalments (s408(1)), the return's due date for someone
whose accounts need no audit, 31 July (s263(1)), and the last day for a
belated or revised return, nine months after the year (s263(4), (5)), each
read on the section's page on 03-12-2026. The e-filing portal's FAQ says the
Finance Bill, 2026 proposed twelve months for a revised return; that was not
confirmed as enacted and is not shown. The 31 August date for non-audit
business returns is not shown, as the app models no business income.

**Form 121 and TDS on deposit interest (FORM121-1).** For each fixed and
recurring deposit the member holds, including one closed during the year (up
to the day it was closed, TAX-63), the interest accruing in the tax year is
projected from its terms and added up by bank (the account's institution, or
its name where none is set). Where a bank's total passes ₹50,000, or ₹1,00,000
for a senior citizen by the date of birth in Settings, 10% of it is shown as
likely TDS (s393(1), Table S. No. 5(ii); the department's TDS FAQ, its
senior-citizen FAQ, "applies to each bank separately", and its TDS rates for
tax year 2026-27, read 03-12-2026). A deposit whose terms say it is with a
company (an NBFC, a housing finance company) is held to ₹10,000 whatever the
age (Table S. No. 5(iii); ₹5,000 before 01-04-2025), and its interest is left
out of the 80TTB base; every deposit saved before 01-01-2027 is taken to be
with a bank until its terms say otherwise. A Form 121 (s393(6), replacing 15G and 15H
from tax year 2026-27; the department's Form 121 FAQ) can be marked as given
on a deposit, or on every deposit at a bank, for one tax year; that deposit's
projected TDS is then nil. When the estimate is nil and a bank still crosses
the line on an unmarked deposit, the Tax page says so, with the condition for
someone under 60 (income of the kinds the form covers within the amount not
chargeable to tax) named, not checked. The deposit's own page shows its
interest and likely TDS to its holder. Limits: savings-bank interest and other
payers (companies, post-office schemes other than a recorded deposit) are not
counted; 20% without a PAN is not modelled; interest already credited earlier
in the year is not read, the year is taken whole; an unknown age uses the
₹50,000 line. An NRO deposit is projected at 30%, plus surcharge (10% over
₹50 lakh of that bank's NRO interest, 15% over ₹1 crore, 25% over ₹2 crore,
37% over ₹5 crore) and 4% cess, from the first rupee (s393(2), Table S. No.
17; the surcharge and cess as in the Finance Bill 2026, s3(7) and s3(16)),
listed apart from the same bank's other deposits and with no Form 121, which is
a resident's (s393(6)). A treaty rate is not modelled, and the same rate is
used for years before 2026-27. When the year's residence is non-resident, no
Form 121 is offered or hinted at. With no AIS for the year, when the projected
TDS is more than the TDS saved, the TDS box offers it (TAX-61): raise-only,
like the AIS's figure, and counted only once saved. Under a saved figure that
is already larger (an employer's TDS, say) that offer never shows, so the box
also has a tick, *This figure is salary TDS only*, that saves the typed figure
plus the projected bank TDS; it is applied once, on that save, and ticking it on
a figure that already includes the banks' TDS counts it twice.

**Deposit interest in gross income (TAX-40).** The same projected interest
is added to gross income as *Deposit interest projected from terms*, income
from other sources with no standard deduction against it, unless an AIS is
imported for the year (its interest is used instead). It is the year taken
whole, like the TDS projection. While no gross income is saved for the year
(the gross is the ledger's receipts), a fixed deposit that pays its interest
out is left out of the line and named under it, as its payouts are already
among those receipts (TAX-60). Once a gross is saved every deposit is counted:
enter 0 when the saved gross already holds the interest, or the bank's figure
to replace it. NRE and FCNR interest exempt for the year is not in it.

**Tax year 2026-27 is labelled as the Income-tax Act, 2025 names it
(TAXYEAR-1).** From the year that began on 01-04-2026 the page, the AI tool and
the gains report say "Tax year 2026-27"; earlier years keep "FY 2025-26 (AY
2026-27)", since that return is still filed under the 1961 Act. Section numbers
keep the old one with the new beside it, "80C (s123)", and Form 16 and 26AS read
"Form 130 (was Form 16)" and "Form 168 (was 26AS)". The map is data keyed by
tax year (`src/domain/tax-year.ts`), and every number in it was checked on the
section's own page on incometaxindia.gov.in on 02-12-2026. 80E, 80G and HRA's
10(13A) were not, so they show the old number alone. The slabs, rebate and
standard deduction for TY 2026-27 are the same table as FY 2025-26: the
new-regime slabs in s202(1) were read on the same date.

**Which return form, as a hint (TAXYEAR-2).** For FY 2025-26 (AY 2026-27) only,
when the year's gains are long-term listed equity within ₹1,25,000 and nothing
else, and total income under both regimes is within ₹50 lakh, one line says
ITR-1 may be the form, as the Income-tax (Second Amendment) Rules, 2026 allow.
Its other conditions (resident, at most two houses, no unlisted shares, not a
company director) are named, not checked. No source was found for the forms of
TY 2026-27, so none is suggested for it.

**Sovereign Gold Bonds and buybacks follow Budget 2026 (BUDGET26-1, -2).** A
gold bond marked as bought at issue and redeemed at maturity is exempt and shown
as such; bought on the exchange or redeemed early, it is taxed as a listed
security, 12.5% after 12 months and slab rates before. Before 01-04-2026 a
redemption at maturity is exempt whoever bought the bond; a premature
redemption before that date is taxed here, which may overstate. A sale marked a
buyback is a capital gain like a sale from 01-04-2026; from 01-10-2024 to
31-03-2026 the whole amount is taken as a dividend at slab rates and the shares'
cost as a capital loss in the gain's own head; before 01-10-2024 it is exempt.
The additional tax a promoter pays on a buyback is not worked out.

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
- **Residence**: the higher tables are for a resident. A member whose
  *Days in India* answers make a year non-resident gets the under-60 table
  for it; with no answers saved, residence is assumed.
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
slabs. Interest that the other income cannot absorb is set against capital
gains taxed at their own rates (111A, then 112, then 112A), as a
house-property loss may be (s71; s109 of the 2025 Act), slab income first;
the Act fixes no order, and where Chapter VI-A deductions are left unused
another order could be lower. A loss beyond every income is not carried
forward. A let-out house's interest is shown and not deducted. Not modelled:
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
interest, savings and fixed, up to ₹50,000; not a company's: a payer that
appears only as TDS-194A lines with no interest statement and no "bank" or
"post" in its name, or one the member marked a deposit with as a company, is
counted as other interest, and the page names it. A deposit-taking NBFC files
an interest statement too, so it is told apart only by that mark) when the date of birth saved under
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
under the same ceiling. The "one of them is a senior citizen" box for the
first group is filled from the member's own date of birth in Settings when it
makes them 60 or over in the year and they are not a non-resident; it is never
unticked by it. A declaration saved before migration 0059 had one 80D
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
of its fair market value on 31 January 2018 and the sale proceeds) where
that value is entered on the holding page as "Highest price on 31-01-2018":
the highest price quoted on the exchange that day, or on the trading day
before when it did not trade (s55(2)(ac)); for a fund unit, its NAV that day,
which a stored NAV for 31-01-2018 also supplies. A share's stored price for
that day is not used, since it is usually the close. Where none is entered,
the parcel is reported as unplaced rather than taxed on its whole gain. "Over 12 (or 24) months" is counted in calendar months, as the Act
words it, not days. Bought 2024-02-28 and sold 2025-02-28 is exactly twelve
months and so short-term, though it is 366 days. The sale preview, the
gains report and the estimate all use the same test. What the app cannot
place, it refuses to place: an instrument with no
asset class, a hybrid fund (whose treatment turns on an equity ratio not
tracked here), and a sale with no recorded lots are excluded from the
computation and reported on the screen instead of being guessed into a bucket.
A gain is the account holder's: a member's estimate takes sales from the
accounts they are named holder of, whoever else can see them. A sale in an
account with no holder is the sole member's in a household with one full
member (view-only members do not count) and is otherwise reported as unplaced
until a holder is named.
Listed bonds held more than 12 months are taxed at 12.5% under 112 with no
indexation; an unlisted bond, or one whose listing has not been recorded, is
taxed at slab rates whatever the holding period (s50AA), because guessing
"listed" would understate the tax. Bonds are marked listed on the instrument.
An Indian share marked not listed on a recognised stock exchange is never
111A/112A: it is long-term after 24 months, then 12.5% under 112 without
indexation and with no ₹1,25,000 exemption (20% with indexation before 23 July
2024, reported rather than computed), and slab-rated before that. A share whose
listing is not recorded is taxed as listed.
A REIT or InvIT unit, added with the kind *REIT or InvIT unit* (TAX-65), is
taxed with listed equity under 111A/112A (s196/s198 of the Income-tax Act,
2025), which name "a unit of a business trust" sold with securities
transaction tax (read on incometaxindia.gov.in 19-12-2026), sharing the
₹1,25,000 exemption: long-term after 12 months from 23-07-2024 and after 36
months before. Its asset class does not change that. A sale off the exchange,
which pays no STT, is not told apart and is taxed the same way; grandfathering
of units bought before 1 February 2018 follows the share rule and was not
checked against the Act for business trusts. An instrument's kind cannot be
changed once made, so a REIT entered earlier as an ETF or "other" keeps the
s112 treatment until it is entered again under the new kind. The long-term
harvesting hint does not suggest these units. A REIT or InvIT unit held abroad
(priced in another currency, or marked international) pays no securities
transaction tax, so it is taxed as a foreign share is: at the slab rate up to
24 months and under s112 after.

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
marked when stale), and leaves out exit loads, STT and brokerage. Since
LOSSES-1 the exemption is measured on the 112A gain left after capital losses
are set off (highest rate first, 112A last); losses no gain has absorbed add
to what can be realised without tax; and while gains are still taxable after
set-off, holdings standing at a loss are listed with the units a sale here
would take, oldest first, to realise the most of it, split short- and
long-term. It covers only listed equity,
equity-classed funds and ETFs, and REIT or InvIT units listed in India
(whatever their asset class), priced in rupees, in accounts the member is named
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

Each head is netted within itself and floored at zero, and what falls below
zero is a capital loss, set off as LOSSES-1 above describes. The gains are measured against the rest of the
person's income the way the Act does it: the 87A ceiling and the surcharge
band are tested on total income including them; where other income is below
the basic exemption, the unused part is set against 111A, then 112, then 112A
gains (the order most favourable to the person; the Act fixes none); 87A never
relieves 112A tax, and under the new regime relieves no special-rate tax at
all; and the surcharge on special-rate tax stops at 15%. Dividends from an
imported AIS are treated the same way for the surcharge (TAX-64; Finance Act
2026, First Schedule, Part I, Paragraph F, Table 1, Sl. No. 1, read
19-12-2026): the 25% and 37% bands are tested without them, and the surcharge
on their share of the slab tax stops at 15%. That share is taken in proportion
to their share of slab income; the Act does not say how, and this reading
never understates. Dividends typed into the gross income without an AIS are
not known as dividends and bear the full surcharge. The basic-exemption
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

## Gold jewellery and the ledgers

**No gold rate is fetched.** The 24-carat rate a gram is typed, or taken from
the latest SafeGold statement, so a piece's worth is only as fresh as that
rate. Purity is the karat over 24, not a hallmark's fineness, and nothing is
deducted for what a jeweller keeps back when buying a piece.

**A piece without a purchase payment has no photo.** Photos are attachments on
a transaction; a piece added without "Paid from" has none to attach to.

**Chits are counted conservatively.** After winning, the instalments to come
count at the full amount until each month's dividend is recorded, so the
liability and the cost a year are the most they can be. Any charges the
company makes beyond the commission are not modelled, except through the prize
that reached you.

**Domestic help pay is a monthly salary.** Pay falls due on each pay day after
the start. A part month at the start or end is paid by calendar days, the days
worked out of the days between its two pay days, not by working days; leave is
recorded as a deduction rather than worked out from days.

**The AI tools do not read chits, domestic help or gifts.** Net worth, which
counts chits, and the portfolio, which holds jewellery, do.

## Currency

**Rupee by default.** `FEATURE_MULTI_CURRENCY` is off unless set. With it off,
every budget and every budget account is in the base currency, and the screens,
files and AI answers are exactly as they were before the module existed.

**One currency per budget.** With the module on, a budget has a currency, picked
when it is opened (rupees unless you choose otherwise). Every envelope, Ready to
Assign, target and report in that budget is in it. An envelope cannot hold a
different currency from its budget. The currency can be changed in Settings only
while the budget has no transactions, opening balances or assignments. Figures
already typed in it (targets, goals, schedules, held money, a card's limit) keep
the number as typed and are not converted; a figure the new currency cannot
write, such as ₹10.50 in yen, has to be rounded first.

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
they imply. Between two accounts that are both in another currency than the
budget, the budget's own figure needs a rate for the date: the stored one, or
one typed on the transfer form. Approving one line of such a transfer from an imported statement is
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
currency. The household screen is one budget and is not converted.

**Reports and Query across currencies.** Both default to "Everything", so they
add budgets together, and Query lists tracking accounts, whose rows are in the
account's own currency. With the module on, every total, group and chart on
Reports and Query, and the `amount` column of `/query.csv`, is in the base
currency at the rate stored on or before today, also when one budget is picked.
The page names each rate and its date. A row from another currency shows its
own amount with the converted figure under it, and the CSV gains `currency`,
`own_amount` and `own_currency` columns once any row is foreign. Unlike net
worth, a currency with no stored rate is not counted at 1 here: its rows stay
listed in their own currency, are left out of the totals (an empty `amount` in
the CSV), and the note says how many. The conversion is at today's rate for
every row, not the rate on the row's date, so a past month's total moves a
little with the rate. The category sparklines keep each envelope's own
currency (they show shape, not figures), "Worth noticing" counts a missing rate
at 1 as the AI spending tool does, and loan interest and realised gains by year
are not converted.

**Changing an account's currency.** It can change while the account is empty:
no opening balance and nothing recorded in it (transactions, deleted ones
included since undo can bring them back, schedules, statements,
reconciliations, valuations, imported rows). After that it is fixed. Schedules
in a foreign account post at the rate on the day they post.

**Minor units.** Amounts are whole minor units of their currency: yen and won
have none, the Gulf dinars three. A conversion rounds half to even, once, when
the amount is entered.

**Missing rate.** Where no rate exists for a pair, a foreign balance, valuation
or holding is counted one for one (1 USD as ₹1) and marked stale rather than
dropped, so the figure is wrong by the rate until one is stored. Net worth, the
allocation view and the financial-independence page each say so in words,
naming the currency; on the FIRE page the affected lines carry a "counted 1:1"
mark. Entering a foreign transaction with no
rate stored on or before its date is refused until you type one. A purchase or sale of a
foreign instrument is refused the same way.

**Rows written in the wrong currency before that was refused.** Loan money, a chit prize,
a portfolio purchase, sale or dividend, a hand-valued asset's payment and
family lending used to post their rupee figure onto an account kept in another
currency as that currency's (a ₹1,00,000 loan draw as $1,00,000). Those
screens refuse it now, but rows already written are not re-priced: what the
bank really moved is not known. Health lists them under "Figures to check"
(date, account, amount, what wrote it) and changes nothing. Correct each by
hand: edit the amount, or for a loan's draw or instalment undo it and record it
through an account in the loan's currency. A row edited since it was written is
taken as corrected and only counted.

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

**Only an uploaded CSV or PDF is previewed.** Statements and alerts fetched
from Gmail, forwarded mail and a YNAB or Actual Budget export are staged in
Review at once, as before, so an auto-approve rule or a bank-reference match
acts on those without a preview. A preview works out its counts again each
time it is opened, which for a file near the 20,000-row limit takes as long as
the import itself.

**An alert and its statement line are matched on amount, date and a shared
payee word.** An alert whose merchant shares no word with the statement's
description (a brand name against a company's legal name) is not offered as a
merge; the weak tier may still pair them if they are a day apart. An alert
still waiting in Review when its statement line arrives is queued beside it,
not merged: approve one and dismiss the other.

**No bank API connections.** There is no consumer open-banking surface in India
usable by a self-hosted application, and the application does not automate bank
logins.

**No SMS parsing.** It would require a device-side agent to forward message
bodies. iOS does not permit reading SMS at all.

**Gmail ingestion is opt-in and read-only**, restricted to recognised sender
addresses. The fetch loop is tested against a stubbed Gmail; against Google
itself it cannot be tested automatically, because that requires a live grant.

**UPI Lite spends are not on the bank statement.** A UPI Lite top-up is
recognised from its narration and offered as a transfer to a wallet account
named for Lite; what is then spent from Lite never reaches the bank statement,
so it is recorded on the wallet by hand or not at all. Narrations are matched
by the words UPI Lite only; a bank that writes it some other way is not
recognised.

**A schedule is not matched to an import by itself.** Marking a schedule paid
posts its transaction; the bank's row for it is then caught by duplicate
detection, which allows five days either side, enough for a UPI AutoPay debit
run off-peak the day after it falls due. An unmarked schedule is not ticked off
by an import.

**UPI P2P collect requests are not singled out.** NPCI ended person-to-person
collect requests from 01-10-2025; a narration that looks like one after that
date is imported like any other row, not flagged.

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
who trust each other and want some things kept personal. Any full member can
see the household budget in full. A view-only member is kept out of the budget
by an allow-list of routes, not by a separate copy of the data.

**No protection against a compromised host.** Sessions, tokens and data are all
readable with root.

## Operational

**Backups are local unless configured otherwise.** The scheduled job writes to
`BACKUP_DIR` on the same volume and verifies a restore. Copying backups off the
machine is the operator's responsibility.

**`HEARTBEAT_URL` is the only mechanism that can report the deployment being
down**, because every other alert originates from the deployment itself.

**Scheduled work runs only while the process is awake.** Backups, price and
exchange-rate refreshes and a due erasure run on timers inside the process. A
machine that stops when idle needs waking, which the hourly wake workflow does
for every address in the `WAKE_URLS` repository secret; with it unset, nothing
is woken and the run logs a warning
([operations](operations.md#waking-on-demand-instances)).

**Migrations are one-way.** There is no down-migration. Recovery from a bad
upgrade is restoring a backup.

## Interface

**No native mobile application.** The web interface is responsive and
installable.

**Printing is the browser's, not a generated PDF.** The tax estimate, reports,
month close, net worth statement, a loan's schedule, the forecast, the family
handbook and the Schedule FA helper print cleanly (black on
white, no navigation or controls, page numbers, a footer naming the household
and the date) through browser print or save-as-PDF; see
[screens](screens.md#printing). There is no server-side PDF, no letterhead, and
page breaks are the browser's best effort: a card taller than a page still
splits, between table rows. Page numbers need a browser that supports `@page`
margin boxes (current Chromium does); others print without them. Exports for
other software are CSV and JSON.

**English only.** Indian number formatting (lakh, crore) is used throughout for
figures.

## Employer shares and Schedule FA (RSU-1)

- **SBI's TT buying rates are typed in.** There is no free feed; until they
  are, figures use the ECB reference rate and say so.
- **No US price history.** Alpha Vantage, when a key is set, gives today's
  quote only; without a key prices are entered by hand. A Schedule FA peak
  is therefore searched over the prices you have, and marked approximate.
- **Schedule FA's rate rule is unverified.** The helper converts each figure
  at SBI's rate for that figure's date; the ITR instructions could not be read
  from a primary source to confirm it.
- **Initial value** is what the units held cost, at the rate when acquired.
  Units sold before the year are left in it, with a note.
- **Not in the helper:** country, entity address and nature of entity; interest
  credited to a foreign account; foreign property, insurance and other
  tables. A split or bonus makes the rebuilt unit counts before it unreliable,
  and the page says so.
- **An ESOP's exercise price** is not paid from a bank account by the app;
  record that transfer yourself.
- Grants are not offered to the AI tools; the vested lots are, as any holding.

