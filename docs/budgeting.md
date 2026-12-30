# The envelope engine

## Definitions

| Term | Meaning |
|---|---|
| **Envelope** (category) | A named balance that money is assigned to. Balances roll forward month to month. |
| **Assignment** | An absolute amount of money placed in one envelope for one month. Stored per `(month, category_id)`. |
| **Ready to Assign** | Money available and not yet assigned. Computed, never stored. |
| **Activity** | The sum of transactions filed against an envelope in a month. |
| **Available** | An envelope's balance: opening + assigned + activity. |
| **Budget account** | An account whose balance is spendable and feeds Ready to Assign. |
| **Tracking account** | An account counted in net worth but not in the budget. |
| **Payment envelope** | An envelope owned by a credit-card account, holding cash to clear it. |

## Ready to Assign

```
Ready to Assign = income to date
                − assigned across all months
                − held for next month
                − cash overspend carried in
                − unfunded credit absorbed
```

Only budget accounts contribute income. An account's opening balance is income
in the month of its opening date.

## Envelope balance

```
available(month) = available(month − 1)          [rollover]
                 + assigned(month)
                 + activity(month)
```

A positive balance rolls forward in full. A negative balance is resolved at the
month boundary by the overspend model.

## Overspend models

Set per household (`household.overspend_model`).

| Model | Cash overspend at rollover | Credit overspend at rollover |
|---|---|---|
| `reduce-rta` | The negative balance is cleared and subtracted from the next month's Ready to Assign. | The envelope reopens at zero and the card's payment envelope gives the same amount back, so it is not topped up with money no envelope had; the card shows it as unfunded. |
| `carry-negative` | The negative balance rolls forward on the envelope. | As above. |

**Covering** an overspend moves money from another envelope into the overspent
one, within the same month.

Cash and credit overspend are treated differently because they are different
facts: a cash overspend has already left a bank account; a credit overspend has
increased a debt that no envelope is funding. Paying that debt from a bank
account before funding it overspends the card's payment envelope, which is then
an ordinary cash overspend, because the cash really left.

## Credit cards

An account of kind `credit` owns exactly one payment envelope, created with the
account and managed by the application.

When a transaction is filed against a credit account:

1. The amount is recorded as activity on its spending envelope.
2. The same amount moves into the card's payment envelope.

The money is therefore committed at the moment of spending, not at the moment
the statement arrives.

Spending is counted the same way wherever it is reported. The Overview's
"Spent this month" and the Out line of Reports' "Income and spending" are both
envelope spending (`envelopeSpendByMonth`): a card purchase counts on the day
it was made, and paying the card off is a transfer, not counted again. A
refund, to a card or to the bank, is filed to the envelope it came back to and
nets against that envelope's spending in its month, floored at 0, so ₹50,000
bought and refunded is nothing spent. In on that report is money arriving in
budget accounts for no envelope (Ready to Assign), with refunds, loans paid in
and sale proceeds left out, and Net is In less Out. FIRE and the buffer
(`envelopeSpendBetween`) net refunds the same way. A purchase recorded through
the portfolio (a transaction named on a lot) is saving, not spending, on every
one of these, even when it is filed to an envelope.

### Funded and unfunded

```
owed       = max(0, −outstanding)
reallyFunded = payment envelope balance − attributed credit overspend
unfunded   = min(owed, max(0, owed − reallyFunded))
startingDebt = min(owed, max(0, −opening_balance))
```

`unfunded` is bounded by `owed`: the figure can never exceed the balance it
describes. `startingDebt` is the portion of what is owed that arrived with the
account, for which no transaction exists; the interface states this where it
applies.

`outstanding` is taken at the same moment as the envelope it is weighed
against: for a past month, the card's balance at that month's last day (zero
before the card was opened); for the current and future months, today's
balance.

## Targets

| Type | Needed this month |
|---|---|
| `monthly` | The target amount, every month. |
| `refill` | `max(0, amount − opening balance)`. |
| `by-date` | The remainder spread across the months to `target_date`; nothing once that month has passed. |
| `debt-payoff` | The instalment the linked loan requires; kept in step with the loan's schedule. |
| `spending` | The target pro-rated by day of month. |

