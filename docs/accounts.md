# Accounts and transactions

## Account kinds

The **kind** determines how the engine treats an account. The **subtype**
determines what the interface calls it and which extra fields apply.

| Kind | Subtypes | In the budget | In net worth |
|---|---|---|---|
| `budget` | `savings`, `current`, `cash`, `wallet` | Yes, feeds Ready to Assign | Yes, as cash |
| `credit` | `credit-card`, `charge-card` | Owns a payment envelope | Yes, as a liability |
| `tracking` | `savings`, `current`, `asset`, `liability`, `loan`, `emi`, `fixed-deposit`, `recurring-deposit`, `family-loan` | No | Yes |

`savings` and `current` appear under both `budget` and `tracking` on purpose.
Whether you budget from an account is your decision about that account, and does
not depend on what sort of account it is. A salary account you assign every rupee of and
a parent's account you only keep an eye on are both savings accounts.

Because of that, the account form offers the **pair** as one choice: the option
value is `kind:subtype`, grouped under what each kind means. It used to ask for
the two separately and offer every subtype of every kind in one flat list, so
`budget` + `credit-card` was a click away and produced a 500 with no body, which
reads as a save that hangs. `kindsForSubtype()` is the list, derived from
`ACCOUNT_SUBTYPES` so the two cannot drift.

## Counted, or derived

Most accounts are worth what their transactions add up to. Some are worth a
figure computed elsewhere, and for those a plain transaction is accepted and
then reflected nowhere:

| Subtype | Worth |
|---|---|
| `investment` | the market value of its holdings |
| `loan`, `emi` | its amortisation schedule |
| `family-loan` | the transfers behind it |
| `physical`, `commodity`, `retirement` | its latest dated valuation |

`DERIVED_VALUE_SUBTYPES` is that list. Those accounts are not offered when
adding a transaction, they show their derived figure on the Accounts screen
rather than a misleading ₹0, and `accountDrifts` reports any gap already
recorded. Everything else, including deposits and tracked savings, behaves
normally, because posting to them is how you record what happened.

Fields by subtype:

