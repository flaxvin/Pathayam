# Engine derivation: the identity the budget must satisfy

**Implementation note, not a design doc.** This records the arithmetic behind
`src/engine/`, so the rules in `02` §4 can be checked against something
provable rather than against the code.

---

## 1. The identity

Everything in the engine exists to keep one equation true at the end of every
month `M`:

```
Σ budget-account balances
  = Σ category balances
  + Ready to Assign
  + held for next month
  + Σ assignments made into months after M
  − credit overspend absorbed on cards outside this budget
```

The last term is zero whenever the card's payment envelope is in the budget
being computed: that envelope gives an absorbed credit overspend back at the
rollover (§5.1).

Each term is defined below. If a change to the engine breaks this equation, the
change is wrong. `src/engine/engine.test.ts` asserts it after every scenario,
which is the cheapest possible guard against the `05` §7 risk of "engine
semantics get subtly wrong and are discovered in month four".

---

## 2. Sign convention

A transaction amount is **signed paise relative to its own account**. Negative
means money left that account.

| Event | Account | Amount |
|---|---|---|
| Spend ₹1,800 from savings | savings | −1,80,000 p |
| Salary ₹80,000 into savings | savings | +80,00,000 p |
| Spend ₹1,800 on a credit card | the card | −1,80,000 p |
| Pay the card ₹18,400 from savings | savings | −18,40,000 p |
| …the other leg of that payment | the card | +18,40,000 p |

A credit account's balance is therefore negative while money is owed, which is
what `02` R6 describes ("the card account balance becomes more negative").

Account balance = opening balance + Σ of its transaction amounts.

---

## 3. `to_budget`: what actually reaches Ready to Assign

For each month `m`:

```
to_budget(m) = Σ over budget accounts of
                 opening balances dated in m
               + Σ non-transfer transaction amounts in m
               − Σ amounts of those transactions that carry a category
```

Three consequences, all of them intended:

- A **salary** lands uncategorised, so `amount − 0 = amount` reaches RTA (F2.5:
  an opening balance "MUST arrive in RTA as income").
- A **categorised spend** contributes `amount − amount = 0`. It reduces the
  account balance and the category balance equally, and never touches RTA.
- An **uncategorised spend** reduces RTA directly. This is accurate (the money
  is gone and no envelope recorded it), and it is why F4.1 flags an
  uncategorised transaction as needing attention.

**Transfers are excluded entirely.** Between two budget accounts they would net
to zero anyway; to a credit account the budget-side leg must reduce the card's
payment category rather than RTA (R6), which §5 handles.

---

## 4. Ready to Assign

```
RTA(M) = Σ to_budget(m) for m ≤ M
       − Σ assignments in every month, past, present and future
       − held for next month, set in M
       − Σ cash overspend carried into any month ≤ M
```

Subtracting assignments from *every* month, including future ones, is `02` R2
as written: all months draw on one pool of cash held today (R1, R7).

**Why past assignments are subtracted but past income is not "given back".**
`to_budget` counts only uncategorised flows, so money that was assigned and
then spent never re-enters the sum. Assign ₹1,00,000 in January and spend
nothing: February's RTA is `1,00,000 − 1,00,000 = 0`, and the money is visible
in the category where it actually sits.

**A known limitation.** Viewing a *past* month subtracts assignments made in months
since, so a July view in December can read lower than July ever did. This
follows R2 literally. It is contained by itemising the breakdown (the RTA
popover shows "assigned in future months" as its own line), and the historical
answer proper comes from the as-of-date view (`08` F25.11).

### R2's worked example, and the state it leaves implicit

> Budget accounts hold ₹1,20,000. ₹10,000 held for next month. Last month
> over-spent cash by ₹2,500. Assigned this month ₹85,000, assigned to next
> month ₹5,000. RTA = ₹17,500.

The example states its outputs but not the July that produced them, and **not
every July reaching those inputs gives ₹17,500**. If July ends with every
category at zero, the answer is ₹20,000, not ₹17,500, because a cash
overspend has already left the bank, so it is inside the ₹1,20,000 balance
*and* subtracted again as the carry.

The reading that is self-consistent is that July also left a positive balance
carrying forward. Reconstructed:

| July | |
|---|---|
| Income | ₹1,42,500 |
| Assigned to Groceries | ₹20,000 |
| Assigned to Travel | ₹2,500 |
| Spent from Groceries | ₹22,500 → overspent ₹2,500 |

Then August opens with Travel holding ₹2,500, bank balance
`1,42,500 − 22,500 = ₹1,20,000` ✓, and:

```
RTA = 1,42,500 − (20,000 + 2,500 + 85,000 + 5,000) − 10,000 − 2,500 = ₹17,500 ✓
```

The identity confirms it: `1,20,000 = 87,500 (categories) + 17,500 (RTA)
+ 10,000 (held) + 5,000 (September)`.

Reproduced as a test in `engine.test.ts`, with the reconstruction spelled out
so the assumption is visible rather than buried.

---

## 5. Credit cards: R6 without synthetic transactions

The payment category's **activity is derived, never stored**:

```
payment category activity(M) = − Σ (all transactions on that credit account in M)
```

One rule covers every case in R6, because the payment envelope is tracking the
change in the debt:

| Event on the card | Amount | Contribution | Correct? |
|---|---|---|---|
| ₹1,800 purchase charged to Groceries | −1,800 | +1,800 | Reserves the cash to clear it |
| ₹18,400 payment from savings | +18,400 | −18,400 | Spends the reserve, touches no spending category |
| ₹500 annual fee, categorised to Fees | −500 | +500 | The fee needs funding too |
| ₹900 refund, categorised | +900 | −900 | Releases money that is no longer owed |

**Unfiled card flow is excluded too** (B97): a charge nobody has filed gave
nothing up, so it must not raise the envelope. A blank (no-envelope) line of a
split card charge or refund is unfiled in exactly this sense: only the split's
filed lines move the envelope. A card's transfer leg counts as
filed (it is a card *payment*) only while its partner is live and on a budget
account or another card. When the partner is on a **tracking** account (a
wallet top-up, an EMI on a loan tracked off-budget) or is gone, the leg is an
unfiled card movement: the debt moves, the envelope does not. Counting it as a
payment moved the envelope with nothing on the budget side to meet it, and the
identity failed by the full amount.

**Across budgets** the payment is met by the claim between the two budgets
(`crossCardPaymentSql`), not by the payer's Ready to Assign. The payer leg can be
a budget account *or another card*: a balance transfer from one budget's card
to another's moves both payment envelopes, each by the other budget's debt, and
only the claim squares them. Card to card both legs are on cards, so only the
outgoing leg (amount < 0) is read as the payer; reading both would raise the
claim twice. `createTransfer` opens the envelope that carries the claim first
(`prepareTransferClaim`), and refuses when nothing links the two budgets.

The **opening balance is excluded** from the sum, so starting debt does not
fund itself: R6 says the payment category "starts at ₹0" and the gap is shown
as a debt figure, not a budgeting error.

Nothing synthetic is written to the ledger, so there is no second record to
drift, and "explain this number" on a payment-category balance can name the
actual card transactions behind it.

**Add-on cards** (`09` §4) need nothing here: an add-on is a card *on* the
account, so its spending is already inside the same sum, settled by the same
payment category. The `card_id` column is what makes R6.c/R6.d (which card,
which member) answerable.

### 5.1 The unfunded figure cannot be derived by subtraction

R6 describes the warning as "the payment category holds less than the card
balance". Implemented literally that never fires. The reason is recorded here
because it is not obvious:

```
payment envelope balance = assigned + (− card flow)
card debt                = − card flow
```

The two move together by construction. Subtracting one from the other gives
`assigned`, never a shortfall.

What actually goes missing is upstream. A ₹4,200 card purchase from a category
holding ₹1,000 still moves ₹4,200 into the payment envelope, but ₹3,200 of it
came from an envelope that had nothing to give. The envelope *looks* funded;
₹3,200 of it is not real money.

So the figure is the **credit overspend itself**, carried per card:

```
unfunded(card) = max(0, debt − (payment envelope − credit overspend on that card))
```

Where a category was charged to several cards, the overspend is split between
them in proportion to what each was charged, so S2b can name a card rather than
report a household-level total.