`underfunded = max(0, needed − assigned)`. The budget screen totals these and
reports the next scheduled income date alongside.

The Categories page sets three of these by hand: an amount **each month**, a
level to **refill up to**, or (with a date) **by a date**. It shows which kind
a target is and sends it back, so a refill target (the starting template gives
some) saved unchanged stays a refill; a request that names no kind keeps a
stored refill as a refill.

## Held for next month

`held_for_next_month(month, budget_id)` removes an amount from that month's
Ready to Assign and returns it in the next. It appears as its own term in the
identity.

Each budget holds its own: the Hold page acts on the budget being viewed and
takes the amount out of *that* budget's Ready to Assign, and the combined view
adds the budgets' amounts together. (Until this was fixed every hold was written
with no budget at all, so the budget pages never saw it: "Held ₹500" was
reported and Ready to Assign did not move.) A row with no budget reads as the
household's. The table is keyed by `(month, budget_id)`; on a database still
keyed by month alone, a second budget holding money in a month another already
holds in is refused until the table is rebuilt.

A hold larger than that budget's Ready to Assign plus what it already holds that
month is refused, naming the figure ("Ready to Assign holds ₹1,29,700.50; hold
that or less"). Lowering a hold is always allowed.

## Goals

A goal has a target amount, an optional target date, and one or more envelopes.
Progress is the sum of those envelope balances against the target. Completing a
goal offers three endings: *spend it* leaves the money in the envelope; *back to
Ready to Assign* un-assigns the envelope's balance in the current month; *roll
into a new goal* creates the next goal on the same envelope, so what was saved
counts toward it. A target date it cannot read ("31-31-2027") is refused, as on
adding and editing a goal, and the old goal stays open.

A dated goal's monthly figure is what is left to go spread over the months
left. Money spent or moved out of the goal's envelope during the month, and not
put back, is counted in what is left: ₹1,20,000 due in six months with ₹60,000
held and ₹5,000 spent asks for ₹10,833.34 a month, not ₹10,000.

## Month close

Closing records income, spending, assigned and commitments for a month in one
budget, takes a net-worth snapshot, and writes an event. Closed months can be
reopened. Each budget closes independently, and counts only its own money: a
transaction belongs to it through the account it moved on or the envelope it was
filed to, as in the reports. The page is read as the member looking at it, so
another member's private envelope never appears under "Where it went", and "Is
next month funded?" is this budget's Ready to Assign alone.

"Came in" and "spent" are counted as on Reports and the Overview
(`spendingAndIncome`): came in is money arriving in a budget account for no
envelope, less loans paid in and sale proceeds; a refund, to a card or the
bank, nets against its envelope's spending, floored at 0, and is never income.
Money that left filed to no envelope is still counted as spent; a purchase
recorded through the portfolio is not spent. Spending another member paid from
their private account into one of this budget's envelopes is counted too, as
one total per envelope without the account or payee, so the close each member
reads agrees with the one on record and with the Overview.

## Commitments between budgets

A personal budget can commit money to the household budget: an envelope in the
personal budget carries `commits_to_budget_id`. Assigning to it increases the
household's means without a transfer between accounts. Spending from the
household on that member's behalf reduces it.

Nothing is filed *to* a commitment envelope. Its balance is the claim itself,
and the receiving budget counts only what was assigned to it, so spending filed
there lowered the claim with no expense anywhere to meet it. ₹224 left the
household's books out by −₹224 in every month after. Spending for the household
is filed to the household's own envelope, which is what lowers the commitment.
The pickers do not offer a commitment envelope, and every filing path (a
transaction, a split line, a recategorise, the review queue, rules, schedules)
refuses one.

The envelope is opened automatically the first time anything crosses the two
budgets. Undoing that "opened" event is refused while a filing, a split line or
a card payment still crosses them. The filings name the other budget's
envelope, not this one, so nothing else would stop the claim being lost.

The claim appears in the identity as `due from other budgets`. The standing of
a commitment envelope is described as **overfunded**, **underfunded** or
**square**, never as debt.

An `even_call` settles a lopsided month by moving an agreed amount between
budgets.

## The identity

```
Σ budget-account balances  +  due from other budgets
    =  Σ category balances  +  Ready to Assign  +  held for next month
       +  Σ future assignments  −  unfunded credit absorbed
```

`identityResidual(state)` must be exactly `0` for every month in every budget.
Derivation: [dev/01-engine-derivation.md](dev/01-engine-derivation.md) §1.

## A budget's currency

With `FEATURE_MULTI_CURRENCY` on, each budget has one currency, rupees unless
another was picked when it was opened. Everything on the budget screen is in it:
envelopes, assignments, targets, Ready to Assign and the reports. An envelope
never holds a second currency. Settings › Currencies changes a budget's
currency while it has no transactions, opening balances or assignments; after
that it is fixed. Two more things fix it, because each is a figure another
budget holds too: spending from another budget's account filed to one of its
envelopes, and a balance between it and another budget that has been called
even. The refusal names which one is in the way.

Targets, goals, schedules, money held for next month and a card's limit can be
typed before any money arrives. A change of currency keeps each of them as
typed: a target of 5,000 is still 5,000, now in the new currency. Nothing is
converted at a rate. The budget's accounts that have nothing recorded in them
move to the new currency with it. If a figure has more decimal places than the
new currency keeps (₹10.50 into yen, which has none), the change is refused and
names the figure, so it can be rounded first. Undo in Activity puts the old
currency, the figures and the accounts back.

An edit recorded before the change (a target, money held, a goal, an
assignment, a schedule's amount or a card's limit) holds its figure in the old
currency. Undoing such an edit in Activity after the change is refused, with a
sentence naming the change, rather than writing the old figure into the new
currency (a ₹3,000 target would have come back as ¥3,00,000). Type the figure
again instead. The same holds the other way, for an edit made after a change
that has itself been undone.

An account in another currency still funds the budget. Each of its transactions
is converted once, at the rate on its date, and the budget only ever sees that
converted figure. So the identity above holds exactly with foreign accounts in
it, and a rate that moves later does not rewrite a month already lived. When the
gap between what a foreign balance was booked at and what it is worth today is
worth bringing in, **Revalue** on the account posts it to Ready to Assign
(accounts.md, Accounts in another currency).

Commitments, filing into another budget's envelope and paying another budget's
card are refused between budgets in different currencies: the claim would have
no single currency to be counted in.

## Viewing past months

A past month's figures are computed with the data as it is now. Assignments made
in later months are subtracted from the earlier month's Ready to Assign, so a
past month can read lower than it did at the time. See
[dev/01-engine-derivation.md](dev/01-engine-derivation.md) §4 and
[limitations.md](limitations.md).

The budget screen's ‹ stops at the first month with an account, a transaction
or an assignment in it. The engine walks at most a century (1,200 months) up to
the month being viewed, so anything older is left out rather than pushing the
present out of the walk, and an assignment or move more than a century back is
refused (422). Setting such a row back to zero is always allowed.

## Merging two categories

Sometimes two envelopes turn out to be the same envelope. Merging moves
everything from one into the other and deletes the loser:

- **Assignments are added, month by month,** rather than moved. `assignments`
  is keyed `(month, category_id)`, so two categories assigned to in the same
  month collide, and resolving that collision by keeping one row would take
  money out of the ledger without taking it out of any account. The identity
  would break by exactly the amount discarded.
- **History follows**: transactions, splits, staged imports, schedules, a
  loan's payment envelope, goal membership, and the import rules that file
  into it (which used to keep naming the loser, drop off /rules and go on
  filing into the deleted envelope). Migration 0056 moves the rules an earlier
  merge left behind, and switches off any still naming a deleted envelope.
- **The winner's target stands.** The loser's is inherited only where the
  winner has none. Two targets cannot both apply, and the category being kept
  is the one whose intent was meant to survive.
- The rollup cache is dropped and rebuilt, because it is keyed by category.

It refuses two things. **A card's payment category**, on either side: its
activity is derived from the card account rather than stored (R6), so a merged
one would lose that link or give the winner a second. It also refuses **a merge across
budgets**: two budgets are two people's money, so moving a balance between
them is a transfer rather than a rename, and it would tip a private envelope's
contents into the shared budget where everyone can see it.

Moving an envelope to another group stays inside its budget: a group in
another budget is refused, because the group decides which grid shows the
envelope while the envelope's own budget decides whose money it is. Moved
across, it vanished from its own grid while its money still counted there.

Compare `deleteCategory`, which insists the balance is already zero and only
remaps transactions. Use Merge when the balance needs to be kept. On the
Categories page, **Merge…** on an envelope's row opens a short page with the
envelopes of the same budget it can go into.

**Deleting an envelope with history needs somewhere for that history to go.**
Delete removes the envelope's assignments, and the engine stops reading a
deleted envelope, so spending left filed to it was spending nobody counted:
₹1,000 assigned and ₹1,000 spent (balance ₹0) handed the ₹1,000 back to Ready
to Assign while the bank still showed it gone. So delete is refused while any
transaction or split line (trashed ones included) is filed to the envelope,
unless a remap target is given; the Categories page points to Merge instead.
Nothing new can be filed to a deleted envelope either (a schedule or rule saved
before the delete is refused rather than filed into nothing, "Apply to
existing" included). A remap takes the envelope's rules along with its history,
and undoing the delete takes them back; without a remap, a delete is refused
while a rule files into the envelope, naming the rule. Schedules and their
envelope lines are treated the same way, along with imported rows still waiting
in Review: a remap moves them (a merge does too), and without one the delete is
refused, naming the schedules. Left behind, a schedule's every "Mark paid" was
refused for naming a deleted envelope.

Deleting a **group** takes the tombstones of its deleted envelopes with it, so
it is refused, by a sentence, while anything still points at one of them:
transactions, split lines, schedules, a balance called even (the list is read
from the schema's foreign keys). An import's proposed envelope does not hold the
group: a proposal for an envelope that no longer exists is cleared, and undoing
the group's delete puts it back.

A remap target has to be an envelope that counts spending: a live one, in the
same budget, and neither a card's payment envelope (its activity is derived
from the card, so ₹1,000 remapped into it vanished from the budget) nor a
commitment envelope. Merge refuses a commitment envelope as the winner for the
same reason.

Undoing a delete gives back what the delete took: the envelope's assignments in
every month, its target, and (after a remap) the transactions and split lines
that were moved, provided they still sit in the envelope they were moved to
(anything re-filed since stays where it was put). Deletes recorded before this
kept no such record, and their undo restores the envelope alone.

## Splitting a transaction

A split files one payment to more than one envelope. A supermarket bill might
be half groceries and half household, or a bank charge might come with a
transfer.

### Envelope lines instead of a main category

A transaction has envelopes, usually one. So every screen that files money
(add a transaction, edit one, add a schedule, edit one) shows the same control:
a **list of lines**, where

- the **first carries no amount** and takes whatever the others leave;
- the rest are behind *Split it across more than one*, and name an amount.

One line is an ordinary single-envelope entry, which is what almost every
transaction is. Two lines make it a split without the first ever being retyped:
add a ₹900 line to a ₹2,400 bill and the first becomes ₹1,500.

Lines are posted as `split_category_N` / `split_amount_N`, the same names on
all four screens, so they agree about what a split is. `split_amount_0` is not
read: the first line's amount is computed, never typed.

This replaced a separate "main category" box sitting above a split section, and
with it a whole class of bugs. The box meant nothing while the section was in
use, so the form emptied and disabled it. That destroyed whatever had already
been chosen, left an empty box the form then refused to submit, and gave no way
back to a single envelope. Removing the box removed every question about what it
should say and whether it was required.

**The lines can no longer disagree with the total.** The remainder is computed
rather than typed, so the household no longer has to get the arithmetic right,
and there is no refusal for getting it wrong. What is refused is
only the case that has no reading at all: later lines claiming the total or more,
which would leave the first line nothing or a negative amount.

When lines are present the transaction's own `category_id` is **null** and the
lines carry the categories. Setting both would file the amount twice. B99's rule
still holds: money out needs an envelope, and the first line is that envelope,
so it is required for an expense whether or not the entry is split.

A split transaction's amount changes only with its lines (or by filing it whole
to one envelope). `updateTransaction` refuses a new amount on its own: the old
lines stayed, so a ₹3.36 card charge split ₹1.12 / ₹2.24 and edited to 3 paise
left the card's payment envelope ₹3.33 ahead of the card.

### Going back to one envelope

**One line means one envelope.** Clear the extra lines and the split is removed;
the first line's category becomes the transaction's or the schedule's own. It
used to be refused as "not a split", which was a dead end.

Clearing the *first* line is how you say "no envelope". On money coming in that
is ordinary: it lands in Ready to Assign. On an outgoing schedule with nothing
else to post to it is **refused**: each time it was marked paid it would record
a payment into nothing, which is the queue of unrecorded spending the envelope rule exists to
prevent.

A present-but-empty first select means "clear it", not "no lines were sent". The
two used to be indistinguishable, and reading it the other way made clearing an
envelope a save that reported success and changed nothing.

### A blank first line

Blank means **no envelope**, and what that is worth depends on which way the
money is going.

- **Money in:** ordinary. The remainder lands in **Ready to Assign**, stored as
  a line with a null `category_id`, which is what Ready to Assign is. A
  ₹50,000 salary with ₹5,000 named for provident fund leaves ₹45,000 waiting to
  be given a job, and `identityResidual` comes out at exactly zero.
- **Money out:** refused on all four screens. An expense with an uncategorised
  remainder is precisely the queue of unrecorded spending B99 exists to prevent.

The rule is `outgoingLacksEnvelope`, and it checks the **lines**, not only the
single-envelope case. That distinction matters: "this entry is split, so it
names its envelopes" was true until the first line became one that may
legitimately be left blank. Until this was fixed, `/add` refused an
uncategorised expense and the other three screens wrote one, and none of the
four handled the income case at all. The create routes skipped a blank first
select as "no line sent", which promoted the second line to first and filed the
**whole** amount into it: ₹50,000 of salary, all of it in provident fund, with
nothing refused, because a single-envelope income is a perfectly legal
transaction.

### The browser side of the form

The envelope select is *also* the thing the browser can decline to send. A
disabled select submits nothing. The client script kept disabling it, which was
correct under the old form but wrong once the box became the first line, so a
₹5,000 expense with ₹1,200 on the second line arrived with no first envelope and
was filed whole into the second. The forms and the server were both correct; the
bug was in the client script between them. `client-envelope.test.ts` runs that rule
against a stub DOM for exactly this reason.

## A transfer that costs something

IMPS above a threshold, NEFT at some banks, a demat transfer, the markup on a
currency conversion. The two legs of a transfer used to have to be equal, so a
charge had to be entered separately by hand, and if it was not, the account
stopped matching the statement.

A transfer may now carry a fee. It comes out of the **sending** account on top
of the amount, so ₹10,000 sent with a ₹5 charge leaves ₹10,005 and delivers
₹10,000, which is what the statement will say.

The fee needs a category, because it is spending. Money leaving the budget
accounts with no envelope against it would come out of Ready to Assign instead,
and the household would find its unassigned money shrinking with no line item to
explain it.
The form's envelope for the charge starts on *Choose…* rather than on the
first envelope in the list, so a fee typed in a hurry never lands in Rent. A
charge with no envelope picked is refused, and a transfer with no charge needs
none.

It is recorded as a **third transaction, deliberately outside the transfer
pair**. Inside the pair the two legs would no longer cancel, and every report
that excludes transfers would quietly swallow a real expense. Outside it, the
charge behaves like any other categorised spend: it appears in the envelope, in
the reports, and in the month's spending, where you would look for it.

## A schedule that splits

The two most regular payments a household has are both splits. A salary arrives
and is immediately three things: provident fund, tax deducted, and what landed.
Rent is rent plus maintenance plus parking, one payment on one date. Both had to
be entered and split by hand every month, which is the work a schedule exists to
remove.

`schedule_splits` mirrors `transaction_splits` rather than inventing a second
shape, because when the schedule posts, one becomes the other. The lines work
the same way too (the first line takes the remainder), which matters most here:
a recurring split that was quietly wrong would repeat itself every month until
somebody noticed.

When a split schedule posts, the transaction's own `category_id` goes null and
the lines carry the categories, the same rule as a hand-entered split. Setting
both would file the amount twice.

A schedule with no amount cannot be split, since there is nothing to divide, and
a card's payment envelope cannot be a line for the usual reason (R6).

Changing a split schedule's amount re-files its lines the same way: the first
takes whatever the others leave. ₹1,000.01 split ₹666.68 / ₹333.33 and changed
to ₹500 becomes ₹166.67 / ₹333.33. If the other lines alone already use up the
new amount, or are money going the other way, the change is refused with the
numbers rather than stored, because a schedule whose lines no longer add up
could never be marked paid. Undoing the change puts the lines back with the old amount.
The edit form records an amount change and its new lines as two entries on the
activity page; undoing the lines entry restores the amount with them, and an
undo that would still leave lines and amount disagreeing is refused.

## When a schedule comes round again

A month-based schedule (monthly, quarterly, half-yearly, yearly) remembers the
day it was set to, not the date its last occurrence happened to land on. A rent
on the 31st goes 31 Jan, 28 Feb, 31 Mar; it does not settle on the 28th after
February. The day moves only when somebody moves the due date.

**Schedules created before migration 0048** had their day read back from the
due date, so one that had already slid from the 31st to the 28th is backfilled
as the 28th, because the day it was set for is not recorded anywhere reliable. Moving
its due date back to the 31st once re-anchors it for good. Schedules the old
`skip` policy ended (next due empty) can be found with
`SELECT id, name FROM schedules WHERE next_due IS NULL AND short_month_policy = 'skip'`
and given a due date again.

Undoing a change to a schedule's **split** puts back the lines and envelope it
replaced. It used to delete the schedule, because those events recorded no
before-state and undo read that as "this was a creation".

Undoing **Mark paid** removes the transaction it recorded and puts the due date
back; undoing **Skip** puts the skipped occurrence back. If the recorded
transaction has been edited since, the undo is refused rather than throw the
edit away; delete it from the register instead.

The short-month policy decides what happens in a month without that day:

| Policy | 31st, in February 2026 |
| --- | --- |
| `last-day` | 28 Feb |
| `next-day` | 1 Mar, and March's own 31st still comes |
| `skip` | nothing in February; the next is 31 Mar. The schedule carries on. |

Marking an occurrence paid moves the schedule on from the date it was **due**,
not the date it was paid. Rent due on the 15th and paid on the 20th of the next
month leaves that month's 15th still due; a quarterly payment due 15 Mar and
paid 2 Apr is next due 15 Jun, not 15 Jul; a Monday payment made on a Wednesday
stays a Monday schedule. The transaction is still dated the day it was paid.
Paying early works the same way: due 15 Mar, paid 10 Mar, next due 15 Apr.

### Suggested schedules

Suggestions come from three or more transactions with the same payee at a
steady rhythm. They keep the direction they were seen in (a salary is proposed
as money coming in, a bill as money going out), and a payee seen both ways is
judged on the way it mostly goes, with the odd refund left out. A monthly
rhythm is projected in whole months on the day it usually falls, so a salary on
the 1st is next expected on the 1st, not 30.75 days after the last one.
"Not a schedule" is remembered for that payee: the suggestion does not return.

### The cashflow calendar and cards

A card's balance is not cash leaving on the day it is charged; it leaves on the
due date. What a card owes today is projected once: the unpaid part of a
recorded statement on that statement's due date (today, once it has passed);
the rest by the billing cycle, what the last statement date took in on its due
date and what was spent after it on the next one. A card with no statement day
pays it all on its next due date. A
schedule billed to a card leaves cash on the due date of the statement it falls
into. With the statement on the 20th and due on the 5th, a charge on 12 Oct is
paid on 5 Nov. A
schedule on a tracking account does not move cash. The same rule holds in every
scope, and a budget's projection takes only that budget's accounts and cards.

An outgoing schedule paid from cash and not ticked off by its due date is still
owed: its most recent missed occurrence is projected today, marked "overdue
since" the first date not ticked off, as the schedule is in the list. Only that
one; older missed ones and money coming in are not projected on a guess.

The calendar also counts interest a deposit pays out, on each payout date, and
re-prices a loan's instalments from a rate change recorded ahead.

### The cash-flow forecast

`/forecast` takes the calendar's items and follows each Budget account on its
own for 3, 6 or 12 months: its lowest point and the day of it, the first day it
goes below zero or below a floor you choose, and where it ends. Insurance
premiums and your own advance-tax instalments still due are added. An item the
app cannot place on one account (a card's bill, deposit interest, a premium,
advance tax, a schedule with no account) moves the total only, and the page
says how much that is.

A **what-if** is a named list of changes laid over the forecast and compared
with it: a one-off or recurring amount in or out, something taken out from a
date, a schedule's amount changed from a date (a salary rise), a loan
prepayment (keeping the instalment, or lowering it), or a new loan. It is kept
until removed, is private to whoever made it unless shared with the household,
and never posts a transaction or changes a schedule, loan or account.

## Rules that build a value

A rule's text actions (`setMemo`, `setPayee`) may interpolate `{field}` from
the transaction: `UPI ref {reference}`, `{merchant} via {channel}`. The fields
are the ones already extracted from narration (`channel`, `vpa`, `merchant`,
`reference`) plus `narration`, `importedPayee`, `payee`, `memo`, `date` and
`cardLast4`.

An unknown placeholder is **left exactly as written**. `{refrence}` that
silently became empty would look like the rule working, and leave empty memos
with no reason for them. A known field that happens to be empty does become
empty, because that is its value.

It is substitution only, with no arithmetic, conditionals, calls or recursion,
so a narration containing braces cannot inject a placeholder of its own. A rules
engine that evaluates expressions can loop, fail at run time, or be handed
something hostile from a bank statement, and the benefit does not justify that
risk.

## Data written before the engine audit fixes

Most of what older versions stored wrongly is corrected automatically:
migrations 0050–0052 rebuild held-for-next-month per budget, drop the rollup
cache so sealed months are recomputed, and bring back (hidden) any envelope that
was deleted while spending was still filed to it (merge those into the right
envelope to settle them). Migration 0054 recomputes the income and spending
stored on every closed month from that budget's own transactions; they had
counted every budget's. At every start, `repairCrossBudgetClaims` opens the
commitment envelope for any cross-budget card payment that was recorded without
one; it is a no-op once history is clean, and it logs a count of any pair the
current rules would refuse.

Two things need a person, because the right answer depends on what was meant:

```sql
-- Spending filed straight to a commitment envelope (now refused): re-file each
-- to the envelope it was actually for.
SELECT t.id, t.date, t.amount FROM transactions t JOIN categories c ON c.id = t.category_id
 WHERE c.commits_to_budget_id IS NOT NULL
UNION ALL
SELECT s.transaction_id, NULL, s.amount FROM transaction_splits s JOIN categories c ON c.id = s.category_id
 WHERE c.commits_to_budget_id IS NOT NULL;

-- Envelopes sitting in another budget's group (now refused): move each back.
SELECT c.id, c.name FROM categories c JOIN category_groups g ON g.id = c.group_id
 WHERE COALESCE(g.budget_id, 'budget-household') <> COALESCE(c.budget_id, 'budget-household');
```