- `credit-card`, `charge-card`: `credit_limit`, `statement_day`, `due_day`.
- `fixed-deposit`, `recurring-deposit`, `asset`, `liability`: worth the balance
  their register adds up to. **Revalue is not offered on these**, which is why
  they are tracking accounts: interest credited to a deposit is a transaction,
  and the balance moves with it. A stated figure would override the
  balance (B56) and silently stop the interest counting from that moment on.
  The exception is a deposit given its **terms** (principal or instalment, rate,
  compounding, start, maturity): it values itself from them instead of from its
  balance, and then accepts a hand valuation, which takes precedence when dated
  on or after the terms' basis date. See
  [a deposit that values itself](loans-and-assets.md#a-deposit-that-values-itself).
  Hand-valued subtypes (`physical`, `commodity`, `retirement`) are the ones
  with no balance to count, and they are revalued on `/portfolio/valuations` or
  `/portfolio/asset/:id/revalue`.
- `loan`, `emi`, `family-loan`: balances are derived from the companion tables
  and cannot be edited directly. These accounts are created and managed from
  `/loans` and `/family`.

**A plain transfer cannot reach a derived account.** Its value comes from its own
records, so money transferred in would leave the bank and be counted nowhere.
₹5,000 into a demat once made net worth fall by exactly ₹5,000. `createTransfer`
refuses and names the screen that records it properly, and the transfer form
does not offer these accounts. The lending code is the one caller that may,
because a family loan's value is derived *from* its transfers.

An account carries `budget_id` (which budget it belongs to), `holder_member_id`
and `visibility` (`household` or `private`). See [privacy.md](privacy.md).

## Balances

| Balance | Definition |
|---|---|
| **Cleared** | Opening balance plus transactions marked cleared. |
| **Uncleared** | The sum of transactions not marked cleared. |
| **Working** | Cleared plus uncleared. What the engine uses. |

## Transactions

A transaction has an account, a date, a signed amount in paise, an optional
payee, and (for outflows) a category. Negative is money out.

Rules enforced on write:

- An outflow must name an envelope. Money in does not: its job is to arrive in
  Ready to Assign.
- The envelope must be visible to the member writing it.
- A split's parts must sum exactly to the transaction amount.
- One transaction or transfer above ₹100 crore is refused as the slip it
  almost certainly is, on Add, the edit form and Transfer. With
  `FEATURE_MULTI_CURRENCY` on the same ceiling applies to what a transfer or a
  foreign-account entry comes to in the budget's currency, and the refusal
  takes back anything the request had written.
- A transaction on a tracking account must not carry a category; tracking
  accounts are outside the budget.
- Deleting is soft (`deleted_at`). The row remains so the activity log and undo
  can reach it. A deleted transaction can still be viewed, but not changed:
  editing, filing, settling, attaching a receipt to or converting one is refused
  (422) until its delete is undone.
- A transaction that something else is recorded against cannot be deleted,
  nor its creation undone. That includes a loan instalment, a portfolio lot or
  transaction, a reconciliation adjustment, a family-loan write-off, and a card
  charge converted to an EMI plan (the refusal names the plan). Undo or delete
  that first.
- The money a loan instalment, prepayment or settlement moved keeps that
  payment's amount: editing its amount, on either side, is refused. Undo the
  payment in Activity and record it again with the right amount. A ₹20,000
  instalment's bank line edited to ₹2,000 would give the bank ₹18,000 back
  while the loan still read ₹20,000 paid.
- The credit an EMI conversion puts on a card cannot be deleted, changed, or
  undone from Activity on its own; the refusal names the plan. Undo the
  conversion, which takes the plan and the credit back together.

Optional fields: `memo`, `tags`, `owner_member_id` (who spent it),
`reimbursable`, `card_id` (which physical card on a multi-card account),
attachments.

### Raw values

Imported transactions retain `raw_narration`, `raw_payee`, `raw_amount` and
`raw_date` exactly as received. These are shown on the transaction page and are
never overwritten by later edits.

## Transfers

A transfer is two transactions sharing a `transfer_pair_id`, one negative and
one positive, on different accounts. Neither carries a category: money moving
between your own accounts is not spending.

Editing or deleting one leg acts on both. Specifically:

- **Amount and date** belong to the pair. Change either on one leg and the other
  leg takes the same amount, opposite sign, and the same date. An edit that
  changes neither (a memo, a tag) leaves the other leg's date alone, so an
  imported pair whose two statements date it a day apart keeps both dates. A
  reconciled period on *either* account guards the change, each checked
  against that leg's own date.
- **Direction** cannot change from a leg, because which account the money left
  defines the transfer. Delete it and record it the other way.
- **No envelope, ever.** The edit screen offers none for a leg, and the domain
  refuses one. The "money out needs an envelope" rule does not apply: nothing
  was spent.
- **Cleared, memo and tags** stay per leg, because each bank statement clears
  its own side.
- **Delete and its undo** act on both legs. So does undoing an edit, and so
  does undoing the *creation* of either leg: it removes the whole transfer.
  Deleting from either leg asks about a reconciled period on *both* accounts,
  as an edit does.
- **A charge on the transfer** is a third, ordinary transaction filed to an
  envelope, outside the pair. Undoing the transfer from Activity removes it
  with the legs.

**Between a card and a tracking account** (topping up a wallet from the card,
an EMI on a loan tracked outside the budget) the card side is treated exactly
like an unfiled charge (or, in the other direction, an unfiled refund). The tracking
account is outside every budget, so nothing on the budget side meets the money;
the card's debt moves and its payment envelope does not, and the card's funding
warning shows the gap until money is assigned to it. Treating the card leg as a
card *payment*, as it once was, moved the envelope by the full amount with no
category giving it up.

**Paying another budget's card**, from a bank account or from a card of your
own (a balance transfer), buys a claim rather than spending money: the payer is
owed what they paid, and the envelope between the two budgets (see
[budgeting.md](budgeting.md#commitments-between-budgets)) carries it. Recording
the transfer opens that envelope when it does not exist yet. Two budgets can
only owe each other when something links them. The household is shared by
definition; between two personal budgets, the link is an add-on card held by
the other side's member. A transfer between two personal budgets' accounts and
cards with nothing linking them is refused with a sentence. Before this, ₹200 from a
personal bank to the household card left the household ₹200 up and the payer
₹200 down in every month after, and a card-to-card transfer across budgets
broke both by the full amount even with the envelope in place.

Moving an account to another budget re-files its history, so the same rule
applies to what it has already done: a past payment onto a card in what is now
another budget opens that envelope, or the move is refused when nothing links
the two budgets.

This behaviour was documented before the code matched it. Editing one leg of
a ₹1,000 transfer to ₹3,000 used to change that leg alone, and ₹2,000 left one
account and arrived nowhere, so the identity was out by that much in every
month after. Undoing a
transfer's delete brought back one side. `src/domain/transfer-integrity.test.ts`
now holds all of it.

## Undo

An edit's undo puts back the row **and its split lines**, which live in their own
table. An edit event now records both. Events recorded before that change
can't restore lines they never kept; undoing one of those on a transaction that
was split is refused with a sentence rather than half-applied.

Not every event carries a whole row: marking a line cleared while reconciling
records only `cleared`. Undo writes back exactly the columns an event recorded,
and of those, only the ones the edit actually changed. A memo edit's undo puts
back the memo and nothing else: not `deleted_at` (a transfer deleted since stays
deleted, both legs), not the envelope (one merged away since keeps the spend in
the envelope it was merged into). When an edit did move the money out of an
envelope that has since been merged away, deleted or removed, the undo is
refused with a sentence rather than filing the money where no budget counts it;
a payee merged since comes back as the payee it was merged into. Two things
travel as a unit even so: split lines and the amount they add up to come back
together (with the filing they had), whichever of the two the edit changed; and
a transfer leg's partner takes back the same columns as the leg (its date for
a date edit, its amount for an amount edit) and no others.

Any undo that would move money on an account that has been closed since (add,
take back or change the amount of a row on it) is refused, whatever it undoes:
a transaction, a loan payment, a family-arrangement advance, a card EMI
conversion on a card closed since, an import. The account is out of net worth,
so the money would reach no total. Reopen the account, or undo the close, first.
Undoing the close itself reopens the account, so it is not refused.

Undoing an account's **creation** is refused once anything has been recorded
against it (transactions, schedules, holdings, reconciliations, imports), and
says so; close the account instead. The list of what counts is read from the
schema's own foreign keys, so a table added later cannot be forgotten. Undoing an
account **edit** restores every column an edit can change, including holder,
visibility, budget and sort order.

The same rule covers undoing the creation of a **group, an envelope, a loan or a
payee** (`src/domain/dependants.ts` reads the foreign keys for any table). A
group has to be empty (a deleted envelope in it with nothing behind it goes
with it); an envelope must hold no money and have nothing filed to it; a loan's
account, envelope, disbursements and instalments must be untouched; a payee must
be named by nothing. Each used to reach the household as a raw foreign-key 500.
A card's **payment envelope** is refused on its own for as long as the card
exists, because the card needs it: a card left without one moved its debt and
nothing in any budget; undoing the card's creation takes the envelope with it.

Deleting a group takes the tombstones of its deleted envelopes with it, and
writes them down: undoing the group's delete puts them back, and only then can
one of those envelopes' own deletes be undone. Undoing it before that is refused
with a sentence saying so, rather than "Restored" over an envelope that is not
there.

Undoing a **payee merge** moves back the transactions and aliases the merge
moved, provided they still sit with the payee they were merged into (or with
any payee that one has itself been merged into since), and reports the count it
actually moved back. A merge stays listed in Activity, and undoable, after its
winner is merged again. Undoing a payee's creation is refused once it has been
merged into another: its merge is undone first.

The engine also guards against an inconsistent ledger: split lines
count only when the transaction says it is split, and a transfer leg whose
partner has been deleted counts as an ordinary flow into or out of Ready to
Assign rather than as half of a transfer. On a card, a leg whose partner is gone
counts as an unfiled card charge or refund, for the same reason.

## Splits

A split transaction carries `is_split = 1`, no `category_id`, and rows in
`transaction_splits`. Each part has its own category and optional memo. Reports,
envelope activity and the engine all read the parts.

## Payees

A payee is a household-wide name. `payee_aliases` maps raw narration fragments
to it, so an imported row resolves to the same payee as a typed one.

Merging sets `merged_into_id` on the losing payee and repoints its
transactions. A payee that has only ever appeared on accounts a member cannot
see is not offered to that member.

## Tags

Free-form labels on transactions. A tag may carry `budget_amount` with
`starts_on` and `ends_on`, which makes it a spending budget for a project or
trip, reported independently of envelopes.

## Reconciliation

Reconciling an account records a `bank_balance` at an `as_of` date against the
application's computed balance. If they differ, an adjustment transaction can be
created to close the gap. On a budget account it is filed to a Reconciliation
envelope (one per budget, unless another is chosen); on a tracking account it
stays off budget, so bringing a fixed deposit up to the bank's figure does not
move Ready to Assign.

A checkpoint **breaks** when a transaction dated on or before `as_of` is later
added, edited or deleted, after an "Already reconciled" confirmation. A new
entry asks only when it is marked already cleared; an uncleared one is not part of
what the bank asserted. An undo from Activity asks too, when it would move the
cleared balance a checkpoint rests on, on whichever account its handler
writes. The account shows the break and the reason until it is reconciled
again. Imports count: approving an imported row, merging one into an uncleared
transaction, or undoing a whole import asks first, naming the checkpoint, and
breaks it on the yes; auto-approval breaks it without asking.

Undoing the reconciliation from Activity withdraws the checkpoint and its
adjustment. Undoing the **"no longer holds"** entry is different: it marks the
checkpoint intact again, keeping it and its adjustment, and only when the
cleared balance on `as_of` matches the bank's figure again (a memo edit that
broke it, or an amount change undone since). Otherwise it is refused, naming both
figures; the app never re-asserts a balance that does not hold.

## Credit cards

An account of kind `credit` may have several physical `cards` (a primary and
add-ons), each with its own last four digits and optional holder. Imported rows
are attributed to a card by matching the digits in the narration.

Recording a statement (`card_statements`) stores the statement date, due date,
amount and minimum due. Funding advice keys off the statement rather than the
calendar month, because statement cycles do not follow calendar months. The due
date may not fall before the statement date, nor the minimum exceed the balance;
a mistyped statement is undone from Activity.

**Billing cycle.** A card's statement day (`accounts.statement_day`) labels each
charge on the register with the cycle it bills in, and the cashflow projection
pays a scheduled card charge at the due date after the statement that takes it
in. When the bank moves the cycle (RBI's 2025 card Directions, para 29, let a
cardholder ask for this at least once), record it under *Billing cycle* on the
card: the new statement day, optionally a new due day, and the date it applies
from. Each change is a row in `card_cycle_changes` (`effective_from`,
`old_day`, `new_day`); statements dated on or after `effective_from` fall on
the new day, and earlier ones on the old, so the month of the change may hold
one short cycle or one long one, as it does at the bank. Only the latest change
can be undone, and a new one must start after it. Changing the statement day
on the edit form is a correction instead: it re-reads every past cycle.
Recorded statements keep their own dates either way.

**The interest-free period.** RBI's card Directions (para 23(3)) suspend the
interest-free period while any of a previous bill is outstanding. When the last
recorded statement is still not paid in full after its due date (credits to the
card after the statement date are less than it asked; an EMI conversion of a
purchase made after the statement is not one of them, and a credit dated on the
statement date is on that statement already, so it does not pay it again), Cards and the
`card-due` digest say that new purchases may attract interest from the date of
purchase. Before the due date, they say so when the payment envelope holds less
than what is left of the statement. A statement paid in full, on time or late,
says nothing. It is a fact about the card, not advice.

**UPI on a credit line.** A UPI payment funded by a credit line, a RuPay credit
card on UPI or a bank's pre-approved credit line, is recorded on an account of
kind `credit` (subtype `credit-card` serves for both). Import reads a UPI
narration's payee and reference whatever account it is imported into, and the
spend is budgeted like any card spend, with a payment envelope behind it.

**UPI Lite.** Loading UPI Lite moves money from the bank into a small balance
in the UPI app; the bank statement shows only the top-up. An imported row whose
narration says UPI Lite (`UPI LITE`, `UPILITE`, `UPI-LITE`, …) is proposed in
Review as a transfer to the one open `wallet` account whose name or nickname
says Lite. With none (or two), Review says what the row is and suggests adding
one. Spends made from Lite are then recorded on that wallet by hand, if you
want that detail.

## Accounts in another currency

With `FEATURE_MULTI_CURRENCY` on, an account has its own currency, picked when
it is created. It defaults to its budget's. The account's page lets you change
it while the account is empty: no opening balance, and no transactions (deleted
ones included), schedules, statements, reconciliations, valuations or imported
rows. Once anything is in it the currency is fixed, and the page says why. When the two
differ the account is **foreign** to its budget, and three figures travel with
each of its transactions:

| Column | What it holds |
|---|---|
| `native_amount` | The bank's figure, in the account's currency. |
| `fx_rate` | Budget units for one unit of the account's currency, on the transaction's date. |
| `amount` | The budget's figure: the bank's at that rate, rounded half to even once. |

`fx_rate_source` says where the rate came from: `market` (the stored rate for
the day), `manual` (typed) or `implied` (both amounts typed). The opening
balance is kept the same way, in `opening_balance_native` and
`opening_fx_rate`. An account in its budget's own currency leaves all of these
empty, so nothing about it changes.

- **Entering.** Amounts on the Add form are in the account's currency. The
  rate for the date is used unless you type one, or type the budget's figure
  instead. With no rate stored on or before the date, the form asks for one.
- **Splits** are converted line by line and add up to the budget's figure
  exactly; any rounding remainder sits on the largest line.
- **Editing** a foreign transaction's amount converts the new figure at the rate
  already on it. Changing the rate is a separate, deliberate edit.
- **Transfers and card payments** between two currencies take what left and
  what arrived, and record the rate they imply. Their amounts are not edited
  afterwards: delete and record the transfer again. When neither account is in
  the budget's currency (dinars to yen in a rupee budget), the budget's figure
  comes from the stored rate for the date; the transfer form's **Rate** or
  **the budget's figure** field takes one that is typed, and is needed when no
  rate is stored for that date. Typed on a transfer that needs neither, they
  are refused rather than ignored.
- **Register.** The balance is the bank's, with the budget's figure beside it.
  Each row shows its bank figure, and the budget's where it differs.
- **Reconciliation** compares the bank's statement balance in the account's
  currency, so the figures match what the bank prints.
- **Revalue.** The account's page shows what its balance was booked at and what
  it is worth at today's rate. **Revalue** posts the difference to Ready to
  Assign as one dated transaction of zero in the account's currency, so the bank
  balance does not move and the budget catches up.
- **Moving and closing.** An account moves only between budgets in the same
  currency. It closes at nil in both currencies; revalue it first if the bank
  balance is nil but the budget's is not.
- **Imports.** A statement is read in the account's currency (whole yen, three
  places for a dinar), matched against the bank figures already entered, and
  converted once when a row is approved.

