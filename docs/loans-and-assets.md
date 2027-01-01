# Loans, lending and assets

## Loans

A loan creates a tracking account of subtype `loan` (or `emi`) whose balance is
derived, and a payment envelope in the budget carrying a `debt-payoff` target
equal to the current instalment.

A loan marked private to its holder (UI-14) keeps that envelope in the holder's
personal budget, made if needed with its household commitment envelope, so its
name, target and instalments never reach another member's budget, pickers,
Query, Reports, Activity, Payees or the paying account's register. Switching a
loan's visibility on its page moves an untouched envelope either way and
refuses one that already holds money or payments; at startup, untouched
envelopes of loans already private are moved. A card EMI plan's envelope stays
beside its card.

### Fields

| Field | Notes |
|---|---|
| `loan_type` | `home`, `home-under-construction`, `car`, `personal`, `gold`, `education`, `loan-against-property`, `credit-card-emi`, `bnpl`, `other`. |
| `interest_model` | `reducing`, `flat`, `moratorium-serviced` or `moratorium-capitalised`. |
| `sanctioned`, `sanction_date` | |
| `tenure_months`, `original_tenure_months` | The original is retained when a rate change alters the tenure. |
| `emi_pinned`, `emi_pinned_until` | The instalment the borrower chose to keep (a prepayment that reduces the tenure, or a rate change that keeps the instalment), and the day a later rate change that keeps the tenure moves it again. Null lets the instalment follow the tenure. |
| `first_instalment_date`, `instalment_day` | |
| `moratorium_months` | Interest-only period before principal repayment begins. |
| `repayment_account_id` | Where instalments are paid from. |
| `payment_category_id` | The envelope funding them. |
| `benchmark` | For floating-rate loans. |

Adding a loan refuses, with a sentence: a rate that is not a number, negative,
or above 100% a year; a tenure that is not a whole number of months from 1 to
600; a moratorium that is not a whole number of months; a type or interest
model outside the lists; and an outstanding above the sanction, except on a
capitalised moratorium, where unpaid interest can take it there.

The add-a-loan form also refuses a loan whose instalments have already begun
when *What you owe today* is blank: the first instalment date is before today,
or, with no first instalment date, the sanction plus a month (and any
moratorium) is. The lender's app or latest statement has the figure.

### A loan added after its instalments began

Enter the full tenure from the sanction letter. The schedule runs from the
first instalment (a month after the sanction when no date is given), and the
instalments due before the day the loan was added count as gone: an
instalment due on that day or later is yours to record.

- **With what you owe today**, that figure is the outstanding, and it is
  spread over the instalments the calendar leaves. ₹6,09,000 owed on a 60-month
  loan whose first instalment was 17 months back is priced over 43. The
  Lifetime figures are headed "since" the day it was added (nothing earlier is
  on record), and what is repaid is the sanction less what you owe: ₹1,91,000
  of ₹8,00,000, about 24%.
- **Without it** (a loan added before the form asked, or through another
  path), the instalments due before it was added are taken as paid on
  schedule. A ₹8,00,000 car loan at 9.25% over 60 months, added 17 instalments
  in, owes ₹6,09,382.69 with 43 instalments left: the outstanding, the
  instalments left, the chart and net worth all come from the one schedule.
  The principal those instalments carried is not on the loan account's
  ledger, so the ledger-against-schedule check leaves it out; their interest
  counts in the lifetime interest projected, never as interest paid.
  Recording a lender statement re-anchors to the lender's figure as usual.

Nothing is stored for this: it is read from the loan's dates, so a loan added
before the change is corrected too. It does not apply to a moratorium loan or
a card EMI, which have schedules of their own, or to a loan with any payment
recorded before the day it was added: that history is then the household's
own record, and the projection runs on it as before.

### Schedule

The amortisation schedule is computed from the rate history in `loan_rates`, not
stored. A rate change inserts a row with `effective_from`; the schedule is
recomputed from that date forward.

A rate change takes the same rate bounds as a new loan (0–100% a year), and
cannot take effect before the sanction date. A rate change can keep the tenure (the instalment moves) or keep the
instalment (the tenure moves). Keeping the instalment is only accepted once the
new rate applies (dated today or earlier), because the tenure it needs depends
on the balance that day, and stretching it early would lower the instalment the
projection asks for until the date arrives.

The loan page prices what is left at today's rate. The cashflow calendar and
the forecast look further: a rate change dated ahead re-prices the instalments
from the first one due on or after its date, keeping the tenure. A what-if
prepayment on the forecast does the same from its date, and is never
recorded.

Keeping the instalment stores it (`emi_pinned`), and the projection runs a
reducing-balance loan down at that instalment, with a smaller last one, rather
than deriving one from the outstanding over the whole months left. A tenure is a
whole number of months, so the derived figure would drift: ₹1,00,000 at 12% over
a year is ₹8,884.88 a month, and after ₹20,000 prepaid that instalment clears
the rest in 9.6 months. Pricing it over 10 months instead would lower it to
₹8,446.57. Keeping the tenure lets the instalment go: at once when the change
is dated today or earlier, or on its date when it is dated ahead, so nothing
moves early. A kept instalment that would no longer cover a month's interest
is not used; the tenure prices the instalment again. Migration 0058 stored the
kept instalment for loans that had chosen it before: the last regular
instalment recorded before that choice, or, with none recorded, the loan's
first instalment priced from its opening principal, first rate and first tenure.

A `flat` loan runs to its own schedule: interest on the original principal,
the same every month, and principal in equal parts: EMI = (P + P × rate ×
years) ÷ instalments, so ₹1,00,000 at 12% flat over 12 months is ₹9,333.33 a
month and ₹12,000 of interest. The EMI, the payment envelope's target and the
estimated split of an instalment paid without the lender's figures all come
from that schedule. The equivalent reducing-balance rate is calculated and
shown beside it, because a flat rate understates the real cost. Prepayment
comparisons on a flat loan still price the reducing-balance case.

The engine carries unrounded figures and rounds once per row, in a way that
keeps every row checkable: opening − principal = closing, principal + interest
= the instalment, and the rows sum to the principal, the lifetime interest and
the total repaid exactly. So a projected instalment can sit a paisa either side
of the quoted EMI.

### Payments

`loan_payments` records each instalment with its principal and interest split.
Where the lender's split is known it is recorded; where only one half is given
(the principal, say) the other is what is left of the payment; only when both
are blank is the split computed and marked `estimated`.

Paying an instalment:

1. Creates a transaction for the whole instalment on the repayment account (or
   card), filed to the payment envelope, which is what consumes it.
2. Credits the loan account with the **principal only**. The interest is the
   cost of the month's borrowing, already spent from the envelope; it repays
   nothing, so the loan account's balance always equals the outstanding. A
   charge, or an interest-only payment, has no loan-account leg at all.
3. Records principal and interest against the loan, with both legs' ids
   (`transaction_id`, `loan_transaction_id`) so the payment can be undone
   whole and neither leg can be removed on its own.

**Instalments recorded before migration 0053** credited the loan account with
the whole amount, interest included, so the account under-stated the debt and
net worth reported a drift the household had not caused. 0053 sets each such
leg to its principal (removing a charge's leg), and for instalments from before
B124 (a transfer, whose two legs must stay equal) adds one correcting debit
for the interest instead. A leg edited or deleted since no longer matches and
is left alone; the drift line on net worth shows it.

### A capitalised moratorium

While a `moratorium-capitalised` loan is in its moratorium nothing is paid, and
the projection shows the balance repayment will start from: the outstanding
grown by the monthly rate for each month of moratorium, and the EMI on that over
the full tenure. ₹10,00,000 at 10% with 12 months capitalised and a 120-month
tenure is 10,00,000 × (1 + 0.10/12)^12 = ₹11,04,713.07 at repayment start
(₹1,04,713.07 of interest), repaid at ₹14,598.86.

The **first instalment that repays principal** adds that interest to the loan.
It writes a dated row beside the instalment, before it: a zero-amount `charge`
whose principal is minus the interest (the shape a re-anchor writes), with a
loan-account leg for the same amount, so the outstanding, the loan account,
net worth, the EMI projection and the loan's payments all carry it. The figure
is the one the projection was showing just before. The instalment's estimated
split is then taken on the grown balance: ₹9,205.94 interest and ₹5,392.92
principal on that first ₹14,598.86, leaving ₹10,99,320.15 owed and the EMI
unchanged over the 119 months left. Before this, the interest was never added:
after the first EMI the loan read ₹9,93,734.47 owed with a new EMI of
₹13,196.70, and about ₹1.05 lakh of debt was missing from net worth.

The interest is added once. Not on an interest-only payment (it begins no
repayment), not on a serviced moratorium or a loan without one, not when
repayment had already begun, and not when the loan was re-anchored to the
lender's balance on or before that instalment, because a lender's figure taken
during the moratorium already holds the interest accrued to it. The row is told apart
from a re-anchor by its loan-account leg, which a re-anchor does not post.
Undoing that instalment removes the row and its leg with it, so recording the
instalment again adds the interest once. That undo is refused while a later
instalment, or a later re-anchor, was recorded on the grown balance: undo those
first.

**Loans already past their first EMI are not backfilled.** No database this
change could see holds a capitalised-moratorium loan (every backup has only
reducing and flat loans, none with a moratorium; the seed and the simulator
create none), and a backfill could not be made safe: instalments after the
first were split on the understated balance, a loan added mid-life may have been
entered with its capitalised balance already in the outstanding, and one
reconciled since through a lender statement or re-anchor already has the
interest in it. Adding it again would put debt into net worth that is not
owed. A loan in that state shows the gap as drift once a lender statement is
recorded against it (see Drift).

### Prepayment

The prepayment screen compares the two options a lender must offer (reduce the
tenure, or reduce the instalment) and prices both, showing the interest saved
by each. Recording one applies it and recomputes the schedule. Reducing the
tenure keeps the instalment exactly as it was (see Schedule) and closes the
loan early; reducing the instalment keeps the tenure and lets go of any kept
instalment.

The lump sum comes out of an envelope the household names, moved into the
loan's payment envelope first so no envelope is quietly overdrawn. That envelope
has to be in the budget the loan is paid from (the one its payment envelope
sits in), and the form offers only those. Choosing Ready to Assign assigns the
lump sum (and any charge) to the loan's payment envelope for the month first,
and is refused when that budget's Ready to Assign holds less, in the
prepayment's month or any month from it to the current one (a backdated
prepayment takes the money out of every month since); the refusal names the
month that holds least. What a prepayment (and its charge) brings into the
payment envelope does not count toward the envelope's instalment target: the
row still asks for that month's EMI.