That holds while the month is open. **At the rollover the payment envelope gives
the credit overspend back** (BUDGET-18): the category reopens at zero and the
envelope opens next month holding only what categories gave, so from then on
`debt − payment envelope` *is* the shortfall. It used to keep the inflated
balance, with the gap parked in a running `unfundedCreditAbsorbed` term that
nothing discharged: pay the card from the bank and the envelope spent money
that never existed, while Ready to Assign went on offering the charge. Now
paying beyond what the envelope holds overspends it in cash, and R4 takes it
from Ready to Assign. `unfundedCreditAbsorbed` remains only for a card whose
payment envelope is outside the budget being computed.

This only became visible by running the app against seeded data: every
engine test passed while the warning could never fire. It is covered now by
`engine.test.ts` under "a credit overspend leaves the card's balance partly
unfunded".

---

## 6. Overspending, and telling the two kinds apart

A category ending the month negative is split by cause, because R4 and R6
handle them differently and only one of them destroys cash:

```
credit overspend = min(|negative balance|, this month's shortfall, outflow charged to cards in that category this month)
this month's shortfall = max(0, −(balance − min(0, opening)))
cash overspend   = |negative balance| − credit overspend
```

The middle term matters only under carry-negative, where an envelope can open
negative: that carried amount was cash last month and stays cash (BUDGET-24).
Without it the next card charge relabelled it credit and the rollover absorbed
it, so a cash overspend vanished from the envelope without reaching anything.

**Cash overspend**, default model (Actual's): the category reopens at zero and
the amount is subtracted from the next month's RTA. The money genuinely left a
budget account, so RTA is where the loss belongs.

**Cash overspend**, alternative model (YNAB-style, a household setting per Q1):
the negative rides on the category into the next month and RTA is untouched.

Both preserve the identity in §1, which is what makes shipping both cheap
rather than a rewrite. The difference is only *which* term absorbs the
negative. Both are implemented and tested; neither is a stub.

**Credit overspend** never reduces RTA, because no cash was created (R6). The category
reopens at zero, the card's payment envelope drops by the same amount (so the
identity needs no extra term), and the shortfall is the debt the envelope no
longer covers: the figure S2b states in words: *"₹3,200 of this balance isn't
funded yet"*. Only when the card is paid with money nobody assigned does cash
leave, and that is a cash overspend of the payment envelope.

---

## 7. Moving money (R5)

A move is two assignment deltas in the same month: `−X` from the source, `+X`
to the destination. `Σ assignments` is unchanged, so **RTA does not move**,
which is what J4 requires.

The table stores the net assigned figure per (month, category); the *event log*
records that the change was a move and where it went. That is what lets J22
answer with "₹1,850 moved out to Eating Out on 14-08 by Priya" rather than
"assigned changed from 12,000 to 10,150".

---

## 8. The rollup, and why it cannot change any of the above

*Added 11-09-2026 · B73–B75, B89–B90.*

Everything above is derived from the ledger on every request. That is what makes
R7.g possible (edit any month and every figure since re-derives, with no stored
total to go stale), and it cost 580ms at twenty years of history.

Months older than six are now summarised into `month_rollups` and read back
instead of rescanned. This does not change the arithmetic. What it changes is
where the numbers that go *into* §1 come from. That distinction needs care,
because a summary that drifts from the ledger breaks the
identity without any of the rules above being wrong.

Three things keep it accurate:

1. **Invalidation is a database trigger, not a call.** Any insert, update or
   delete on `transactions` or `transaction_splits` drops the rollup for the
   affected month (both months, when a transaction moves between them) in the
   same statement. There is no code path, present or future, that can change a
   transaction and forget.

   An account's **budget** is the exception the triggers do not see (they watch
   `kind` and the opening balance). A sealed month has already decided which
   transfers were internal to one budget, so moving an account between budgets
   changes history without touching a transaction: ₹400 moved Bank → Bank2 and
   sealed, then Bank2 moved into a personal budget, read ₹400 short through the
   rollup in every month after. `updateAccount` (and undoing a move) drops
   every month the account has a transaction in (both legs of a transfer share
   a date, so that covers the partner too). The trigger should watch
   `budget_id` as well; until a migration adds that, the code does not rely on it.