## NRE, NRO and FCNR accounts

NRI-1 · A savings, current, fixed-deposit or recurring-deposit account can be
marked NRE, NRO or FCNR under *Held as* on its page (`account_residence_tags`,
migration 0089), with the tax module on. The tag changes nothing in the budget;
the tax estimate reads it (`src/domain/nri-accounts.ts`):

- **NRE** interest is exempt while the member answers on *Days in India* that
  they are a person resident outside India under FEMA (Income-tax Act, 2025,
  Schedule IV, Sl. No. 1; 1961 Act s10(4)(ii)).
- **FCNR** interest is exempt while the year's result is non-resident or not
  ordinarily resident (1961 Act s10(15)(iv)(fa), carried into the 2025 Act by
  Schedule IV, Sl. No. 14).
- **NRO** interest is taxable, and the page notes that the bank deducts tax at
  30% plus surcharge and cess for tax year 2026-27 (s393(2), Table S. No. 17).
  A deposit tagged NRO is projected at that rate, from the first rupee, on the
  tax page's *TDS on deposit interest* card, with no Form 121. A treaty rate is
  not modelled.

A savings or current account's interest is the money in whose memo or payee
says interest; a deposit's is what its terms accrue in the year. The tag
follows the account's privacy: a private account's tag is its holder's alone.
Changing it is an event and undoes from Activity. See
[limitations](limitations.md#tax) for what residence does and does not change.

## Account lifecycle

- **Closing** an account keeps its history and removes it from pickers. Closed
  accounts can be reopened.
- An account whose balance is kept in the ledger (cash, a card, a family loan,
  a plain tracking account) closes only at nil: closing it with money in it, or
  owed on it, would drop that from net worth while the budget kept it.
- **Opening balances** are set at creation with an opening date, and are treated
  as income to Ready to Assign in that month for budget accounts, and as
  starting debt for credit accounts. A transaction dated more than ten years
  before its account's opening date is accepted, and Review lists it under
  **Dates long before the account opened** for thirty days after it was last
  saved, because it is nearly always a mistyped year (1926 for 2026).