### Drift

`loan_statements` records the lender's own outstanding figure at a date beside
the application's. Where they differ the difference is shown and can be
resolved; lenders round differently and post on different days.

### Disbursements

A loan drawn in tranches (typically under-construction property) records each
disbursement with its date, amount and destination. The schedule reflects only
what has been drawn.

**Borrowed money is not income.** A draw paid into a budget account reaches
Ready to Assign, because it is money to give a job to. It is not earnings, so
every income figure leaves it out: the Overview's income chart, FIRE's annual
income and savings rate, a month's close, and the Tax page's starting figure.
The same goes for the credit an EMI conversion puts on a card. The draw is
recognised by its link to the money it paid in (migration 0075), never by
wording. Draws recorded before the app kept both legs of a draw on its activity
log have no link, and still count as income. Money from or back to family, and
a deposit's proceeds, are transfers, so they were never income.

### Closing

A loan can be closed by settlement, with an optional foreclosure charge. The
settlement is paid like any instalment: from the chosen account (or the loan's
repayment account), through the payment envelope, onto the loan account. Paid
above the outstanding, the excess is interest. Paid below it, the difference is
a waiver: a separate `foreclosure` row with no amount and the shortfall as
principal forgiven, so paid + forgiven always equals the outstanding and
interest is never negative. Closing releases the payment envelope's target.
Without a settlement a loan closes only when nothing is outstanding; closing
one that still owes money is refused with a pointer to settling it.

**Settlements recorded before migration 0043.** The old code moved no money
when a loan was settled (no account was debited) and stored a settlement below
the outstanding as one payment with *negative* interest. Migration 0043 corrects
the interest (the shortfall becomes forgiven principal), but it cannot know which
account paid, so the payment itself has to be entered again through the app.
This lists the settlements that need it:

```sql
SELECT lp.loan_id, l.lender, lp.date, lp.amount
  FROM loan_payments lp JOIN loans l ON l.id = lp.loan_id
 WHERE lp.kind = 'foreclosure' AND lp.amount > 0 AND lp.transaction_id IS NULL;
```

### Home loan interest and the tax estimate

A loan can be marked as for a house that is lived in or let out (TAX-1), on its
own page. A lived-in house's interest goes into its holder's tax estimate as
a section 24(b) line, old regime only, capped at ₹2,00,000 across every such
house (what the other income cannot absorb is set against capital gains, and
the card says how much); a let-out house's is shown and not deducted, because the rent it is
set against is not modelled. The figure is **interest accrued** in the
financial year, not interest paid in it: each instalment's interest is spread
evenly over the days it pays for (from the previous instalment, or a month
before its own date), so an EMI on 5 April gives 26 of its 31 days to the
year that ended on 31 March. Interest in a prepayment or settlement counts on
its day; charges are not interest. Instalments not yet recorded come from the
projected schedule. The figure is marked *estimated* wherever any of it is
not the lender's own split (an estimated split, or the projection), and
where instalments in the year are missing. The lender's interest certificate
is the figure for a return, and the tax screen takes it as an override.

### Undo

Every loan change in the activity log undoes for real or is refused with a
reason. None is marked undone without moving anything:

| Undoing | Reverses |
|---|---|
| An instalment, prepayment, charge or settlement payment | The payment row and both of its legs (the bank or card debit, the loan-account credit), and on a card EMI the GST line charged on its interest. A prepayment puts back the tenure and the kept instalment it had. The first instalment of a capitalised moratorium takes the moratorium interest it added with it, and is refused while a later instalment or re-anchor stands on that balance. Refused while the loan is closed: undo the close first. |
| A rate change | The rate period, and the tenure if "keep the instalment" moved it, and the kept instalment as it was before. |
| A re-anchor, a lender statement | The row it wrote. |
| A disbursement | The draw and both of its legs. |
| A close | Reopens the loan **and** its account, and removes the principal waived at settlement. The settlement payment and any charge are separate entries, undone separately. |
| A conversion to EMI | The plan, its credit to the card, the processing fee and the money moved from the card's envelope to the plan's. Refused once an instalment has been recorded against the plan, and while the card is closed: reopen it first. |

Events written before these carried the ids an undo needs (rate changes,
re-anchors, statements and disbursements from before this release, and an
instalment 0053 could not pair with its loan-account leg) are refused rather
than guessed at.

### EMI conversion

A credit-card charge can be converted into an instalment plan. The conversion
creates a loan of type `credit-card-emi` linked to the originating transaction
and card, dated from the **charge**, with the processing fee recorded against a
chosen envelope. The fee and its GST are also recorded as the plan's charge
(`loan_payments.kind = 'charge'`, no principal, no interest), so the plan's
total cost of borrowing matches the cost the conversion states; outstanding,
net worth and spending are untouched, since the money is the card charge,
counted once. Plans converted before this keep the lower total.