2. **The rollup can be bypassed.** `loadEngineInput(db, { useRollup: false })`
   derives every month from the ledger. This exists so the summary can be
   checked against the thing it summarises from outside, which is the only
   position from which that question can be answered.

3. **The identity is asserted from a real database.** `engine/identity.test.ts`
   builds a household through the domain API and checks §1 over four months and
   over thirty: once through the rollup, once bypassing it, and again for a
   month eighteen months back.

The third point matters most. §1 was asserted after every scenario in
`engine.test.ts`, but those scenarios are built by `Scenario` and handed to the
engine directly, so **no test asserted the identity against input assembled from
rows**. When the sealed-row dispatch absorbed a fourth fact into the wrong term,
every engine test stayed green: the engine was computing correctly from wrong
numbers. The first suite to notice was one that started from the database.

A test written to catch exactly this had also been passing, because it emptied
the rollup and recomputed, and the next read rebuilt it on the way in, so both
sides of the comparison went through the rollup. If you add a cache here, the
check that it agrees with the ledger has to be able to *not use the cache*.

---

## 9. Accounts in another currency

*Added 02-12-2026 · FX-1 to FX-8, behind `FEATURE_MULTI_CURRENCY`.*

§7b of `02-proposed-features.md` named the danger: convert foreign balances at
a moving rate and the identity breaks every time the rate moves, unless a new
term is added and justified. The build avoids the new term instead.

**Every term in §1 is in the budget's currency.** A budget has one currency
(`budgets.currency`). `transactions.amount` and `accounts.opening_balance` are
always in it, whatever the account's own currency is. The engine, the rollup
and every rule above read only those two columns, so nothing in §1 to §8
changed.

**A foreign transaction is converted once, at entry.** When an account's
currency differs from its budget's, the bank's figure goes in `native_amount`,
the rate for the date in `fx_rate`, and `amount` is

```
amount = round_half_even(native_amount × fx_rate, to the budget's minor units)
```

computed exactly (integers and the rate's shortest decimal form, not a float
product). After that, `amount` is an ordinary ledger figure. A later rate does
not touch it, so a sealed month stays sealed and §8's rollup needs no new
invalidation. A split converts each line the same way and puts the rounding
remainder on the largest line, so the lines still sum to `amount` exactly.

**Why there is no unrealised-FX term.** The left side of §1 is
`Σ budget-account balances`, and a foreign account's balance there is its book
value: Σ of its frozen `amount`s. That is not what the bank's balance is worth
today, and the identity does not claim it is. The gap is

```
difference = native balance × today's rate − book value
```

It lives outside the budget until the household chooses **Revalue**, which posts
one transaction on the account with `native_amount = 0` and
`amount = difference`. Its bank balance does not move; its book value moves by
`difference`; it has no envelope, so it reaches Ready to Assign through §3 like
any income (or leaves it, when negative). Both sides of §1 move by the same
amount. The same transaction is what makes a foreign account closable: it must
be nil in both currencies.

Net worth is the one place the gap is shown before it is settled: foreign
balances at book value, plus one line, *Exchange-rate difference on foreign
balances (not yet realised)*, so the total is today's value and the gap is never
folded into something else.

**Transfers between currencies.** The two legs carry their own native figures
and the rate they imply. Where both accounts are in the same budget, both legs
share one `amount` (the budget's figure, from the outgoing side), so the
transfer is internal and §3 sees nothing. Between budgets the legs are each in
their own budget's currency and each budget sees its own side.

**What is refused, and why.** A commitment envelope, a filing into another
budget's envelope and a payment of another budget's card all create a claim
counted on both sides as `due from other budgets`. Between budgets in two
currencies that claim has no single figure, so these are refused
(`refuseCrossCurrencyClaim`). A budget's currency changes only while it has no
transactions, opening balances or assignments, so no figure of money is ever
reinterpreted. What was typed before any money (targets, goals, schedules, held
money, a card's limit) is rescaled between the two currencies' minor units, so
the typed figure stays the same, and the budget's empty accounts follow it
(`setBudgetCurrency`). An account moves only between budgets in the same currency, for
the same reason.

`domain/foreign-account.test.ts` asserts §1 with foreign accounts in the
budget through spends, splits, edits, undo, transfers and a revaluation.