Each instalment on a card EMI also posts 18% GST on that instalment's interest
as its own line (a loan charge and a card charge memoed "GST 18% on EMI
interest", from the plan's envelope), rounded to the paisa per instalment.
Interest on credit-card services is outside the GST exemption on loan interest
(Notification 9/2017-IT(Rate) Sr.28). The schedule is unchanged; the GST is
shown beside it, added to the plan envelope's monthly target, and counted in
the total cost of borrowing (`06` §7.4: ₹6,118 on the worked example).

Only a charge converts (not a refund, and not the card side of a payment), and
only once: a charge partly on a plan offers only the rest, and one wholly on
plans offers nothing, with links to them instead.

The converted charge is where the plan came from, so it cannot be deleted, nor
its creation undone, while the plan stands: the refusal names the plan. Undo
the conversion first (it takes back the plan, the card credit and the fee),
then the charge.

The credit the conversion puts on the card is the plan's amount, so it too
stays while the plan stands: deleting it, changing its amount or undoing it
from Activity is refused with a sentence naming the plan. Undoing "Received
₹60,000" on its own would leave the ₹60,000 purchase owed on the card and on
the plan, ₹1,20,000 in all. Undo the conversion instead.

The money behind an instalment, prepayment or settlement keeps the payment's
amount the same way: editing it from the register is refused, as deleting it
already was. Undo the payment in Activity and record it again.

## Family lending

Money lent to or borrowed from a person, held in a tracking account of subtype
`family-loan`.

- `direction` records whether the household lent or borrowed.
- The balance is **derived** from the advances and repayments recorded against
  the account, not typed.
- Advances and repayments move real money and are ordinary transactions.
- A loan can be **written off**, which records the loss against an envelope and
  closes the arrangement.
- `agreed_total` is optional and documentary.
- An arrangement closes only at a nil balance; while money is owed either way,
  closing is refused. Record the repayment or write it off first.
- Undo reverses for real: an advance or repayment takes back both legs of its
  transfer (refused once the balance has been written off; undo the write-off
  first); a close or reopen moves the arrangement **and** its account; the
  start of an arrangement removes it only while nothing has been recorded
  against it and it did not open with a balance.

## Insurance

`/insurance` is a register of policies (term and other life, health, vehicle,
home), each with its insurer, sum assured, premium and frequency, next due
date, start and end, nominee, who it covers, the 80C / 80D group its premium
counts toward (with a senior flag for 80D), and optionally the envelope it is
usually paid from.

- **Only the last four characters of a policy number are stored.** They tell
  two policies apart and match a premium notice; the whole number, with a name
  and a date of birth, is what an insurer asks for to change a nominee or start
  a claim, and the database is not encrypted field by field and its export
  travels.
- A policy is the household's or one member's, and can be private to its
  holder, by the same rule as an account (see [privacy](privacy.md)). A shared
  policy may name only a household envelope.
- Premiums and renewals due within Overview's fortnight appear in **Due soon**
  for the budget they belong to (the envelope's budget; otherwise a private
  policy's holder's, otherwise the household's). **Paid** moves the due date on
  by the frequency (monthly, quarterly, half-yearly, yearly; a single premium
  leaves nothing due) and posts nothing. The payment belongs in the register,
  and the policy page links to the Add form for it. A schedule for the same
  premium is a separate thing and lists separately.
- A lapsed or ended policy is kept and listed apart, with the day it stopped.
  One whose end date has passed is listed apart without being told.
- Every change is an event and undoes from Activity, a delete included.
- The tax page shows the premiums of a member's own policies for the year
  beside the 80C and 80D inputs; see [limitations](limitations.md#tax).

## Family handbook

FAMILY-1 · Every account (a deposit, a loan, a demat or fund folio is one),
every holding and every insurance policy can record a **nominee**, **where
the papers are** and **whom to contact**. A holding's own nominee is for a
folio nominated differently from its account; left empty, the account's
applies. `/handbook` gathers them into one list grouped as bank accounts,
deposits, investments, property, insurance, and loans and cards, with what
each is worth today from the net worth statement, a policy's sum assured, and
what a loan or card owes.

A savings or current account, a deposit, an investment, retirement or
commodity account, and a term or other life policy with no nominee is flagged.
An investment account whose every holding has its own nominee is not. Cash,
wallets, cards, loans, property and health, vehicle and home policies are
listed without asking for one.

The details are free text up to 300 characters each, the note up to 4,000.
Changes are undoable from Activity.

## Ledgers

Three small registers under **Ledgers** in the menu, each behind its own flag
(on in every preset). None posts a transaction: the money moved through an
account the register already has. Each entry is the household's or one
member's, and can be private to its holder, by the same rule as a policy (see
[privacy](privacy.md)). Every change is an event and undoes from Activity.

### Chit funds

A chit has a value, a number of members and months (a month per member unless
said otherwise), a full monthly instalment (the value over the members unless
said otherwise), the month of the first instalment and the foreman's
commission as a percentage of the value. Each month records the dividend and
what was paid. Typing that month's winning discount works the dividend out:
the discount less the commission, shared equally among the members. A figure
on the company's receipt can be typed instead. Winning records the month, the
discount you bid and the prize that reached you (the value less your discount,
unless said otherwise).

The chit's page is its own side of things: the instalments and the prize also
need recording in the bank account they left or reached, as transactions, and
the page says so. After a win, **Record the prize** puts it in as money in to
an account you pick (once; the memo names the chit, or only the month for a
private chit).

- **Net worth.** Before you win, what you have paid in is an asset, under
  Other assets: the prize is still owed to you. After, the instalments still
  to come are a liability, under Other liabilities, counted at the full
  instalment because later dividends are not known.
- **Cost or return.** Once won, the XIRR of every payment and the prize, with
  instalments still to come at the full amount on the first of their months.
  An early winner has borrowed, and it reads as a cost a year; a late winner
  has saved, and it reads as a return. Before winning there is no rate, since
  it depends on when you take the prize.

### Domestic help

Each person has a monthly pay that can change (a raise is a new pay from a
date), a pay day and a start (and, once they leave, a last day). Pay falls due
on the pay day of each month after the start, at the pay in force then. A part
month is paid by the days worked: starting on the 10th with pay on the 7th, the
first pay on 7 February is 28/31 of a month (7 January to 7 February is 31
days). Once a last day is set, the days from the pay day before it up to it fall
due on that day, the same way. The ledger shows such a line as "Pay due, 28 of
31 days". The
ledger takes pay handed over, advances, advances kept back from pay, bonuses
and leave deductions. The balance is pay due plus bonuses, less deductions,
pay handed over and advances: positive means the household owes them,
negative that they owe the household. The advance still out (advances less
what has been kept back) is shown on its own, and a recovery larger than it is
refused. With a payee named, payments to that payee in the register are
offered for bringing in as pay handed over, each once. Pay brought in from a
payment in a member's private account is private to that member: others do not
see the entry or count it in the balance, and are told that some pay is not
shown.

### Gift register

A gift is given or received, with a person, the family it came from or went
to, an occasion, a date, and an amount, an item or both. The register sums
gifts by family (by person when no family is given), ignoring case and
spacing, with the latest each way. A transaction's page offers to record it as
a gift and links the two; a gift linked to a private transaction is private to
whoever links it.

## Gold jewellery

`/portfolio/jewellery` is a register of pieces of gold jewellery: a name, the
karat (24, 22, 18 or 14), gross weight and net gold weight in grams to three
decimals, whose it is, where it is kept (at home, in a bank locker, or pledged,
with the loan it is pledged against), what it cost and the making charges in
that cost.

- **Built on the portfolio.** Each piece is its own instrument (a commodity, so
  counted as gold) and holding, with one lot: a gram of net weight is a unit,
  and the making charges are the lot's fees, so they are part of its cost. The
  holding sits in a commodity account named for the owner, "Gold jewellery
  (Priya)", made on first use, one for each owner and privacy. Net worth, the
  allocation, the lots CSV and the capital gains statement treat a piece as
  they treat any gold.
- **The gold rate.** Nothing in the app fetches an Indian gold rate, so the
  24-carat rate a gram is typed on the page, with its date. When the latest
  SafeGold statement is newer, its rate is used instead (SafeGold sells
  24-carat gold), and the page says which. Only a SafeGold holding the whole
  household can see is used. A piece is worth its net weight times the rate
  times its karat over 24. Each piece's price is written for the rate's date
  when a rate is saved, when a piece is added and each night. A rate typed for
  an earlier date than the newest one prices that date too, so net worth as of
  that day reads it. A rate over a week old is marked.
- **Selling.** The sale form records the date, what it fetched (or the credit
  given in an exchange) and, optionally, the account the money went to. It is
  the portfolio's sale of the whole holding, so the gain is realised and the
  piece stays in the register, marked sold.
- **A photo** is an attachment on the purchase payment: recording "Paid from"
  when adding a piece makes that transaction, and the piece's page links to it.
- **Weights and karat are fixed** once added, since they set the cost per gram.
  A piece added wrongly is deleted (which closes its lot, so it leaves net
  worth) and added again; Activity can put a deleted piece back.

## Portfolio

### Instruments and holdings

An `instrument` is a tradeable thing: `mutual-fund`, `equity`, `etf`, `bond`,
`commodity` or `other`, with an optional symbol, ISIN, currency, price provider
and classification (`asset_class`, `region`). An instrument is found again by
ISIN, then by symbol and provider; one typed by hand (no symbol or ISIN) is
found again by the same name, ignoring case, with the same kind and currency,
so a second purchase typed by hand adds a lot to the same holding. A holding's
**Buy more** and a scheme chosen from the search both carry the instrument to
the purchase form instead. On the add form, an ISIN or symbol only finds an
instrument the member can see: one held only in another member's private
account is never matched (a new instrument is made), and giving an
instrument an ISIN another already has is refused without naming it.

The add form asks a mutual fund's or ETF's **fund type** (equity, debt, hybrid,
gold; `fund_type`) and sets the instrument's `asset_class` from it when none is
set (for an ETF, which starts as equity by its kind, only before anything is
held in it). Left at "Not sure yet", a mutual fund has no class until it is set
on Allocation, and a gain on it sits in Tax's "could not be placed" line, which
links there. Allocation lists an unclassified fund that has been sold out too.
The shares bought on the add form are entered as units; a fund by amount or
units.

A bond carries a **listed** flag (`instruments.listed`, migration 0065), set
from its holding page. It decides the tax on a sale: a listed bond held more
than 12 months is taxed at 12.5% under 112; an unlisted bond, or one whose
listing has never been recorded, at slab rates (see
[limitations](limitations.md#tax)). A share (`kind = 'equity'`) carries the same
flag, asked as "Listed on a recognised stock exchange" on the add form (ticked
to start) and its holding page. A share recorded as not listed is taxed as
property is: long-term after 24 months, then 12.5% under 112 with no ₹1,25,000
exemption, slab rates before that. A share whose listing was never recorded
(every share added before this) is taxed as listed.

A `holding` is one instrument in one asset account. Its units and cost come from
`lots`, which are FIFO.

A holding of a bond or gold (not a fund or an ETF) can be marked as a
**Sovereign Gold Bond** (`holdings.sgb_origin`, migration 0081), from its
holding page: bought at issue from the RBI, or bought on the exchange. It is on
the holding, not the instrument, because one series can be bought both ways.
From 01-04-2026 a redemption is exempt only for a bond bought at issue and
redeemed at maturity, eight years after the lot's date; anything else is taxed
as a listed security (see [limitations](limitations.md#tax)). Unmarked, a gold
bond is taxed as before and is never treated as exempt. The mark can be undone
from the activity log.

A sale of a share can be marked a **buyback** on the sale form. The mark is kept
in the sale's own record (`detail_json.buyback`) and decides how the Tax page
treats it, by the sale date.

### Events

`holding_events` records:

| Kind | Effect |
|---|---|
| purchase | Opens a lot; optionally creates the paying transaction. |
| sale | Closes lots FIFO, computes realised gain, optionally credits an account. |
| dividend | Records income. |
| split | Adjusts the units of every lot bought before its date by ratio, preserving each lot's cost and date. Lots bought after it are already at the new price and are left alone. The earlier prices it divides are rounded, not cut down, and never reach nil. |
| bonus | Adds one new lot at nil cost, dated on the allotment (section 55(2)(aa)), sized from the lots bought before the record date; those lots keep their cost and date. A 1:1 bonus is ratio 2. |
| merger | Replaces holdings in one instrument with another at a ratio. Lots bought on or before its date are reissued, keeping their cost and date; a lot bought after it is already in the merged scheme's units and is left alone. A merger dated before every lot in the holding is refused as a likely wrong date. A merger kept under the holding's own name restates that instrument's prices up to and including its date per new unit, as a split does, when no other open holding is in the instrument; otherwise 1,000 units at ₹100 merged 1-for-2 would read as 500 units at ₹100. A merger at a ratio other than 1 is refused when a sale dated after it has already sold units bought on or before it, or a bonus issue dated after it is recorded: it would re-count only what the sale left, or the units the bonus was sized from and not the bonus units. Record a merger before the sales that follow it. |
| return of capital | Reduces cost basis. |

A split or bonus dated before anything in the holding was bought is refused as a
likely wrong date.

A split or bonus dated on or before a sale already recorded for the instrument
(in any account) is refused with a sentence naming that sale and its date. The
sale took its units from the lots as they stood when it was recorded, so a
split behind it would rescale only what the sale left, and a bonus would be
sized from the units left rather than the units held on its record date.
Undoing a purchase that a later bonus issue was sized from is refused, naming
the bonus, even past the "changed since" warning: the bonus lot would keep the
units the purchase gave it. Undo the bonus first, then the purchase.

A bonus issue can be undone from Activity while its units are whole and unsold:
no sale, split, merger, return of capital or later bonus dated on or after it on
any holding of the instrument, and none recorded since. Undoing it removes the
nil-cost lot from every holding of the instrument and multiplies the prices
before its date back by the ratio. A split cannot be undone.

A purchase entered after a split or bonus was recorded, but dated before it, is
stored in today's units: its units are multiplied and its price divided by each
later split (its cost and date stay), and each later bonus adds that lot's
bonus units as a nil-cost lot dated the bonus. The Activity entry says what it
is held as. Undoing such a purchase removes its bonus units with it.

A sale takes the oldest units among the lots recorded when it is entered, and
is not re-matched afterwards. So a purchase typed later but dated on or before a
recorded sale, or a sale dated before a recorded sale, does not change which
units the recorded sale took or its gain. The Add a holding and Sell forms say
so, naming the sale, and save only after "Record it anyway". Statement imports,
which go in date order, do not ask.

Record a split or bonus before the sales that follow it. A sale typed by hand
cannot be undone, so where one is already in the way, date the split the day
after the last sale if those sales were entered in the old unit count;
otherwise the holding's lots have to be entered again.

**Bonus issues recorded before migration 0044** were stored as splits: every
lot's units multiplied and price divided, keeping the original date and cost.
0044 rebuilds them as a nil-cost lot dated on allotment wherever nothing has
happened to the holding since. Where a sale, split or later bonus followed, the
gains already realised were booked on the wrong basis and are left for a person
to review rather than rewritten underneath them:

```sql
SELECT h.id, e.date AS bonus_date
  FROM holding_events e JOIN holdings h ON h.id = e.holding_id
 WHERE e.kind = 'bonus' AND EXISTS (SELECT 1 FROM holding_events l
        WHERE l.holding_id = e.holding_id AND l.id <> e.id
          AND l.kind IN ('sale','split','bonus') AND l.created_at > e.created_at);
```

**Undo.** From the activity log, a purchase can be undone while its lot is
untouched; the payment it made from a budget account is deleted with it (and
can be restored like any deleted transaction). Once a sale, split or return of
capital has changed the lot, the undo is refused. A sale, split,
bonus, merger, dividend or return of capital is refused with a sentence saying
what to record instead: none of them keeps the lots as they were before it, so
there is nothing honest to restore, and the log never marks as undone a change
that is still in force. Undoing an instrument's classification puts back the
class it replaced; undoing its creation is refused while anything is held in it.

### Prices

Mutual funds are priced from a keyless public provider by scheme code. Indian
shares and ETFs are priced from the exchanges' own end-of-day files (the
"bhavcopy"), also without a key: a rupee share or ETF given its ISIN or its NSE
symbol or BSE scrip code (on the add form, or under "Where its price comes
from" on its holding page) gets the closing price of the latest trading day.
Foreign shares, and an instrument set up for Alpha Vantage that the files
cannot price, use Alpha Vantage when a key is configured. On such a rupee
share the one symbol serves both, kept in Alpha Vantage's form (`RELIANCE.BSE`,
which the files read as a BSE ticker): a bare ticker or `BSE:…` saved under
"Where its price comes from" is stored that way, and an NSE name or scrip code
is refused rather than saved over the ticker the fallback asks for. Prices are stored
with their date; `price_fetches` records outcomes. Instruments may be marked
`manual_only`, and are then never fetched.

**The bhavcopy** (PRICES-1, `src/portfolio/bhavcopy.ts`). Verified live on
13-11-2026:

| | NSE | BSE |
|---|---|---|
| URL | `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_YYYYMMDD_F_0000.csv.zip` | `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_YYYYMMDD_F_0000.CSV` |
| Form | A ZIP holding one deflated CSV (~0.2 MB, ~3,700 rows) | A plain CSV (~0.9 MB, ~5,100 rows) |
| No file that day | 404 | 200 with BSE's HTML home page |
| Headers | Refuses a request with no User-Agent | None needed |

Both files share the UDiFF header (`TradDt`, `ISIN`, `TckrSymb`, `SctySrs`,
`FinInstrmId`, `FinInstrmNm`, `ClsPric`, ...), read by name. A holding is
matched by ISIN first, then by symbol (NSE's ordinary series, EQ, ahead of BE,
BZ, SM and ST) or BSE scrip code (`FinInstrmId` in BSE's file). NSE's file is
read first and BSE's when NSE does not list it. A holding with an ISIN is
looked for by ISIN in both files before either is searched by symbol, so a
BSE-only share whose ticker is another company's on NSE is not priced as that
company. When a holding's ISIN is on
neither file but its symbol or code is listed under a different ISIN (PRICES-3:
usually a split or face-value change), no price is recorded and the holding
page says the share now trades under the new ISIN and asks the member to check
the units and update the ISIN; an Alpha Vantage share is not priced by its
ticker instead. This is said only when both files were read. The refresh walks back up to
seven days over weekends and holidays; the price is dated by the file's
`TradDt`, never by the day it was fetched. Both files were last modified about
16:35 IST on 13-11-2026, so the equity refresh waits until 18:00 IST; the time
on other days is [unverified].

Only the file is requested, with a generic `User-Agent: Mozilla/5.0`: no
symbol, holding or anything about the household leaves the server. One download
per exchange per trading day serves every holding; days are kept in memory
(four at most), a day with no file is remembered (one found missing on its own
day, before it was published, is asked for again after an hour), and each
exchange is asked at most twelve times a day however often Refresh is pressed,
which also bounds what visitors can cause on the public demo. The count is kept
in memory, per running process: a restart starts it again, so twelve a day
holds for one process, not across restarts. A file over 8 MB, a ZIP that
unpacks past 32 MB or past its own declared size, or one that is encrypted,
multi-part, ZIP64 or compressed other than stored or deflated, is refused.
`BHAVCOPY_PRICES=false` turns it off.

The scheduled refresh takes its time (a jittered, backed-off fetch per held
instrument). The Refresh button does not: each request gets at most 4 seconds,
the jitter at most a quarter of a second, and the whole run 12 seconds. The
AMFI fallback is skipped when there is no time left for it, and instruments not
reached in time keep their cached prices; the notice says how many were
refreshed, how many failed and how many it ran out of time for.

A fund NAV from MFAPI or AMFI is kept only when its date is a real calendar day
and not after today, the same check an exchange rate's date gets. A NAV dated
ahead is counted as a failed fetch and the holding keeps the price it had. A
share price from the exchange files or Alpha Vantage gets the same check.

Recording a purchase stores the price paid as that day's price only when no
price is stored for the day yet, so a holding is never valueless before its
first refresh. A published close already there for the trade date stands; the
price paid no longer replaces it and revalues the whole holding.

A purchase on Add a holding with **Paid from** set, dated before that
account's opening date, is asked about before anything is saved: "Already in
the opening balance?". The opening balance is what the account held on its
opening date, so money that left earlier is already out of it. **Don't record a
payment** (the default) adds the holding and leaves the account alone;
**Record the payment** writes the bank row as well. A script posting the form
answers with `paid_before_opening=record`, or leaves `from_account_id` empty.

The button fetches at most once every five minutes per household
(`MANUAL_REFRESH_GAP_MS`): a press sooner than that fetches nothing and says
when prices were last refreshed and when it can be used again. The last press
is read from the event log, so a restart does not reset it. With `DEMO_MODE`
on, the button fetches nothing at all and says so. The demo restores its seed
on every start, so its prices are those of the day the seed was made, brought
forward only by the scheduled runs while the machine is awake.

Besides the six-hourly tick, every instance (the demo included) refreshes every
held price at 00:00 IST each night (`src/portfolio/nightly.ts`), an in-process
timer like housekeeping. It skips the per-class cadence, since nothing is due
by those hours at midnight, but not the ceilings: the exchanges' twelve
downloads a day and each provider's daily cap still hold, and with
`FEATURE_ASSETS` off it fetches nothing. A process that is not running at
midnight does not make it up later; the six-hourly tick still runs once it is
back.

Prices and valuations older than the configured threshold are reported as stale
on the health page and beside the figures they affect.

### Valuation and currency

A holding's market value is `units × price`, converted at the `fx_rates` entry
for the base currency as of the date being asked about.

Hand-valued accounts (gold, retirement balances, property) carry dated entries in
`asset_valuations` rather than a mutable number. A non-base-currency account's
valuation is converted the same way a holding is; where no rate exists the value
is carried at 1, marked stale, and the page names the currency as counted at 1.

A holding priced in another currency shows its prices in that currency on its
own page (the price, each lot, the price history) and in the sale preview, as
the Portfolio list does: ten US shares bought at $150 read $150.00, beside
their rupee cost. With no rate stored, Portfolio and the holding's page say
"no USD rate stored · counted 1:1", and the page does not split the gain into
price and rate.

The accounts list and an asset's **Revalue**, **Add to** and **Sell** screens
state such an asset's or deposit's value in its own currency, with the rupee
figure at the day's rate beside it ("$200,000 (₹1,70,00,000)"), or "no USD to
INR rate stored" in place of the rupee figure (UI-40). On **Add to**, what you
paid is in rupees and what the whole thing is worth in the asset's currency;
on **Sell**, what you got is in rupees (prefilled at the day's rate) and what
is left in the asset's currency. Each input names its currency.

A **trade** in a non-base instrument is different: the purchase cost and the
sale proceeds are what left and reached the bank, so they are converted at the
rate given on the form, else the stored rate on or before the trade date. With
neither, the purchase or sale is refused rather than booked at 1: a $1,000
purchase is never ₹1,000.

A **sale** left with no rate typed looks first for SBI's telegraphic transfer
buying rate (`tt_buying_rates`, entered at `/portfolio/rates/sbi`) on the last
day of the month before the month of the sale, or up to a week before that day:
the rate and date the Income-tax Rules convert a capital gain in foreign
currency at (Rules 1962 r.115(1), Explanation (2)(f); Rules 2026 r.206, Table
Sl. 6; read 01-01-2027). With none entered it uses the reference rate on or
before the sale date, as a purchase does. The sale form and the saved message
say which rate was used, and the sale keeps it (`detail_json.fx`). Lots keep
the rate they were bought at. The rupee figure credited to the bank is the
same figure, so type the rate the bank actually gave when that matters more.

A rate typed on a purchase or sale is also kept in `fx_rates` for the trade
date (source `trade`) when no rate for the currency is stored within five days
either side of it, so the holding is valued at it instead of 1:1 until a rate
is fetched. It never replaces a stored rate, is not kept when it is more than
50% from the nearest stored one, and a fetched rate is not checked against it.

### Shares from an employer (RSU-1)

Portfolio → **Employer shares** (`/portfolio/equity`) keeps RSU, stock option
(ESOP) and ESPP grants. A grant is the units, the grant date, when vesting
starts, a cliff, how often units vest after it and over how long (a one-year
cliff, then every three months over four years is 12, 3 and 48). The schedule
is worked out in whole shares; the last date takes whatever rounding left.
Unvested units are listed with their value at the latest price and rate, and
are **not counted in net worth** until they vest. "Left the company" marks the
rest forfeited.

**A vest** asks for the date, the units, the fair market value per unit your
employer used (payslip, Form 16 or the broker's release note: for a share not
listed in India the Rules take a merchant banker's value, so the app does not
work one out), and any units sold to cover the tax. It records:

- the **perquisite**, (FMV less any exercise or purchase price) × units, in
  rupees. Per incometaxindia.gov.in ("Taxation of Employee Stock Option Plan",
  read 04-12-2026) that is the salary perquisite, the same FMV is the cost of
  acquisition, and the holding period runs from allotment.
- a **lot** of the units kept, at the FMV, so the portfolio, net worth and
  capital gains read it like any purchase.
- a **sale of the units sold to cover**, from this vest's units only (older
  lots are untouched), at the sale price less the FMV: usually a tiny
  short-term gain.

The rupee rate is SBI's telegraphic transfer buying rate on the last day of
the month before the vest: Income-tax Rules 2026 r.206 (salary row) and
r.207(3), the same table as r.115 of the 1962 Rules. A rate typed on the form
(the one your employer used) wins. A vest can be deleted while its lot is
untouched.

**SBI rates** (`/portfolio/rates/sbi`). SBI publishes its TT buying rates in a
daily PDF with no free feed, so they are entered by hand, one at a time or as
a pasted list of `date, rate` lines, and kept apart from the reference rates
the daily job fetches (`tt_buying_rates`). A day with no SBI rate (a holiday)
takes the one up to a week before. With none, the stored reference rate is
used and every figure that rests on it says so. This works the same with
FEATURE_MULTI_CURRENCY on or off.

**A dividend on a foreign share** (holding page → Dividend) takes the gross and
the tax withheld abroad in the share's currency, and converts both at the
rate for the last day of the month before it was paid (r.206, dividends).

**On the tax page** a card lists the year's perquisite and foreign dividends
with the tax withheld abroad. The perquisite is shown and **not added** by
default, because it is normally in Form 16 (Form 130 from tax year 2026-27)
and so already in the gross; a tick adds it. Foreign dividends are added by
default, with a tick to leave them out. The credit for tax withheld abroad
under a tax treaty, claimed by filing Form 67, is named and not computed.

**Schedule FA** (`/portfolio/schedule-fa`, printable). Schedule FA asks for
foreign assets in the calendar year, not the financial year: the ITR-2 form
for 2026 asks for "the calendar year ending as on 31st December, 2025". For
each foreign share the helper gives the date acquired, the initial value
(what the units held cost, at the rate when acquired), the peak and closing
value, dividends and sale proceeds; for each foreign-currency account with no
holdings, its peak and closing balance. Units held on any day are rebuilt from
lots and each sale's parcels. The peak is searched over every stored price in
the year, so without daily prices it is approximate, and the page says so,
with a list of what is missing. Each figure is converted at SBI's rate for its
own date where entered, else the reference rate, labelled. We could not read
the ITR instructions' rate rule from a primary source, so the page asks you
to check it.

### Returns

XIRR is computed from the dated cash flows of a holding or the portfolio: each
open lot's cost out, each cash dividend back on its date, and today's value back.
A reinvested dividend is not new money: its units are return, not a purchase.
XIRR is shown only once the money has been in for a year, counted from the
first purchase still held. Before that the screen shows the return since that
date instead ("Return since 28-11-2026: -1.50%"), because annualising a few
days of movement turns a 1.5% dip into "-85%". The AI connection's `portfolio`
answer follows the same rule, with `held_since` beside each figure.
Realised gains are reported by financial year and split by holding period, which
is what Indian capital gains treatment requires. The holding period is counted in
calendar months ("more than 12 months"), not days, by the same test the tax
estimate and the sale preview use. In 2024-25 the rates and holding periods
changed on 23-07-2024, so each sale that year is placed by the rules in force
on its own sale date.

### CAS import

A Consolidated Account Statement is parsed, matched against existing holdings,
and applied as a plan the household confirms: which schemes map to which
holdings, which are new, and where units disagree.

Each row is recognised on a later statement by a reference hashed from its
scheme, date, kind, units and amount, recorded on the lot or event it made.
When a parser fix changes how a row reads, the plan also rebuilds the reference
the earlier reading recorded: a row imported before the fix is shown as already
held when what was recorded matches today's reading, and as **Check**
(imported earlier with different figures, not imported again) when it does not,
so the recorded entry can be corrected by hand.

A systematic withdrawal ("Systematic Withdrawal", "SWP") imports as a
redemption, and a systematic transfer as a switch: "STP Out" a redemption,
"STP In" a purchase, and a "Systematic Transfer" that names no direction by the
sign of its units. A reversed row of any kind is shown and not imported.

### CAS: NPS and bank deposits

A depository CAS (CDSL or NSDL) can also carry the household's NPS, when the
subscriber has asked their CRA to include it, and, from about January 2027,
bank deposit accounts. Both are read, shown on the review screen, and recorded
only when ticked.

**NPS.** Each PRAN becomes one retirement balance, and each scheme in it (any
number, in Tier I and Tier II, under PFRDA's Multiple Scheme Framework) is
recorded with its units, NAV and value as on the statement's date. The account
is valued at their total, so net worth reads it like any other retirement
balance. A later statement updates the same account, matched by the PRAN's
last four digits; the same statement again is shown as already recorded. An
NPS balance already typed in by hand (one retirement balance whose name says
NPS) is filled in rather than doubled, and the review lets you pick another.
The review also asks whose NPS it is, because the exit rules differ. NPS
transactions are not imported: the holding they add up to is.

**Bank deposits.** Each deposit is matched against every account already here
by bank and last four digits, including accounts made by statement imports and
accounts the importer cannot see. A match is never added again. A hand-valued
FD or RD that matches is revalued at the statement's balance; an account kept
from its own statements is left alone. An FD or RD not tracked yet is added as
a tracking account. A savings or current account not tracked yet is only
listed: add it under Accounts, as a budget account or one you only watch, and
the next statement will recognise it.

**A deposit entered without its number.** An FD or RD typed in by hand, or
made from a bank statement, often has no account number. When the CAS lists a
deposit whose last four digits match nothing here, but an FD or RD at the same
bank agrees with it on the principal, the maturity date or the amount, the
review offers to link the two: the account is given the last four digits (and,
if it is valued by hand, the statement's balance), and nothing is added. You
can say it is a different deposit instead, and it is added. When two accounts
fit equally, neither is guessed: the review names both and asks you to add the
digits to the right one. A private account of someone else's is never offered.

**Folios with nothing left.** A fund sold out of long ago keeps appearing on
every statement. A folio that closes at no units and brings nothing new is
folded away under a closed section at the end of the review; open it to see or
tick one.

**NPS schemes under their new names.** From 01-12-2026 PFRDA's schemes are
named "<pension fund> NPS <name>", with "Tier II" at the end for Tier II and
no tier at all for Tier I, and the A to E category code is no longer in the
name. Both forms are read; a new-form name with no tier is Tier I, as the
circular says. A statement with the new names still lands in the same NPS
account (matched by the PRAN), and each scheme keeps its identity: by the
scheme ID when the statement prints one (of the form SM and six digits), else
by the same name, else as the one scheme left in that tier from the same fund
manager. The review says "Was …" beside a renamed scheme. Two schemes that
cannot be told apart are not paired by guess.

**Scheme mergers.** SEBI discontinued solution-oriented schemes (retirement and
children's funds) on 26-02-2026 and has them merged into similar schemes. A CAS
prints a merger as units leaving one scheme ("Switch Out - Merger") and
arriving in another ("Switch In - Merger"). The two rows are paired (same fund
house, within a week, the same amount when there is a choice), and confirming
the merged scheme moves its lots into the new one at the merger's ratio, each
keeping what it cost and the date it was bought. No sale is recorded and no
gain appears: a consolidation of schemes is not a transfer (s.70(1)(zj) of the
Income-tax Act, 2025). A merger cannot be undone once recorded. One that does
not add up (the units merged differ from what is recorded, or you already
hold the new scheme in that account) is shown to check, and a merger row with
no other side is skipped. A Life Cycle Fund, SEBI's new group, is named on the
review with its maturity year; its tax class is yours to set on Allocation,
because its share in equity falls as that year nears.

**Not read.** A line in either section that looks like data but cannot be read
with confidence (a scheme with no tier, units × NAV that do not make the value
printed, an NPS row with two figures under column headings that name a value and
no NAV, several figures with no column headings, a deposit with no type or
account digits) is listed under "Not read" with the reason. Nothing is guessed
from it. Long numbers in those lines are cut to their last four digits.

**What the layouts rest on** (checked 02-12-2026; deposits, NPS names and
mergers again 03-12-2026):

| Fact | Status | Source |
|---|---|---|
| NPS can be included in the depository CAS, with the subscriber's consent through the CRA | Verified | PFRDA circular PFRDA/2023/26/Sup-CRA/07, 10-08-2023 |
| Depositories may include bank deposit accounts in the CAS through Account Aggregators, by 31-12-2026 | Verified | RBI, Statement on Developmental and Regulatory Policies, 07-10-2026 |
| CDSL NPS section: "NPS-SP : CRA  PRAN ID : …", a transaction block, "HOLDING STATEMENT AS ON …", rows of scheme (wrapped over two lines, ending "SCHEME x - TIER y"), fund manager, units and NAV to four places, closed by "Portfolio Value … as on …" | Second-hand | The fixtures of an independent parser built on real CDSL statements (casparser, adityadhikale, MIT). No official sample is published. |
| NSDL NPS section | Assumed | Not found. The same reader is used, and one-line rows (scheme, units, NAV, value) are also accepted. |
| Deposits section: a heading line that says only "Bank Deposits", "Deposit Accounts", "Fixed Deposits", "Term Deposits" and the like (with "as on" or "through Account Aggregator" after it), then a table under a header row or "Label : value" blocks; columns bank, account (masked), type, balance, and optionally principal, rate and maturity; columns it does not read (maturity amount, holder, opening date, branch) kept apart | Assumed | No format had been published by 03-12-2026 (NSDL, CDSL and news of the RBI statement searched). Check this against the first real January 2027 statement. |
| Deposit kinds written as Account Aggregator writes them (TERM_DEPOSIT, RECURRING_DEPOSIT, SAVINGS, CURRENT), and dates as 2028-06-15 | Assumed | The data comes through Account Aggregators; whether the CAS keeps their words is not known. |
| NPS scheme names: pension fund + "NPS" + name, "Tier II" suffix for Tier II only, no A to E code, from 01-12-2026 | Verified (copy of the circular) | PFRDA circular PFRDA/2026/47/REG-PF/10 (28-08-2026), amended by PFRDA/2026/52/REG-PF/12 (02-11-2026), as reproduced on staffnews.in |
| NPS scheme ID printed in the CAS, as SM and six digits | Assumed | Not seen in any sample; used only when present. |
| Life Cycle Funds added; Solution Oriented schemes discontinued and to be merged | Verified | SEBI circular HO/24/13/15(2)2026-IMD-RAC4/I/5764/2026, 26-02-2026 |
| A merger printed as a pair of "Switch Out/In - Merger" rows | Assumed | Any row whose description says merger, consolidation or amalgamation is read as one; its side from "out"/"in" or the sign of the units. |

## Net worth

```
net worth = cash + investments + other assets
             − credit cards − loans − owed to family − other liabilities
```

- **Cash**: budget accounts at working balance, and any credit card in credit
  (overpaid, or refunded after the bill was paid), because it owes you that money.
- **Investments**: holdings at market value.
- **Other assets**: hand-valued tracking accounts at their latest valuation.
- **Credit cards**: outstanding balances.
- **Loans**: outstanding principal.
- **Owed to family**: money borrowed from family and friends, at the balance
  derived from its tracking account. (Money lent to them is an other asset.)
- **Other liabilities**: plain tracking accounts whose balance is negative (an
  "other liability", for example), at that balance.

Every line carries the date of its oldest input, and the statement reports the
worst of those. Snapshots are written to `net_worth_snapshots` at month close
and on demand, giving a dated history.

A snapshot for a past date holds that date's figures, not today's: balances
count transactions dated on or before it, holdings are the lots held on it
(later purchases left out, later sales put back, in today's split-adjusted
units at that date's price), loans owe what their draws and payments dated by
then leave, and an account closed since still counts. Closing June in
September therefore records June's net worth on 30 June. A merger after the
date is not unwound.

Totals are computed per viewer: an account a member cannot see is excluded from
the total shown to them, not merely from the list.

**What changed** between two snapshots is broken into seven parts that add up
to the change in the total: money saved (cash added plus what was put into
holdings, net of what came out), market movement, exchange rate, debt repaid
(principal cleared on cards and loans), other assets (hand-valued assets
revalued, deposits grown, money lent), owed to family repaid, and other
liabilities repaid. Snapshots written before migration 0066 did not record the
last two groups. Where either snapshot is that old, those two parts are
replaced by one balancing line, "Other (not recorded before …)", dated from
when recording began, so the parts still sum to the total rather than guess
what was owed then.

## When the ledger and the figure disagree

Three kinds of account show a value the app *derives* rather than counts from
their transactions:

| Account | Shows | So a transaction on it |
|---|---|---|
| Tracking, with a stated valuation | the stated figure (B56) | does not move it |
| Investment | market value of its holdings | is counted nowhere |
| Loan | the amortisation schedule | does not reduce what is owed |

Each makes sense on its own, but together they cause a problem: the app accepted
an entry, stored it, and showed a number that did not include it.

Two things now address that. Plain transactions are no longer offered against
these accounts on the Add screen. Each has a flow that works (revalue, a
portfolio purchase or sale, a loan payment), so offering the account only ever
led somewhere wrong. And `accountDrifts` reports what is already there, or what
a transfer creates, beside the net worth total.

It **reports rather than resolves**, deliberately. Adding the movements is
right for a recurring deposit being paid into and wrong for a revalued flat,
where the stated figure already includes everything. Only the household knows
which it meant, so the divergence is surfaced and they decide. The app does the
same when a statement and the ledger disagree. The threshold is ₹500,
the one Q12 set for loan reconciliation.

## A hand-valued asset over its life

Four things happen to gold, and until recently only two of them could be
recorded:

| | Route | What it records |
|---|---|---|
| Buy it | `/portfolio/asset/new` | The asset, and optionally the money that left to pay for it |
| Buy more | `/portfolio/asset/:id/add` | The payment, and the new total value |
| Revalue it | `/portfolio/asset/:id/revalue` | What it is worth now. No money moves |
| Sell some | `/portfolio/asset/:id/dispose` | The proceeds, and what is left |
| Sell all | the same route, with nothing left | The proceeds; the account closes |

**A sale's proceeds are not income.** Money a sale puts in a budget account,
here or from a holding in the portfolio, reaches Ready to Assign like any other
cash. It is your own money coming back, though, so the income figures leave it
out (the Overview's income chart, FIRE's income and savings rate, a month's
close, the Tax page's starting figure); a gain inside it is reported with your
gains. The sale is recognised by its link to the money it brought in. A
hand-valued sale recorded before migration 0075 kept only a note, so it still
counts. A dividend paid out is earned, and stays income.

Its history is on **its own account page**, reached from Accounts like any
other. A hand-valued asset has no transactions and never will (its worth is
stated, not counted), so where a register would be, it shows every valuation it
has had, with the change between each and the note saying what happened:
*Added ₹50,000*, *Revalued*, *Sold part for ₹80,000*. Nothing is overwritten,
so what you thought it was worth in March is still there in December. R23.2 has
written that series all along; until now nothing displayed it.

**Selling part of it is the ordinary case.** A few grams of gold, not the whole
holding. Disposal used to be all-or-nothing, so somebody selling a portion had
to close the account and open a new one for the remainder, losing the history
to record something that did not happen. Now the sale asks what is left: zero
closes the account, anything else keeps it open at that value.

Only the hand-valued kinds have any of this. A fixed deposit is a tracking
account worth its balance, so there is nothing to state and revalue is not
offered on one (unless it carries terms; see "A deposit that values itself"). Selling it is money arriving in another account, recorded
there. *Buy more* and *Sell* refuse it too, as they refuse a demat or bank
account, whose worth is its holdings or its balance.

What you paid and what it is worth are never assumed to be the same number.
Adding to a pot prefills the new value with the old one and lets you correct it:
gold bought at a premium is worth the market rate the moment you own it.

**Digital gold, gold ETFs and EGRs.** A SafeGold holding (imported from its
statement) is digital gold. The import screen and the holding carry a short
note: SEBI said on 08-11-2025 (press release 70/2025) that digital gold is
neither a security nor a regulated commodity derivative, so the securities
market's investor protections do not cover it, and that gold ETFs and
Electronic Gold Receipts are the SEBI-regulated ways to hold gold. The holding
is tracked exactly as before. A gold ETF is added as an ETF with its ISIN and
priced each evening from the exchanges' files like any ETF; set its class to
gold on the holding. An EGR is added as a commodity, which counts as gold, and
priced by hand (see limitations.md).

## A deposit that values itself

A fixed or recurring deposit, a PPF or an EPF can carry its **terms**: the
kind, the principal (or an RD's monthly instalment), the annual rate, how the
interest compounds, the start date, an optional maturity date, and whether the
interest stays in or is paid out. Terms go on a plain tracking account (fixed
deposit, recurring deposit or other asset): from its account page, or when
creating it on the accounts form. Each set, change or removal is one event in
the activity log and undoes from there.

With terms the account is worth what they make it on whatever day is asked
about, and net worth, the allocation, FIRE, the portfolio and the valuations
screen all read that figure. The arithmetic is pure, in
`src/deposits/accrual.ts`:

| Kind | Value | Default |
|---|---|---|
| `fd` | the principal, compounded from the start date | quarterly |
| `rd` | one instalment a month from the start date, each compounded from its own date; none on or after maturity | quarterly |
| `ppf` | the principal, then the register; interest monthly on the lowest balance between the close of the 5th and the month's end, credited on 31 March | yearly (the only choice) |
| `epf` | the principal, then the register; interest monthly on the balance the month opened with, credited on 31 March. A balance brought forward dated the 1st is the balance that month opened with and earns that month; dated any later day it earns from the next month, as a contribution does (Employees' Provident Funds Scheme, 2026, paragraph 42) | yearly (the only choice) |
| `other` | the principal, then each register entry compounded from its own date | quarterly |

A compounding period is counted in calendar months from the day the money went
in; the part of a period still running earns simple interest for its days,
actual/365. Nothing accrues before the start or after maturity, and a month of
a PPF or EPF still running has earned nothing yet. Interest paid out leaves the
deposit worth its principal. On the Tax page a deposit that pays its interest
out is counted over every day of its year (₹10,00,000 at 7% is ₹70,000 a
year), and a deposit maturing or closed on 1 April keeps that last day. For the kinds that read the register, the terms'
principal stands in for the account's opening balance and every transaction
dated on or after the start date is a contribution (negative is a withdrawal);
an FD or RD ignores its register.

**Rounding.** Growth is carried as fractional paise and rounded once, to the
nearest paisa with a half going away from zero. A PPF or EPF's interest is
rounded when it is credited each 31 March and earns as part of the balance from
then. An EPF's year of interest is credited to the nearest rupee, fifty paise
or more counting as the next rupee, as the Employees' Provident Funds Scheme,
2026 (paragraph 42) does: ₹1,000 at 8.25% earns ₹82.50 and is credited ₹83.
Interest still accruing in an unfinished year is shown to the paisa. ₹1,00,000 at 7% compounded quarterly for a year is 1,00,000 × 1.0175⁴ =
₹1,07,185.90; ₹5,000 a month for a year at 7% quarterly matures at ₹62,315.00;
₹1,50,000 in a PPF on 1 April at 7.1% is ₹1,60,650 on 31 March.

**An EPF across employers (EPF-2).** An EPF's page lists its member IDs, one per
employer under the UAN: employer, joining and leaving dates, whether the
balance has been transferred, and the passbook's employee, employer and pension
(EPS) shares as of a date. These are a record, not part of the computed value:
the register and the terms still make the figure. A member ID with a leaving
date and no transfer is flagged, and so is more than one UAN, on one account or
across the member's EPF accounts: one person should have one UAN, and EPFO
merges them on request. The pension share is not in the EPF balance.

**PF interest over the limit.** Interest on a person's own contributions above
₹2,50,000 in a year (₹5,00,000 where no employer contributes), made from
01-04-2021, is taxable: Income-tax Act, 2025, Schedule II, Sl. No. 4, and Rule
277 of the Income-tax Rules, 2026 (Rule 9D under the 1961 Act). When the
account's page says its register is the member's own share, the excess of each
year's contributions is run through the EPF's own arithmetic as a separate
taxable account, and the year's interest on it is shown on the account and on
the tax page. It is not added to the estimate by itself. Withdrawals are not
taken from the taxable part, and contributions before the terms' start date
are not seen.

**EPF withdrawal rules: not yet in force.** EPFO's board approved on
19-11-2026 a smaller balance kept back after a partial withdrawal (10% in place
of 25%), a 2-month wait for final settlement in place of 12, and a systematic
withdrawal plan for retiring members. They need an amendment to the Employees' Provident Funds Scheme, 2026 (which replaced the 1952 Scheme on 29-06-2026) to be
notified, and as of 04-12-2026 it had not been. The figures are held in
`src/domain/epf.ts` (`EPF_WITHDRAWAL_PROPOSAL`) with no notification date, and
nothing shows a "withdrawable now" figure until the notification is read and
its date set.

**Following the government's rate.** A PPF's rate is reset every quarter and an
EPF's every financial year. Leave the rate empty on a PPF or EPF and it follows
the government's published rate: each month earns the rate in force that month,
from the table in `src/deposits/government-rates.ts`, so a change next quarter
leaves the past alone. The rate saved with the terms is the one in force that
day, for the description only. Months the table does not cover use the nearest
rate in it and the account page names them as assumed: months after its last
quarter (the next rate is not announced, or not yet added), the EPF year still
running (EPFO declares a year's rate after it ends), and months before the
table starts (October 2023 for the PPF, April 2023 for the EPF). Once the
table's last quarter has passed, a PPF's page also says the table needs its
next quarter. A rate typed in is the deposit's own, for its whole life, exactly
as before; every deposit saved before this keeps its own rate. An FD, RD or
other deposit always has its own rate, because a post-office TD, RD, NSC, KVP,
SCSS or MIS keeps the rate it was opened at; the rate field lists this
quarter's published rates to make that rate easy to find.

**Computed, or valued by hand.** The computed figure has a **basis date**: the
latest of the day the terms were last saved, the start date and, for a PPF, EPF
or other deposit, the last contribution on or before the day asked about. A hand
valuation (the valuations screen or Revalue, both of which accept a deposit with
terms) dated **on or after** the basis date wins, because it is newer than what
the arithmetic knows (a passbook figure, for example). One dated before it has been superseded.
The next contribution or a re-save of the terms hands the account back to the
arithmetic. The valuations screen and the account page say which is in force:
"computed from terms" or "valued by hand". A deposit with terms is never
reported as drifting from its ledger.

**Maturity.** The maturity date and amount appear on the account page, on the
cashflow calendar on /schedules (beside the projected balance, not in it, as the
money is in the deposit until it is moved), and in the Overview's due-soon list
when inside its two weeks. A deposit paying its interest out shows each payout
on the calendar and the forecast as money coming in. Nothing is posted: record the money where it lands,
then close the account or set new terms if it was renewed. For a PPF, EPF or
other deposit the maturity amount counts only what has been paid in so far.

**Money from EPFO.** A bank credit whose narration says EPFO, EPF WITHDRAWAL,
EPF SETTLEMENT or the like (by NEFT or UPI) is a withdrawal from the EPF, not
income. When the household has exactly one EPF account the importer can see
(an account with EPF terms, or one named EPF or provident fund; not a PPF, and
not a retirement account valued from holdings), the row waits in Review as a
proposed transfer from it, with a note saying why. It is never approved on its
own. With no such account, or more than one, the row is staged as before.

**Privacy.** Terms are the account's: every route resolves the account through
the visibility guard, a private deposit's maturity is listed only for its
holder, and its events are hidden from the log of anyone who cannot see it.

## Disposing of a hand-valued asset

An asset could be created and revalued but never sold, so gold that paid for a
wedding stayed on the statement forever and the only way out was revaluing it to
zero, losing both the proceeds and the fact that anything happened.

`/portfolio/asset/:id/dispose` records both halves: the asset is valued at zero
on the date and its account closed, and the proceeds are recorded arriving in an
account you choose. Either half is optional: proceeds of zero is a valid answer
for something given away or lost, and "nowhere" is valid if the money has not
landed yet. The dated history stays, because the account is closed rather than
deleted.

Creating an asset asks the mirror question. If you are buying it now, the money
leaves an account you name; if you already owned it, nothing moves. Without that,
net worth rose by the value of the asset with nothing on the other side.

## Counted, or derived

What matters is whether the figure on screen is **counted from transactions**
or **derived somewhere else**, rather than whether the account is tracking.

**Counted.** Budget accounts, credit cards, and most tracking accounts: a fixed
or recurring deposit, a savings account somebody watches without budgeting from
it, "other asset", "other liability". These are worth their balance, so posting
to them is how you say what happened, and they are ordinary everywhere:
listed on Accounts, offered when adding a transaction.

**Derived.** A demat account is worth the market value of its holdings; a loan
or an EMI, what its schedule says; a family loan, the transfers behind it; a
hand-valued asset, its latest dated valuation. A plain transaction against one
of these is stored and reflected in none of them, so they are **not offered
when adding a transaction**. Each has a flow that does work (a portfolio
purchase or sale, a loan payment, a revaluation). `DERIVED_VALUE_SUBTYPES` is
that list.

They all still appear on the Accounts screen, because that is the list of what
the household has.

### Two subtypes that were saying the same thing twice

`deposit` and `receivable` are gone. The first duplicated fixed and recurring
deposits, which are tracking accounts worth their balance. A household with a
fixed deposit had two places to put it and two different behaviours, one where
interest moves the balance and one where it is a number retyped each month. The
second duplicated family lending, which tracks money owed to you better, because
it derives the balance from the actual transfers.

### Where interest on a deposit goes

Into the deposit, as a transaction. A fixed or recurring deposit is a tracking
account precisely so that it can hold one: credit the interest to the account
and the balance (which is what the deposit is worth) moves with it. Nothing
reaches the budget, which is right for a cumulative deposit, since the money is
not spendable until maturity.

Interest that is *paid out* to a savings account instead is ordinary income in
the account it lands in, recorded like any other.

Either way it is taxable, and the tax screen does not read it: enter it in the
gross figure there. That screen asks for gross rather than deriving it for
exactly this reason: what arrived in the accounts this app can see is not the
same thing as taxable income.

**TDS and Form 121 (FORM121-1).** For a fixed or recurring deposit with terms,
the tax page projects the interest accruing in the tax year (for a deposit
closed during the year, up to the day it was closed) and adds it up by
bank (the account's institution, or its name). Past ₹50,000 at one bank
(₹1,00,000 for a senior citizen; ₹10,000 at a company, chosen under *Who it
is with* in the deposit's terms, whose interest also takes no 80TTA or 80TTB)
it shows 10% as likely TDS, and the deposit's
own page tells its holder the same. A Form 121 given to the bank for a tax
year (s393(6), which replaced 15G and 15H from 2026-27) is marked on the tax
page, per deposit or for every deposit at a bank, and makes that deposit's
projected TDS nil for that year. Each mark or unmark is logged in Activity with
the year before and after, and can be undone there by the deposit's holder
(TAX-62). An NRO deposit is shown at 30% plus surcharge
and cess from the first rupee, with no Form 121, and a member whose year is
non-resident is not offered one. With no AIS for the year, the projected TDS
is offered into the tax page's TDS box when it is more than the figure there
(TAX-61); it counts as paid once saved. When the figure there is an employer's
TDS alone, ticking *This figure is salary TDS only* saves it with the projected
bank TDS added on top (`tds_salary_only=1`). Form 121 is stored on the terms
(`deposit_terms.form121_fy`, migration 0087). The limits are in
[limitations.md](limitations.md#tax).
The same projected interest is a line of gross income in the estimate,
*Deposit interest projected from terms* (TAX-40): income from other sources
under both regimes, with no standard deduction against it. Type the bank's
figure to replace it, or 0 when the gross income already includes it. Before a
gross is saved, a periodic-payout deposit is left out of it, since its payouts
are already in the ledger's income (TAX-60). For a
year with an AIS imported the line is not added: the AIS's interest is used.
A deposit's interest is its holder's ("Whose name is on it"). With two or more
full members, terms given on Add an account or later on an account with nobody
named come with that choice, set to whoever is adding them; with one full
member (view-only members do not count) the deposit is theirs. A deposit held
jointly is in nobody's estimate, and the tax page names it.

**Do not also state a valuation on a deposit you track this way.** A stated
figure overrides the balance (B56), so the interest transactions stop counting.
`accountDrifts` reports it if it happens.

### "Other liability" is a debt, so it is on Loans

It appears under *Everything you owe*, alongside money borrowed from family.
That table used to show only loans and credit cards, which made its heading
false.

## Financial independence

```
target        = annual spending ÷ withdrawal rate
years to hit  = ln(target ÷ corpus) ÷ ln(1 + real return)
```

**Spending** is money leaving categories over a trailing window, annualised:
the same measure the buffer uses (`envelopeSpendBetween`), so a card swipe
counts on the day it happens and settling the card afterwards does not count
again. This matters more here than anywhere else in the app: the target is that
figure multiplied by roughly thirty, so an error arrives multiplied too.

**Corpus** is only what can actually be drawn down:

| Counted | Held apart | Not counted |
|---|---|---|
| Budget accounts, savings and current accounts you only watch, investments, deposits, commodities | Retirement balances (EPF, NPS) | Physical assets, and anything with no asset class set |

**NPS** follows PFRDA's exit rules of December 2025 (press release of
19-12-2025): Tier II can be withdrawn at any time and is counted as available
now. Of Tier I, only what can come out as a lump sum is counted at the unlock
age: up to 80% for a non-government subscriber, 60% for a government employee,
all of it for a corpus up to ₹8 lakh, and between ₹8 and ₹12 lakh the larger of
₹6 lakh and that share. The rest buys a pension (an annuity) and is listed
under Not counted. With your age given, the rule is judged on Tier I grown to
the unlock age at the real return assumed plus an inflation assumption (the
*Inflation (%), for the NPS exit rule* box, 6% unless you change it), because the ₹8 lakh and ₹12 lakh lines are fixed sums of rupees
and the balance they are measured against is the one in the rupees of the exit
year. The share the rule allows is applied to today's Tier I; with no age, the
rule is judged on today's balance. The inflation figure is used for nothing
else: the rest of the page stays in today's rupees. The tiers are split as on the latest CAS. A retirement balance typed in by hand whose name
says NPS is treated the same way, as a non-government NPS. Before this, the
whole NPS was counted at sixty.

A savings or current account you only watch counts as available now, and one
in another currency (a Singapore savings account, say) is carried at the rate
for the day, on this screen and on the net-worth statement. With no rate stored
for its currency it is counted one for one, and the screen says so: the line is
marked "counted 1:1" and a note above the list names the currency.

A home is on the net-worth statement and not here, because you cannot sell a
tenth of it each year. Everything excluded is listed on the screen with its reason, so
the gap against net worth is visible rather than mysterious.

**No further earnings are assumed.** The corpus grows on its own real return
and by nothing else: no salary, no continued saving. The screen answers "when
is what I already hold enough", not "when could I stop if I keep saving at this
rate". The second needs a contribution assumed decades forward, which the screen
cannot rely on. Income and the savings
rate are still shown, because they explain the gap; they are not projected.

**The bridge.** A provident fund cannot be drawn before 58–60. Given an age,
the screen reports the years between stopping and that unlock, and whether the
drawable corpus alone covers them at current spending. Growth during the bridge
is deliberately ignored, so the bridge does not depend on a good decade of
returns.

The default withdrawal rate is 3.5%, not 4%. The familiar figure comes from US
data over a 30-year retirement; Indian inflation has run higher and retiring
early asks the money to last longer. The page shows what 4% would claim beside
it rather than hiding the disagreement. Rate, real return, age, whether
locked balances count, and the inflation used for the NPS exit rule are all
controls.

Totals are per viewer, as everywhere else: a private investment account never
reaches another member's corpus, since a total including what they cannot see
would publish it by subtraction.
