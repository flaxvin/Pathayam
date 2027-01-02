# Changelog

Versions follow [Semantic Versioning](https://semver.org/). From 1.0.0 on, the
HTTP API in [docs/API.md](docs/API.md), the configuration in
[docs/operations.md](docs/operations.md) and the database migrations are the
public surface: a change that breaks one of them is a major version.

Only changes to the app get a version. Pull requests merge into `dev` and add
their lines under **Unreleased**; a release to `main` moves those lines into a
new version's section. Changes to the docs, README, website, workflows, tooling
or tests are not listed here and never change the version. See
[docs/versions.md](docs/versions.md).

## Unreleased

<!-- One line per app change merged into dev, in the style of the sections below. -->

## 8.0.0 · 02-01-2027

[#87](https://github.com/flaxvin/Pathayam/pull/87), [#88](https://github.com/flaxvin/Pathayam/pull/88)

**Breaking.** `/export.csv` now writes amounts in rupees with two decimals (they were whole paise), one row for each line of a split, and each account's opening balance as a row. Some requests accepted before are now refused: a chit's prize, a portfolio purchase, sale or dividend, a hand-valued asset's payment, and family lending or repayment through an account kept in another currency; deleting a vest that a later bonus issue was sized from; a merger at a ratio other than 1 dated behind a sale or bonus already recorded; a tax form for a tax year outside 2000 to 9998; an undo that would discard a later change private to another member; a trade dated before a sale already recorded on the same holding, until confirmed; a share, ETF unit or REIT or InvIT unit added with an amount and no units; converting a reconciliation adjustment to a card EMI; and changing, deleting or undoing on its own the bank leg of a loan draw. Migration 0098 is added.

- Chit funds: clearing a chit's win after its prize was recorded in the bank says the bank row stays ("The prize recorded in Joint Bank on 06-07-2026 stays in that account"), and the chit's page shows it with a link to that row until it is deleted or the win is saved again. It answered "Cleared." and the ₹3,98,500 stayed in the account with nothing on the chit pointing at it.
- Chit funds: whether a chit's prize is recorded is told by a short reference to the chit in the bank row's memo ("Chit prize, month 2 (ref 3f9a1c)", which names nothing), not by the memo's words. Every private chit's memo was "Chit prize, month N", so one member's recorded prize made another member's private chit won in the same month number read as recorded, with no form to record its own. Rows recorded before this are still read: a private chit's only when its own holder recorded it.
- Budget: a loan prepayment paid from what the loan's own envelope had saved in earlier months no longer makes this month's instalment read unfunded; only what was assigned or moved in this month for the prepayment is left out of the target. With the instalment assigned and ₹1,00,000 saved last month, prepaying ₹1,00,000 from that envelope showed the instalment as not funded while the envelope still held it.
- Credit cards: settling an EMI plan early, the form says which figure carries GST: the fee box reads "Foreclosure fee, including GST" and is posted as typed, and the settlement box says anything above the outstanding is recorded as interest with 18% GST added as its own line (₹500 over adds a ₹90 line). Neither box said so, and the two behave differently. Nothing posted changes.
- Credit cards: a conversion to EMI can be undone after the envelope move it made was undone on its own; only what the plan's envelope still holds is moved back. It was refused as "This loan already has money assigned to its envelope" with nothing assigned, and could not be undone until the ₹60,000 was moved to the plan again by hand.
- Loans: deleting, undoing or changing the amount of the loan account's side of a draw on its own is now refused, pointing at the loan; undo the draw itself (or the conversion, for a card EMI plan) and both sides go. Done alone, the loan's account read nil, or any figure typed, against the full ₹2,00,000 still owed. The bank side can still be deleted. **Breaking, small:** a delete or edit that was accepted is now refused.
- Credit cards: an EMI plan's envelope target follows the next instalment after each one is recorded. The GST on the interest falls every month and the target stayed at the first month's figure: ₹5,550.50 asked when ₹5,540.00 was due next (₹60,000 over 12 months at 15%), about ₹134 a month too much by the end.
- Month close: a loan prepayment has its own "Paid down debt" line and is left out of "Went out" and "Where it went"; the line explaining why money saved differs names it. A ₹50,000 prepayment read as ₹50,000 more spending under the loan's envelope: "ended ₹32,749.50 ahead, 27%" for a month that spent ₹17,250.50 of ₹1,00,000. A closed month keeps its stored figures until it is closed again.
- Loans: the prepayment preview on a loan's page is worked out at the date the prepayment is recorded on (today, before the next instalment) and says so. It was worked out after instalment 1: ₹1,00,000 showed ₹17,150.07 of interest saved, and the prepayment it then recorded saved ₹17,644.47. The what-if calculator still asks at which instalment.
- Credit cards: converting a reconciliation adjustment on a card to an EMI plan is now refused ("not a purchase"); record the purchase itself and convert that. Converted, undoing the reconciliation removed the charge from under the plan: the card was left ₹60,000 in credit while the plan still owed ₹60,000. **Breaking, small:** a conversion that was accepted is now refused.
- Accounts: Reconcile and Add for an account kept in another currency than the figures around it (a savings account abroad kept as a tracking account) use that currency, as its register does. Reconcile read "The app currently shows ₹42,017.04 cleared" for SGD 42,017.04 and asked "What does the bank say?" with no currency, and its difference and result pages were in rupees; Add had a bare "Amount". What was typed was already read in the account's currency.
- Overview: "Due soon" lists an unpaid card statement past its due date first, with since when and a link to Cards, and the cash projection marks it overdue where it pays it today. With a ₹18,000 statement five days overdue it read "Nothing due in the next two weeks" while Cards and the budget both warned.
- Schedules and forecast: a card-EMI plan's instalments are in "Will you make it?" and the forecast, each with the GST on its interest, charged to the card a month apart from the plan's date and leaving the bank on the payment date of the card's bill that carries them. Converting a ₹60,000 charge to 12 instalments at 15% took the ₹60,000 card due out of the projection and put nothing back: ₹65,883.44 of instalments and GST were missing.
- Schedules: a schedule on an account kept in another currency keeps that account's own figure throughout. A suggestion spotted from five $15.99 charges on a dollar account was offered as 1,359.15 (the rupee figure) and, confirmed and marked paid, posted $1,359.15 (₹1,15,527.75 in the budget at 85); it is now offered as $15.99. Schedules prints such a schedule in its currency where a $1,000 bill read ₹1,000, and "Will you make it?" and the subscriptions total convert it at the latest stored rate, where each occurrence was ₹84,000 too little.
- Loans: the loan's page can remove one recorded payment (an instalment, a prepayment, a settlement payment) however old it is, with the money it moved and any GST line recorded with it; the refusals on editing or deleting that payment's bank line now point there with a link. Both said "undo it in Activity", which stops offering an undo after 30 days, so a ₹20,000 instalment typed wrong and noticed two months later could be neither edited, deleted nor undone.
- CAS import: a folio line with labels after the number ("Folio No: 1111/22   KYC : OK  PAN : OK", or KFintech's "FOLIO : 9999888877   CAN :") is read, cutting the folio at the next label. The scheme was shown with no folio, or with the folio of the scheme before it. Display only: the folio is not part of how a row is matched.
- CAS import: a demat "HOLDING STATEMENT AS ON" table that prints no "Portfolio Value" line ends at the next holding heading or folio (and, while it has no row yet, at the next demat account or transaction statement), and what it said is listed under the lines that did not parse. It ran to the end of the statement: an account with no holdings, printed as the heading and "No holdings in this account", swallowed every folio after it, so the statement showed 0 schemes, nothing unparsed, and its mutual-fund purchases were gone without a word.
- CAS import, NPS: a scheme row with two figures under column headings that name a value and no NAV ("Units / Value") is listed under "not read" with the reason. It was read as units and NAV whatever the headings said: 100.0000 units beside a value of 2,000.00 was offered as ₹2,00,000 (the review's total check left the section unticked, so it was not imported unseen). Two figures under "Units / NAV", or with no headings, read as before.
- Health: a new line, "Amounts written to an account in another currency", lists the rows that loan money, a chit prize, a portfolio purchase, sale or dividend, a hand-valued asset's payment or family lending wrote onto an account kept in another currency before those screens refused it: date, account, amount and what wrote it, such as a ₹1,00,000 loan draw standing as $1,00,000 (₹85,00,000 in the budget at 85). It reads only and changes no figure; a row edited since is taken as corrected and only counted. With any listed, Health reads "Needs attention". Nothing showed these rows before.
- Net worth: the note under the figure ("Some inputs haven't been updated recently — the oldest is from …") names the older of a holding's price date and the date of the exchange rate it was converted at, and a foreign asset's line is as of that date. With a price of 03-06-2024 and a rate last stored on 01-01-2024 it said 03-06-2024, the input that was not the old one.
- Portfolio: a sale of a share priced in another currency, left with no rate typed, is converted at SBI's TT buying rate for the last day of the month before the sale when one is entered under SBI rates, the rate the Income-tax Rules convert a capital gain at; otherwise at the reference rate for the sale date as before. The sale form and the saved message say which rate was used. A vest's cost was already at SBI's rate while its sale used the reference rate of the day: 4 shares sold at $150 on 15-09-2025 read ₹51,600 at the day's 86 where SBI's 85 for 31-08-2025 gives ₹51,000. A typed rate still wins, and the rupees credited to the bank are the same figure.
- Portfolio: the exchange rate typed on a foreign purchase or sale is kept as that day's rate when none is stored within five days of it, so the holding is valued at it. It was kept on the lot only: 10 shares at $100 bought at a typed ₹83 cost ₹83,000 and, with no dollar rate stored yet, read ₹1,000 in Portfolio and net worth ("counted 1:1") until the next rate fetch. A stored rate is never replaced, and a typed rate more than 50% from the nearest stored one is not kept.
- Portfolio and Tax: Add a holding asks a mutual fund's or ETF's type (equity, debt, hybrid, gold) and classes it from the answer, so a gold ETF is gold and not equity by its kind. Tax's "could not be placed" line links to Allocation, which now also lists an unclassified fund that has been sold out. A mutual fund typed by hand was never asked: its first sale's whole gain (₹200 on 100 units bought at ₹10 and sold at ₹12, say) was left out of the tax figures with a hint pointing at the portfolio page, which has no control for it, and a fund sold in full could not be classified anywhere.
- Portfolio: Add a holding asks for the units bought, and a share, an ETF unit or a REIT or InvIT unit entered with an amount and no units is now refused ("Say how many units of … were bought"). The form asked only for an amount and worked the units out from the price as for a fund: ₹50 of a ₹1,500 share was recorded as 0.033 units. A mutual fund is still added by amount, or by units. **Breaking, small:** a POST to `/portfolio/add` for those three kinds needs `units`; `amount` alone was accepted.
- Portfolio: a purchase dated on or before a sale already recorded on the same holding, and a sale dated before one, is now refused until confirmed: the form answers with a page naming the recorded sale and saying the new trade will not change which units that sale took, and "Record it anyway" saves it. Trades typed out of date order are matched in the order typed: 10 units bought on 10-03-2025 and sold on 01-10-2025, then a forgotten purchase of 10 dated 10-05-2020, left the sale a short-term gain of ₹1,000 where selling the oldest units by date gives a long-term ₹3,000, and nothing said so. **Breaking, small:** such a POST to `/portfolio/add` or `/portfolio/:id/sell` without `confirm_trade_order=1` is no longer saved (a 422 for a JSON caller). CAS and gold statement imports are unchanged.
- Portfolio: a bonus issue can be undone from Activity while its units are whole and unsold (no sale, split, merger, return of capital or later bonus on any holding of the instrument since). Its nil-cost units go from every holding of the instrument and the prices before its date are put back. It answered "A split or bonus issue cannot be undone from here", and undoing a purchase or deleting a vest the bonus was sized from was refused too, so a bonus typed at the wrong ratio (200 bonus units where 100 were allotted) could only be corrected by restoring a backup. A split is still not undone.
- Portfolio: a purchase entered after a split or bonus issue was recorded, but dated before it, is held in today's units: its units are multiplied and its price divided by the split (cost and date unchanged), and a bonus adds that lot's bonus units at no cost, dated the bonus. The message and the Activity entry say so ("10 units bought before the 2-for-1 split of 01-06-2025 are held as 20"). It was stored as typed: 10 bought at ₹1,000, a 2-for-1 split recorded, then a forgotten 10 dated before the split read 30 units where 40 are held, ₹15,000 in net worth at ₹500 where ₹20,000 is held; with a 1:1 bonus, 30 where 40 are held. Undoing such a purchase removes its bonus units with it, and is no longer refused as one "the bonus was sized from".
- Independence and the buffer: a transaction dated before its own account's opening date no longer counts as history, and Add a holding asks "Already in the opening balance?" before recording a payment from an account for a purchase dated before that account opened, with "Don't record a payment" first. A share bought on 10-11-2024 and recorded as paid from a bank account opened this month made a month-old household read "2 years 1 month of history" with one month's ₹39,135.50 taken as a year's spending (a target of ₹11,18,157.14, about a twelfth of the right one), and took ₹75,020 off a balance whose opening figure already reflected it (₹2,28,555 where the bank said ₹3,03,575).
- Export: the transactions CSV (`/export.csv`) gives amounts in rupees with two decimals, one row per line of a split with that line's envelope, and each account's opening balance as a row at the top, so the amounts of an account add up to its balance; Settings has an Export card linking to it. A ₹1,20,000 salary was written as 12000000 under "amount", a ₹3,000 split between Groceries and Household had no category, and with no opening balances the file did not reconcile. **Breaking:** `amount` (and `account_amount`) in `/export.csv` are decimals, not integer paise, and the file has more rows; `/export.json` is unchanged.
- Review: a transaction dated more than ten years before its account's opening date is listed under "Dates long before the account opened" for thirty days after it was saved, with a link to correct it; nothing is refused. A year typed as 1926 for 2026 was accepted without a word and sat in none of the budget's months.
- Connect an AI: "Undo this AI's changes today" stays for a connection disconnected today, under Disconnected today, until its changes are undone or the day ends. Disconnecting an app took the button with it and the undo answered "That connection does not exist", leaving Activity's one-by-one undo just when an AI had been cut off for what it changed.
- Activity: undoing a change is now refused when a later change to the same record is private to another member ("Ask them to undo theirs first"), with Undo anyway or without, and Activity shows that in place of the button; "Undo this AI's changes today" is refused the same way and points to Activity. A member could force the undo of "Added Asha to domestic help" over another member's pay record brought in from a private account, which removed the helper and took that record off its owner's screens.
- AI connections: an app that renews its access and did not receive the answer can ask again with the same refresh token for 30 seconds, as long as nothing was done with the new pair; it gets a fresh pair and the unheard one stops working. Two renewals of one token in flight answered 200 and 400, then the winner's access token went 401 and the member had to connect the app again. After 30 seconds, or once the new pair was used, an old refresh token still ends the connection.
- AI connections: an authorization code that was already used, offered again without the right PKCE verifier, is answered invalid_grant and the connection stays. Anybody who had seen the code in the redirect URL could send it again with any verifier: the app's access token went 401 and Activity said "Disconnected … because its authorization code was used twice", for the day a used code is remembered. A second use that does carry the verifier still ends the connection.
- Tax: the TDS box has a tick, "This figure is salary TDS only", that saves the figure with the TDS projected on your deposits added on top; with ₹50,000 of salary TDS saved and ₹7,000 projected at the bank, nothing offered the ₹7,000 and the balance due was ₹7,000 too high.
- Tax: "Tax-free long-term gains left" counts REIT and InvIT units listed in India, whatever their asset class, as their sales already use the same ₹1,25,000. A REIT with no class was "Left out: no asset class is set", and once classed Real estate it vanished from the table and from "Left out" both: 1,000 units with ₹2,00,000 of long-term gain were never suggested, where 625 units realise ₹1,25,000 tax-free.
- Tax: the 80D "one of them is a senior citizen" box is filled from the member's date of birth in Settings when it makes them 60 or over in the year, and the form says so. Left unticked, a 66-year-old's ₹40,000 premium was cut to ₹25,000: ₹1,53,400 on ₹12,00,000 under the old regime where ₹1,48,720 is due.
- Deposits and tax: a fixed or recurring deposit's terms say who it is with, a bank, co-operative bank or post office, or a company (an NBFC); migration 0098 adds the column and takes every existing deposit to be with a bank. A company's interest takes no 80TTB and it deducts tax over ₹10,000 a year; in an AIS, a payer with only TDS-194A lines, no interest statement and no "bank" or "post" in its name, or one marked as a company on a deposit, is counted as other interest. A senior with ₹7,50,000 of pension and ₹50,000 of NBFC deposit interest was shown ₹52,000 under the old regime where ₹62,400 is due, and ₹40,000 of company interest was projected to bear no TDS where ₹4,000 is deducted.
- Tax: a short-term capital loss is also tried split between gains taxed at slab rates and the other gains, stopping at each slab boundary, and the working names the split. Whole orders only were tried: a ₹20,00,000 slab-rated gain, a ₹20,00,000 long-term gain on gold and a ₹15,00,000 short-term loss showed ₹2,65,200 under the new regime, where ₹8,00,000 against the first and ₹7,00,000 against the second comes to ₹2,31,400.
- Tax: marginal relief on the surcharge is worked out where capital gains take income over ₹50 lakh or ₹1 crore, the income above the line coming off the lowest-taxed gain; the page and the in-app terms no longer list it as left out. None was given: a short-term share gain of ₹50,01,000 and nothing else showed ₹10,52,710 under the new regime, ₹95,910 more than at ₹50,00,000, where ₹9,57,840 is due.
- Tax: home loan interest under 24(b) that the other income cannot absorb is set against capital gains (111A, then 112, then 112A), up to the ₹2,00,000 cap, and the old-regime card says how much; the AI tax estimate carries it as `home_loan_interest_set_against_gains`. It was lost: with no other income, ₹1,50,000 of interest and a ₹10,00,000 short-term share gain showed ₹1,56,000, the figure with no home loan, where ₹1,24,800 is due.
- Tax: a deposit's interest for a tax year is measured from 1 April to the next 1 April, as a bank's interest certificate has it. A deposit opened on 1 April was a day short in its first year, the day going to its last: ₹10,00,000 at 7% read ₹69,808.22 paid out (₹71,404.47 cumulative) where the year's interest is ₹70,000 (₹71,859.03).
- Statement PDFs: a file that stops early (an interrupted download, a clipped attachment: no end marker, a page's content missing, or a stream that never closes) is still read as far as it goes, and now says "This file looks cut short, so rows may be missing: download the statement again and import that." on Check before importing, in the notice once imported and in a Gmail fetch's notes. A two-page statement cut before its second page imported 2 of its 4 rows with no row errors and no word that anything was missing.
- Statement PDFs: a statement printed newest-first is read from its last row up, so each row gets its own amount. Read top to bottom, each row took its neighbour's amount with the sign reversed, every one flagged "check it": a ₹10,000.00 withdrawal imported as ₹1,234.50 in, an ₹85,000.00 salary as ₹10,000.00 in and a ₹450.00 spend as ₹85,000.00 out. A statement printed oldest-first reads as before.
- Statement PDFs: a table headed by a date, a description, one "Amount" column and a "Balance" column is read as amount then balance, the sign taken from how the balance moved. The balance was taken for the amount and every row called a payment out, with no row error: "28/12/26 UPI/SWIGGY 450.00 Dr 9,550.00" imported as ₹9,550.00 out and an ₹85,000.00 salary as ₹94,550.00 out. The earliest row, when the statement prints no opening balance and the amount has no Cr or Dr, is listed among the rows that could not be read, to add by hand, and is not imported.
- Import: a bank alert that one statement line has already been joined to is no longer joined to a second line dated another day; the second waits in Review marked a possible duplicate, with "keep both" suggested. An alert of 26-12, its statement line imported, then a ₹500 line of 29-12 sharing its number (a FASTag or phone number) from the next statement: nothing staged, one ₹500 in the ledger for two at the bank. An alert and the first statement line to reach it still join without a question, and a statement imported again as a CSV and then a PDF joins each line to the row of its own day.
- Bank alerts: an alert whose amount is written with spaces between its digit groups ("INR 1 00 000") is left unread and counted among the alerts that could not be read, as "Rs. 1.5 lakh" already is. It was staged at the first group: ₹1 for a ₹1,00,000 debit.
- Import: a statement PDF sent with a password that does not open it now answers "That password did not open the statement." It said "That statement needs a password", or with saved details "None of the passwords worked out from your saved details opened this", although one had been typed.
- Activity: undoing an edit of a transaction after the transaction itself was removed (its "Spent …" entry undone) now says the transaction is gone. An edit that had turned a ₹60 + ₹40 split into one envelope failed with a server error (FOREIGN KEY constraint failed); any other edit answered as undone while putting nothing back.
- Activity: undoing a move of money between envelopes after one of them was removed (a card-EMI plan's envelope, once the conversion is undone) now says the envelope is gone. It failed with a server error (FOREIGN KEY constraint failed) on "Moved ₹5,000 from … EMI to …", from either half of the move, with or without Undo anyway.
- Family lending: money lent from, or repaid into, an account kept in another currency is refused, naming the account; move it through a rupee account first. The one rupee figure was used for both sides: ₹50,000 lent from a dollar account took $50,000 off its dollar balance while the budget was charged ₹50,000, and ₹10,000 repaid into it added $10,000.
- Portfolio: a hand-valued asset (a plot, gold, a retirement balance) bought, added to or sold with a cash account kept in another currency is refused, naming the account; nothing is made or closed. What was typed in rupees was posted as that currency's: a ₹10,00,000 plot paid from a dollar account left it as $10,00,000 (₹8.5 crore in the budget at 85), and ₹12,00,000 of proceeds arrived as $12,00,000.
- Portfolio: a purchase paid from, and a sale or dividend paid into, an account kept in another currency (a dollar account in a rupee budget) is refused, naming the account and the way round; gold and jewellery bought or sold through the same forms too. The rupee figure was posted as that currency's: 100 units at ₹100 paid from a dollar account left it as $10,000 (₹8,50,000 in the budget at 85), and a ₹500 dividend arrived as $500.
- Chit funds: recording a chit's prize into an account kept in another currency (a dollar account in a rupee budget) is refused, naming the account and the way round. The prize was posted as that currency's: a ₹3,98,500 prize recorded into a dollar account landed as $3,98,500, ₹3,38,72,500 in the budget at 85.
- Net worth: the page opens when a share priced in another currency has no price yet and the last stored exchange rate is more than a few days old (employer shares just vested, or a foreign share added by hand). It answered "Something went wrong on the server": the holding is counted at its rupee cost and no rate is used, but the old rate still marked the figure stale with no date to show. Such a holding no longer marks the figure stale.
- Portfolio: a merger at a ratio other than 1 is refused when a sale dated after it has already sold units bought on or before it, or a bonus issue dated after it is already recorded, naming the sale or the bonus, as a split already is. 100 units bought at ₹100, 50 sold on 01-06-2024, then a 2-for-1 merger dated 01-06-2023: 100 units (₹5,000 at ₹50) where 150 are held (₹7,500). 100 bought, a 1:1 bonus, then a 1-for-2 merger dated before the bonus: 150 units where 100 are held. A merger on the sale's own day, at a ratio of 1, or after every sale is recorded as before. **Breaking, small:** a merger that was accepted is now refused, on the merger form and in a CAS import that carries one.
- Shares from your employer: deleting a vest that a later bonus issue was sized from is refused, naming the bonus, as undoing a purchase already is. Two vests of 100 and a 1:1 bonus (200 bonus units), one vest deleted: 300 units where 200 are held, the extra 100 in net worth. A vest recorded after the bonus is deleted as before. **Breaking, small:** a delete that was accepted is now refused.
- CAS import: a bank deposit row with no column headings is no longer read when a whole-rupee amount sits beside the one decimal figure in a form the last fix did not catch: the account number in a cell with a label ("A/c 123456789012", "ending 9876"), or the amount written "Rs. 52310" or "52310/-". "Other Bank Ltd  A/c 123456789012  Savings  3.50  52310" was offered as a ₹3.50 savings balance (₹52,310 on the statement); it is now listed under what could not be read.
- Notices: the message a redirect carries after a save is cut at 400 characters. A notice often quotes what was typed, and a category group named with 50,000 characters was saved and then answered with a 150 KB Location header, which a reverse proxy turns into 502 Bad Gateway. What is saved is unchanged.
- Tax: the tax forms (declaration, tax paid, losses brought forward, filing date, foreign income, forgetting an AIS, Form 121) now refuse a tax year that is not a year between 2000 and 9998, as the AIS upload already did. "Mark Form 121 for every deposit at this bank" posted with fy=275760 failed with a server error (Invalid time value), and on one deposit fy=1e21 was saved and logged in Activity as "Marked a Form 121 given for tax year 1e+21-NaN".
- Budget: one transaction dated more than a hundred years back (1926 typed for 2026) no longer puts next month out of reach. After the 7.0.0 fix the present month opened again, but next month's budget still answered 422 "January 2027 is too far from the rest of this budget for it to reach" and nothing could be assigned ahead, for the whole household, until the row was found and deleted.
- Accounts: a tracking account kept in another currency and worth what its register adds up to (a savings account abroad) is written in that currency on Accounts and on its own page, with the rupee figure net worth counts beside it. A balance of SGD 42,609.05 read "₹42,609.05" (spoken as rupees) and its interest rows "₹17.04", while net worth counted the account at ₹30,63,207.21.
- Chit funds: a chit won part-way through, with instalments paid before the prize and more to pay after it, now shows what it costs or earns a year. A chit won in month 9 of 25 (₹2,57,440 paid, ₹4,44,000 received, ₹2,20,000 to come) read "Not enough dated payments to work out a rate" with fourteen dated payments; it costs about 25.9% a year. Only a win in the first months had a rate.
- Import: a statement PDF that is refused (a wrong password, a file that cannot be read) brings the form back on the account that was picked, and the PDF form names an account by its nickname as the CSV form does. "Which account?" went back to the first account in the list, so the next try, with the file chosen again, went on the wrong account unless noticed.
- Bank alerts: an amount written in a way the reader does not take whole ("Rs. 1.5 lakh", three decimals, "1.234,56") leaves the alert unread, and the fetch says so. It was read as its first digits: a ₹1,50,000 debit written "Rs. 1.5 lakh" reached Review as ₹1.50.
- Import: two payments of the same amount to the same place a few days apart, whose descriptions share a number (a phone, FASTag, consumer or policy number), both reach Review, the second marked as a possible duplicate to keep or merge. A second ₹500 "FASTAG RECHARGE 9876543210" three days after the first was joined to it unasked and never appeared: ₹500 of spending missing from the budget. An alert and its statement line still join by themselves, as does the same row from two files.

## 7.0.0 · 31-12-2026

[#79](https://github.com/flaxvin/Pathayam/pull/79), [#83](https://github.com/flaxvin/Pathayam/pull/83)

**Breaking.** Some requests accepted before are now refused: changing the amount of a transaction that a loan instalment, prepayment or settlement recorded, or of the moratorium interest a capitalised loan's first instalment adds; undoing, deleting or changing on its own the credit a card-EMI conversion puts on the card, and lowering a converted charge below its converted part; a loan's draw, instalment, prepayment or foreclosure charge, or a card EMI conversion, on an account kept in another currency; undoing a purchase that a later bonus issue was sized from; and rolling a completed goal into a new one with a target date that cannot be read. No migration is added.

- Activity: undoing an envelope's target change after the envelope itself was removed (a card-EMI conversion or a new loan undone) now says the envelope is gone. It failed with a server error (FOREIGN KEY constraint failed) on the plan's "Set … EMI's target to ₹10,577.03 a month" entry, with or without Undo anyway.
- Cards: a card charge converted to an EMI plan can no longer have its amount lowered below the converted part, by an edit or by undoing an older edit; undo the conversion first. Deleting it was already refused: a ₹60,000 purchase converted whole and edited to ₹6,000 left the card ₹54,000 in credit while the plan still owed ₹60,000.
- Loans: the moratorium interest a capitalised loan's first instalment adds to the loan account can no longer have its amount changed from the register, as the instalment's own lines already could not; undo the instalment instead. Edited from ₹1,04,713.07 to ₹1, the loan account read ₹9,79,206.94 owed while the loan's outstanding was ₹10,83,919.01.
- Loans: a loan's draw, instalment, prepayment or foreclosure charge, and a card EMI conversion, are refused on an account kept in another currency (a dollar account or card in a rupee budget), naming the account. The rupee figure was posted as that currency's: a ₹1,00,000 draw into a dollar account landed as $1,00,000 (₹85,00,000 in the budget at 85), and a ₹8,884 instalment left the account as $8,884 (₹7,55,140) while the loan fell by ₹7,884.
- CAS import: a row of the demat holding statement whose price and value cannot be read (a suspended share printed with "--" for both, or a value that does not agree with units × price) is now listed under "Lines that did not parse". It was dropped without a word, so 50 shares on the statement were in neither the holdings to add nor the lines not read.
- CAS import: a bank deposit row with no column headings whose amounts are printed in whole rupees is now listed under what could not be read. The one figure with a decimal point on it was taken for the balance even when it was the interest rate: a ₹1,03,512 fixed deposit printed "100000  7.10%  15-06-2028  103512" was offered as a ₹7.10 deposit.
- AI connections: "Undo this AI's changes today" now undoes only what that AI changed. Another member who sent the connection's key as an Idempotency-Key header (the connection's id is in the household export) had their own change taken into the group: their ₹7,777 assignment was put back to ₹12,000 by "Undid 1 change … made today".
- Budget: one transaction dated more than a hundred years back (1926 typed for 2026) no longer locks the household out of the budget. The budget page and Review answered "December 2026 is too far from the rest of this budget for it to reach" for every member, and assigning money to this month was refused with the same words, until the row was found and deleted.
- Overview and Reports: "Worth noticing" now speaks about the budget being looked at, as "Spent this month" and Out beside it do. Looking at a member's own budget, the tile read ₹17,747.97 while "Worth noticing" said the household's Groceries were at ₹42,820.01 so far this month.
- Portfolio: the sale preview's sentence writes the purchase date as DD-MM-YYYY and the realised gain with Indian grouping, as the table under it does. It read "FIFO takes 20.000 units from 2024-11-10 at ₹1500.00. Realised gain ₹5992.00." above a table showing 10-11-2024 and ₹5,992.
- Tax: /tax projects a full year's interest on a fixed deposit that pays its interest out, and keeps the last day of a deposit maturing or closed on 1 April. Each year was measured over 364 days: ₹10,00,000 at 7% read ₹69,808.22 a year, not ₹70,000, and the same deposit's years added up to ₹191.78 less than it pays for each 1 April it runs through.
- Tax: a REIT or InvIT unit held abroad (priced in another currency, or marked international) is no longer taxed with Indian listed equity; no securities transaction tax is paid on a foreign exchange, so it is slab-rated up to 24 months and s112 after, as a foreign share is. A ₹16,00,000 gain on a US REIT held 15 months used to read as s112A, ₹1,84,375 after the ₹1.25 lakh exemption.
- Goals: rolling a completed goal into a new one now refuses a target date it cannot read, as adding and editing a goal do. "31-31-2027" completed the old goal and saved the new one with no date, so it showed no monthly figure.
- Portfolio: undoing a purchase that a later bonus issue was sized from is now refused, naming the bonus (previously accepted when forced past the "changed since" warning). With two purchases of 100 shares and a 1:1 bonus, undoing one purchase left 300 units (100 bought, 200 bonus) where 200 are held, and net worth counted the extra 100.
- CAS import: a bank deposit row whose amounts are printed in whole rupees ("100000", with no paise) is now listed under what could not be read, with the reason. It was skipped without a word, so a ₹1,03,512 fixed deposit on the statement was in neither the deposits to add nor the lines not read.
- Goals: when money is spent or moved out of a goal's envelope during the month and not put back, the monthly figure now spreads what is left over the months left. It kept the share worked out from the start of the month: ₹1,20,000 due in six months with ₹60,000 held and ₹5,000 spent read "₹65,000 to go. Putting ₹10,000 aside each month for the next 6 gets you there on time", which ends ₹5,000 short; it now reads ₹10,833.34.
- Cards: the credit a card-EMI conversion puts on the card can no longer be undone from Activity, deleted or changed on its own; undo the conversion instead, which takes the plan and the credit back together. Undoing "Received ₹60,000" left the ₹60,000 purchase owed on the card and on the plan, ₹1,20,000 in all, and net worth ₹60,000 too low.
- Loans: the amount of a transaction that a loan instalment, prepayment or settlement recorded can no longer be changed from the register; undo the payment in Activity and record it again. Deleting it was already refused, but an edit was not: a ₹20,000 instalment's bank line edited to ₹2,000 gave the bank ₹18,000 back while the loan still read ₹20,000 paid and ₹15,000 less owed.
- `restore.ts --latest` (or a path) onto a machine whose data folder does not exist yet now makes the folder and restores. It used to stop with `ENOENT: no such file or directory, copyfile` and a stack trace; `--from-json` already made the folder.
- Activity no longer describes, under "Undo — 1 later change", a change the reader may not see: pay brought in for the household's helper from another member's private account was listed there to everybody with its amount and date ("Pay handed over ₹7,313 for Lakshmi, 23-12-2026"). It is now counted as "A change private to another member". The same list on "Undo today's AI changes" follows the rule.
- Portfolio: a holding priced in another currency while no exchange rate is stored says so on Portfolio and on its own page ("no USD rate stored · counted 1:1"), as Net worth and Allocation did, and its page no longer splits that figure into price and rate. Ten US shares bought at $150 with 83 typed as the rate read "Market value ₹1,500, unrealised gain -₹1,23,000 (-98.8%)" and "100% of your gain came from the rupee weakening" with no word that the rate was missing.
- Portfolio: a holding priced in another currency shows its prices in that currency on its own page and in the sale preview. Ten US shares bought at $150 read "Priced at ₹150.00", with ₹150.00 against each lot, each price in the history and each lot of a sale preview, beside a rupee cost of ₹1,24,500; they now read $150.00, as the Portfolio list already did.

## 6.0.0 · 20-12-2026

[#73](https://github.com/flaxvin/Pathayam/pull/73)

**Breaking.** Some requests accepted before are now refused: holding money for next month above Ready to Assign plus what is already held; a backdated loan prepayment from Ready to Assign when any month from its date to the current one holds less than it needs; undoing the removal of a domestic-help pay entry whose bank payment has since been brought in again; `restore --from-json` while the database's `-wal` is not empty (`--force` overrides); and, for a view-only member, the jewellery register, employer shares and Schedule FA. Migration 0097 is added.

- Portfolio and tax: a new holding kind, *REIT or InvIT unit*, is taxed with listed equity under 111A/112A (s196/s198 from tax year 2026-27), sharing the ₹1,25,000 exemption and long-term after 12 months. Entered as an ETF or "other", a REIT was taxed under 112 with no exemption, and short-term at slab rates. Migration 0097 rebuilds the instruments table to allow it.
- Tax: dividends from an imported AIS now bear at most 15% surcharge and are left out of the 25% and 37% band test, as capital gains under 111A/112A already were (Finance Act 2026, First Schedule). ₹1.9 crore of salary and ₹20 lakh of dividends took ₹14,70,000 of surcharge instead of ₹8,82,000.
- Tax: a fixed or recurring deposit closed during the tax year now counts its interest up to the day it was closed, in *Deposit interest projected from terms* and the TDS on deposit interest table. An FD that matured in June and was closed dropped out of the year entirely.
- Tax: marking or unmarking a Form 121 on a deposit (one deposit or every deposit at a bank) now shows in Activity with the year before and after, and can be undone there by the deposit's holder. It took that deposit's projected TDS to nil with no record.
- Tax: with no AIS imported, the TDS your banks are projected to deduct from FD/RD interest is offered into the TDS box ("Use it"), raise-only like the AIS's figure and saved only with the form. It was income in the estimate but not tax paid, so the balance due and advance tax were overstated by it.
- Tax: while the gross income is still the ledger's receipts (nothing saved for the year), a fixed deposit that pays its interest out is left out of *Deposit interest projected from terms* and named under it. Its payouts are already among those receipts, so ₹70,000 of quarterly FD interest was counted twice.
- Loans: a prepayment no longer counts toward the loan envelope's instalment target. After ₹1,02,000 was prepaid from Ready to Assign the row read "Funded · ₹1,02,000 of ₹15,073.88" with nothing left in it for the EMI.
- Loans: a backdated prepayment from Ready to Assign is now refused when any month from its date to the current one holds less than it needs, naming that month. It was checked against its own month only, so it could push this month's Ready to Assign below zero.
- Schedules: a bill not ticked off by its due date stays in "Will you make it?", projected today and marked "overdue since" its date, as it is in the list. Rent of ₹30,000 due 14-12 and unticked on 16-12 dropped out, and the lowest point read ₹30,000 too high.
- Schedules: "Will you make it?" and the forecast pay a card's debt by its billing cycle, and a recorded statement's unpaid part on that statement's due date. With the statement on the 15th and due on the 5th, what was spent on 16 Dec was projected for 5 Jan instead of 5 Feb, and a statement due 03-01 was paid on the 5th.
- Budget: holding money for next month above Ready to Assign plus what is already held is now refused, naming the figure. Holding ₹5,00,000 with ₹1,29,700.50 ready was taken, and the month then read -₹3,20,299.50, "You've assigned more than you have".
- Cards: a payment dated on a card's statement date no longer counts as paying that statement, since the statement already takes it off. A ₹5,000 payment on the 15th could read a statement with ₹5,000 still owed as Paid on Cards and drop the RBI interest-free warning.
- Deposits: with two or more members, an FD or RD given terms on Add an account, or later on its account page while nobody's name is on it, is now the adder's ("Whose name is on it", set to them); the tax page names any deposit held jointly, whose interest is in nobody's estimate; and a view-only member no longer counts when deciding whether there is only one member to whom a deposit, policy, demat or loan with no holder belongs. A ₹5,00,000 FD at 7% added with a second member present was the household's and its interest in nobody's estimate.
- Chits: after a win the chit's page offers "Record the prize", which puts the prize into a bank account as money in, and says that the payments and the prize also need recording in the bank. After "Save the win" net worth fell by the ₹3,80,000 still to pay with nothing for the ₹3,98,500 prize. The dividend example no longer reads "₹0 each" on a ₹5,00,000 chit.
- Restore: `restore --from-json` is now refused while the database's `-wal` is not empty (the app most likely running), as the SQLite restore already was; `--force` overrides. It renamed the database the app had open, and the app went on writing to the renamed copy until restarted.
- View only: the jewellery register, employer shares and Schedule FA are now refused to a view-only member. Any single word after /portfolio/ was taken for a holding's page, so these three opened to viewers without anybody deciding it; only a holding's own id does now.
- Domestic help: pay brought in from a payment in a member's private account is private to that member, as a gift linked to one already was. The rest of the household saw its amount and date on the helper's page; they now see neither, the balance they see leaves it out, and a line says some pay is not shown.
- Domestic help: undoing the removal of a pay entry is refused when the same bank payment has since been brought in again. It used to count the payment twice, so ₹8,000 handed over read as ₹16,000.
- Tax: a senior citizen's FD and RD interest projected from deposit terms (or typed in its place) now takes the 80TTB deduction under the old regime, up to ₹50,000, as AIS deposit interest already did. Without an AIS, ₹6,00,000 of pension and ₹1,00,000 of FD interest was taxed on ₹6,50,000 instead of ₹6,00,000.
- Deposits: a fixed or recurring deposit added with its terms by the household's only member is stored as theirs, as policies, assets and loans already were. Left without a holder, its interest dropped out of their tax estimate as soon as anyone else joined, even view only.
- A view-only member who opens a page outside their access (an old link, a bookmark) sees "View only" and a way back to net worth; it said "Something went wrong" and offered the budget, which they cannot see.
- Loans: after a prepayment that kept the instalment, the next Prepay preview is worked out on that instalment. A ₹6,00,000 car loan paying ₹15,073.88 previewed "₹14,951.64 unchanged", and the instalments left and interest saved beside it on that figure.
- Schedules: a schedule on a weekday reads "The last Thursday of each month" in the list; it showed the stored key, "monthly-nth-weekday".
- Gmail alerts: only the first 16 KB of an alert email is read. A hostile email with a long run of stars (20,000 took 266 ms, 200 KB about 26 s) held the fetch; real alerts are under 5 KB.
- Gmail alerts: a debit from a bank without its own reader is read even when the email also says something else "is due on" a date, such as an EMI reminder in the footer. "Rs 2,000 debited from a/c XX1234 … Your EMI of Rs 9,999 is due on 10-12-2026" was dropped with no "could not be read" note; only a sentence that is itself a notice is now left alone.
- Gmail alerts: an Amazon.in payment split between the Amazon Pay balance and a card or UPI takes off the wallet only the balance's part (₹50 of ₹199, the card's ₹149 stays with the bank's alert); it took the whole ₹199, and so did any receipt whose footer named the balance. A split that does not say the balance's part is now not read, with a "could not be read" note. An Amazon Pay refund reads the refunded amount, not an order total named before it.

## 5.0.0 · 11-12-2026

[#69](https://github.com/flaxvin/Pathayam/pull/69)

**Breaking.** Some requests accepted before are now refused: a loan prepayment from Ready to Assign that holds less than the amount; any undo that would move money on an account closed since; s112A grandfathering of a share from a stored 31-01-2018 price alone (enter the day's high on the holding page). On the demo (`DEMO_MODE`), writes past `DEMO_DB_MAX_MB` (default 200 MB) are refused. Migrations 0095 and 0096 are added.

- Undo: any undo that would move money on an account closed since is now refused, with a message to reopen it or undo the close first, whatever is being undone. Undoing a card EMI conversion after the card was closed used to go through and leave the closed card owing the whole purchase, out of net worth.
- FIRE: a loan prepayment is left out of the spending the target is built on and shown as a one-off line instead. A ₹1,00,000 prepayment two months into the history was annualised with everything else and the target read ₹2.47 crore.
- Cards: converting a purchase made after the last statement to EMI no longer counts as paying that statement. ₹12,000 due with ₹5,000 paid read "Paid" once a ₹60,000 purchase from after the statement was converted, and the warning about the unpaid ₹7,000 went away. Payments and refunds still count, and so does converting a purchase that was on the statement.
- Loans: prepaying "from Ready to Assign" now assigns the amount (and any charge) to the loan's envelope first, so the envelope no longer shows overspent and Reports and FIRE no longer count it as spending. A prepayment from Ready to Assign that holds less than the amount is refused, naming what it holds.
- Portfolio: an asset or deposit kept in another currency shows its value in that currency with the rupee figure beside it on the accounts list and its Revalue, Add to and Sell screens, and those inputs name their currency. A flat valued at $2,00,000 read "₹2,00,000"; it now reads "$200,000 (₹1,70,00,000)". Sell prefills what you got in rupees.
- Tax: the FD and RD interest projected for the TDS table is now in gross income, as an editable "Deposit interest projected from terms" line (blank uses the projection, 0 leaves it out). A ₹10 lakh FD at 7% added about ₹72,000 of income the estimate had left out. With an AIS imported for the year, the AIS's figures are used instead.
- Tax: s112A grandfathering of shares bought before 1 February 2018 uses the "Highest price on 31-01-2018" entered on the holding page (or the high on the trading day before, when it did not trade that day; a fund's NAV that day), not the price stored for that day, which is usually the close and made the gain too large. A share with only a stored price for that day is now refused grandfathering and reported as unplaced until the high is entered.
- Demo: the demo's database stops growing at `DEMO_DB_MAX_MB` (200 MB by default with `DEMO_MODE`; never capped otherwise). A write past it is refused with "The demo is full for now; it resets soon" instead of a server error, and nothing of it is kept.
- Selling part of a hand-valued asset (a flat, gold) lands on its account page; it went to an address with no page ("Not found").
- Operations: `restore.js --from-json <file>` restores a household JSON export into an empty database, checked against the file's control totals before anything is kept. A member's own export (`/export.json`) and a database that already holds a household are refused. Exports now record their schema version, and `restore.js --to-json <file>` writes the whole household as such a file.
- Budget: "Start from a template" stays on the budget page while the only groups are ones the app made itself (Credit Card Payments, loan payments) and no template or blank start has been chosen. Adding a credit card first used to hide it.

## 4.0.0 · 11-12-2026

[#65](https://github.com/flaxvin/Pathayam/pull/65), [#66](https://github.com/flaxvin/Pathayam/pull/66), [#67](https://github.com/flaxvin/Pathayam/pull/67)

**Breaking.** Some requests accepted before are now refused, because they gave wrong figures: Undo of a draw or re-anchor on a loan closed since, Undo of an advance or repayment on a family arrangement closed since, and "Add to" on a foreign-currency asset with no exchange rate stored and no new value typed.

- Import: a bank alert email whose account number is a long run of stars ("account ****…") is read in a moment; the masked-number reader backtracked exponentially on it, so one crafted email could hold the server for minutes.
- Deposits: a deposit in Kuwaiti, Bahraini or Omani dinars, or in yen, valued from its terms is counted at the right rupee figure in net worth, FIRE and the allocation (a KWD 1,000 FD at 275 counted as ₹27,50,000), and its principal is typed in its own currency.
- Portfolio: "Add to" on a hand-valued asset kept in another currency converts what you paid at the day's rate before adding it to the value. ₹10,00,000 spent on a flat valued at $2,00,000 made it $12,00,000. With no rate stored, type the new value.
- Loans: undoing a draw or a re-anchor on a loan that has been closed since is refused until the close is undone, as an instalment already was. Undoing a draw after settling took the money out of the bank while the closed loan stayed out of net worth, so net worth fell by the amount drawn.
- Family lending: undoing an advance or a repayment on an arrangement that has been closed since is refused until it is reopened. It put the money back in the bank while the arrangement, closed, stayed out of net worth, so net worth rose by the amount now owed.
- Your export (JSON) now holds every payment on a household loan, as its page lists them. Before, instalments paid from someone's private account were left out.
- Your export (JSON) now holds the household side of a transfer to or from someone's private account, as your register and CSV export already did. Before, it was left out and the shared account's figures in the file did not add up.
- Your export (JSON) now holds an account someone shares with the household from their own budget, and a household loan paid from someone's private envelope. Before, it held that account's transactions without the account, and left the loan out.
- A home loan still being drawn no longer counts the undrawn sanction as repaid: ₹45 lakh sanctioned, ₹9 lakh drawn and ₹7.95 lakh owed read "82% repaid"; it now reads 12% of what was drawn.
- A loan added part-way with a "history known from" date shows how much of the principal is repaid (sanctioned less owed) instead of "0.0%".
- A loan's Rate change page no longer shows one extra instalment ("61, +1") for keeping the instalment when the rate has not changed.
- AI summary (`/export/analysis.json`, the `snapshot` tool): months more than a year back list their top 10 payees instead of 20, so a 36-month summary stays small enough to paste.
- **Import: HDFC account UPI alerts are read.** The email HDFC sends for a UPI payment from a savings account ("Rs. … is debited from your account ending … towards VPA …") is now imported as a transaction instead of being reported as an alert that could not be read. From 1 January 2027 HDFC sends no SMS for UPI payments of ₹500 or less, so this email is the only same-day record of them.
- **Import: more bank alert emails are read from Gmail and forwarding.** UPI money received and NetBanking/IMPS transfers on HDFC accounts, Axis credits, ATM withdrawals and IMPS receipts, ICICI savings-account alerts (masked to three digits, matched to the account that ends in them), and card payments received on ICICI and IndusInd cards. Banks with no reader of their own (SBI, Kotak, IDFC FIRST, Bank of Baroda, PNB, Union, Federal, AU, American Express and others) are read by a careful general reader that takes only an amount that has moved, a masked account or card number, and the date; offers, reminders of payments still to come, declines and OTPs are left alone. Also read: payments credited to Axis and Canara loan accounts, Axis NEFT/RTGS confirmations (placed on the receiving account when it is yours), and Amazon Pay balance spends, refunds and cashback (placed on the account named "Amazon Pay"; Amazon Pay payments made by UPI or card are left to the bank's own alert). As before, every alert lands in Review, and the statement line for the same money is matched to it rather than recorded twice.
- Code comments refer to "the owner" rather than a person by name, and old commit references point at the current history. Nothing changes in how the app works.
- Undoing a statement import that had been merged into a bank alert puts the alert back on its own date and card; it stayed on the statement's date, in the next month's envelope when the two fell either side of a month end.
- A rule the app suggests from how a payee was filed no longer counts spending on somebody's private account: its name and reason quoted that payee and how often it was paid, to every member who could see the envelope.
- A card statement row that names a card's last four digits goes on that card of the account being imported, even when a card on another account ends in the same four; it went on no card, so an add-on's spending counted as the primary holder's.
- A rule that files to an envelope of a member's own budget no longer files another member's imported rows there (and, set to approve automatically, straight into that budget). The row now waits in Review for the person importing to choose an envelope.

## 3.0.0 · 07-12-2026

[#55](https://github.com/flaxvin/Pathayam/pull/55), [#56](https://github.com/flaxvin/Pathayam/pull/56), [#57](https://github.com/flaxvin/Pathayam/pull/57)

**Breaking.** Some input accepted before is now refused, because it gave wrong figures: a split or bonus dated on or before a recorded sale; a merger dated before every lot in a holding; a budget currency change that a typed figure cannot survive, or with a balance called even with another budget; a rate sent on a transfer that needs none; one transfer or foreign-account entry above ₹100 crore with multi-currency on; a named empty file sent with pasted text on Import; Undo of a figure recorded before a budget's currency change. A self-hosted server with TLS_ACME_DOMAIN and TRUST_PROXY both set no longer starts: set TRUST_PROXY=false in .env. `/query.csv` gains columns and reports foreign rows in the base currency.

- **Reports: the chart is Out.** "Spending by category" and the spending map show the envelopes alone, so they add up to Out. Money out filed to no envelope is no longer a slice on top; a line under the chart names it, with a link to file it in Review.
- **Fixes from a pre-release pass.** Currencies: after a budget's currency is changed, Undo in Activity no longer puts back a target, money held, a goal, an assignment, a schedule's amount or a card's limit recorded in the old currency (a ₹3,000 target came back as ¥3,00,000); it says why. Members: someone removed and added back as View only is view only; they came back able to change everything. Portfolio: a merger kept under the holding's own name no longer halves its worth, as its earlier prices are restated per new unit as a split's are; the Sell preview says why it cannot show a sale instead of showing the form again; a share price from the exchange files or Alpha Vantage dated after today, or on a day that does not exist, is not stored. Net worth no longer warns that a loan's ledger and schedule disagree after a prepayment on a loan with no repayment account.
- **Financial independence: NPS exit in future rupees.** The NPS exit rule (₹8 lakh / ₹12 lakh) is now judged on Tier I in the rupees of the exit year, using a new Inflation assumption (6% by default).
- **A missing exchange rate is named.** A foreign account, valuation or holding with no stored rate is still counted one for one, and financial independence, net worth and the allocation now say so, naming the currency.
- **Domestic help: part months by days.** A part month at the start or end is paid by the days worked, and the ledger shows the days.
- **Tax: NRO deposits and non-residents.** Interest on an NRO deposit is shown at 30% plus surcharge and cess, and a non-resident is no longer prompted to give a Form 121.
- **Days in India: the year you left.** A job abroad lifts the 60-day test only in the tax year you left; later visits face the visitor tests (120 days with Indian income over ₹15 lakh). Migration 0094 stores that year.
- **Import: one match per alert.** When two lines of one file looked like the same alert or entry, both were offered it; a later line is now offered the next match, or stands as new.
- **Viewer Settings.** Settings for view-only members names each device as "Chrome on Android" and the like instead of the browser's raw identifier, and links the Terms of service and Privacy policy.
- **Fixes from a second top-down pass.** Currencies: an AI app allowed to make changes records an amount in the account's or budget's own currency (whole yen, three places of a dinar) instead of a hundred times over, splits a foreign-account transaction by the bank's figure, and refuses a transfer between two currencies rather than writing one figure on both sides; paying a card in one budget from another budget's account, when the two are in different foreign currencies, records one figure for both budgets, so the card's budget still adds up; a budget's currency can no longer be changed once another budget's spending is filed to its envelopes. An AI app can no longer record one transaction or transfer above ₹100 crore, as the Add and Transfer forms already refuse; a tool call with very deeply nested arguments gets the tool's answer instead of a server error; with the insurance module switched off, an AI app no longer reads the policies through the family handbook tool. Activity: undoing the "moved out" entry of a move reverses the whole move, instead of leaving the money in both envelopes and Ready to Assign below zero. Month close: spending another member paid from their private account into a household envelope is counted for everyone who reads the close, as the Overview and Reports already count it. Portfolio: recording a purchase no longer replaces a price already stored for that day with the price you paid, which revalued the whole holding at it until the next refresh.
- **EPF: a balance brought forward earns its first month.** A balance dated the 1st of a month is the balance that month opened with, so ₹10,00,000 on 01-04-2025 at 8.25% reads ₹10,82,500 on 31-03-2026 (it read ₹10,75,625). EPF values, net worth and financial independence rise a little where a balance was entered on the 1st.
- **EPF: interest credited to the rupee.** Each year's EPF interest is credited to the nearest rupee, fifty paise or more counting up, as paragraph 42 of the Employees' Provident Funds Scheme, 2026 says (₹82.50 is credited as ₹83). It was kept to the paisa. The taxable interest on contributions over the limit follows it.
- **Portfolio: splits, mergers and prices.** A split or bonus dated on or before a sale already recorded for the instrument is refused, naming the sale, instead of rescaling only the units left (breaking: accepted before). A merger rescales only lots bought on or before its date, and one dated before everything in the holding is refused (breaking). A fund NAV dated after today, or on a date that does not exist, is not stored. A split rounds the earlier prices it adjusts instead of cutting them down. A gold rate typed for an earlier date than the newest one prices the jewellery on that date.
- **Reports: one meaning of spending.** "Spending by category", the spending map and the money flow count spending as Out does: refunds come off their envelope and portfolio purchases are saving. Money out filed to no envelope stays its own "Uncategorised" slice. AI apps and the analysis summary get `net_spent` beside `total_spent`. "By tag" no longer counts a tagged transfer as spending, and Query's Group by tag works (it grouped by month).
- **Multi-currency: Query and Reports in the base currency.** Query, its CSV and Reports convert other currencies at today's stored rate instead of adding them as rupees, name the rate and its date, and leave out and name a currency with no rate. The CSV gains `currency`, `own_amount` and `own_currency` columns once a row is in another currency, and its `amount` for such a row is the base-currency figure.
- **Multi-currency: budget currency and transfers.** Changing an empty budget's currency keeps targets, goals, schedules, money held and card limits as typed (a ₹5,000 target becomes ¥5,000, not ¥5,00,000), moves its empty accounts with it, and can be undone from Activity; a figure the new currency cannot hold, or a balance called even with another budget, refuses the change (breaking). The Transfer page takes a rate and the budget's figure when no rate is stored, so a transfer between two foreign accounts is no longer a dead end (a rate sent on a transfer that needs none is refused). An AI app records a transfer between two currencies when it gives both amounts (`from_amount`), and its `min_amount`/`max_amount` filters work in yen or dinar budgets. With multi-currency on, one transfer or foreign-account entry above ₹100 crore is refused, as it already was with it off (breaking). A transfer in one currency can no longer carry two different amounts, and the notice after a two-currency transfer states the rate plainly.
- **Members: Gmail access ends with membership.** Removing a member, or making one view only, deletes their Gmail connection and their own Google keys and asks Google to forget the access, with a line in Activity. Someone given full access again connects Gmail again.
- **Server: a bounded stop and safer HTTPS.** Stopping waits at most eight seconds for open connections, then closes them and the database; a second stop signal exits at once. The server refuses to start with TLS_ACME_DOMAIN and TRUST_PROXY both on, since a caller could then choose the address the sign-in limit sees; set TRUST_PROXY=false in .env (breaking for self-hosted installs with both set). An AI app's sign-in code offered with the wrong proof is refused without being used up. An address starting with two slashes is read as a path on this server, and `//` no longer answers a server error.
- **Import and typing amounts.** An amount can be typed "500/-" or "Rs. 500/-". Choosing a file that is not a CSV (empty, a picture, a PDF, a workbook, a zip) on the Import form says what it is and keeps the form, instead of a column-mapping screen full of garbage (breaking for a script that sends a named empty file part with pasted text). A UTF-16 file without a byte-order mark is read, the not-UTF-8 note also shows on Check before importing, a file over the row limit is refused on the form, and messages show at the top. Reconcile names a transfer "Transfer to SBI Tracking" instead of "Unknown payee". The invite form takes an optional name, and someone invited without one is named when they first sign in.

## 2.10.0 · 06-12-2026

[#51](https://github.com/flaxvin/Pathayam/pull/51), [#52](https://github.com/flaxvin/Pathayam/pull/52)

- **Settings shows the version.** The About card under Settings reads "Pathayam" and the version number, with a link to that version's release notes on GitHub, so anyone can tell which release their instance runs without opening `/healthz`. A view-only member sees the same line.
- **Fixes from a top-down pass.** Tax: a non-resident aged 60 or over now sees interest under 234B and 234C, as only a resident senior is spared advance tax; an NRE or FCNR deposit whose interest is exempt no longer shows tax a bank would deduct or suggests a Form 121. The Schedule FA helper shows dinar and yen amounts in their own currency correctly. Import: a KWD, BHD or OMR statement confirmed from Check before importing keeps its three decimals instead of ten times its amounts; two lines of one statement can no longer both be merged into one alert, losing a payment; two CAS deposits that both fit one FD here are no longer both linked to it, dropping one from net worth. An AI app reads a policy's nominee as initials only. A view-only member's net worth, portfolio and holding pages no longer show links and buttons that only answer "view-only access".

## 2.9.3 · 05-12-2026

- **Every merge has a version.** The build now reports 2.9.3 from `/healthz` and the Health screen; it said 1.0.0 since October. Each merge to main since 1.0.0 has its own version and release, worked out under Semantic Versioning, and this changelog is split by version. [docs/versions.md](docs/versions.md) lists every version with its pull request and merge commit. From now on every merge bumps the version in package.json and src/version.ts.

## 2.9.2 · 05-12-2026

[#48](https://github.com/flaxvin/Pathayam/pull/48)

- **Fixes from an outside issue list.** A loan's rate preview ("Work out what it does") no longer records the rate change; minting a token cannot happen twice on a lost answer; Gmail API refusals are a clear 400, not a 500; `.env.example` lists every variable compose.yaml reads.

## 2.9.1 · 05-12-2026

[#47](https://github.com/flaxvin/Pathayam/pull/47)

- **Waking on-demand instances, set up in two places.** The README's hosting
  section and the operations guide now walk through the `WAKE_URLS` repository
  secret (a secret, never a variable): one base address per line, the demo
  included. Until it is set, the hourly wake workflow wakes nothing and logs a
  warning. The website, guides and reference docs were checked page by page
  against the current build: the terms no longer disclaim tax figures that are
  now worked out, the data model lists every table, and the pages that mention
  members say what a view-only member can and cannot do.

## 2.9.0 · 05-12-2026

[#46](https://github.com/flaxvin/Pathayam/pull/46)

- **A view-only member can erase their own data.** On a hosted plan they ask
  from Settings, under Your privacy, and can cancel within the 48 hours, as any
  member can; that is also how they withdraw their acceptance of the privacy
  notice. The household's erasure, asking for it or cancelling it, stays with
  full members. The privacy page inside the app now names view-only members,
  the family handbook, employer shares, jewellery, the three household
  ledgers, EPF member IDs, residence and the new tax figures among what an
  instance holds.

## 2.8.1 · 05-12-2026

[#45](https://github.com/flaxvin/Pathayam/pull/45)

- **The AI snapshot keeps only what the handbook is missing.** The analysis
  summary (`/export/analysis.json` and the `snapshot` tool) now carries just
  the handbook's gaps: what has no nominee, or nowhere recorded for its papers
  or a contact. The values were already under accounts, net worth and
  insurance, and the whole book is the `family_handbook` tool, so a 36-month
  summary still fits in a chat. Docker Compose and `.env.example` pass the
  three ledger switches through.
- **Guides and the website cover the December features.** Nine new guides,
  with a new part, *Family and household*: the family handbook, adding a
  parent or grown child view only, chit funds, domestic help and gifts, where
  the money is heading (the forecast and its what-ifs), employer shares and
  Schedule FA, gold jewellery, capital losses carried forward, interest and
  the year's dates, and living abroad with NRE, NRO and FCNR accounts and days
  in India. The import, review, CAS, deposit, settings and plan guides cover the
  preview, the keyboard queue, alert and statement merges, the late-2026 CAS
  changes, Form 121 and EPF member IDs. The features page gains Forecast and
  Family sections and the new tax rows; the home page, pricing, privacy policy,
  API guide, README and docs say what shipped, the tax guide no longer lists
  losses and 234A, 234B and 234C as left out, and the module count reads
  twenty-three.

## 2.8.0 · 05-12-2026

[#44](https://github.com/flaxvin/Pathayam/pull/44)

- **Ready for the January CAS.** The bank deposits a depository CAS can carry
  from January 2027 are read under more headings, in Account Aggregator's own
  words and dates, and a maturity amount is never taken for a balance. A
  deposit you typed in or booked from a bank statement without its account
  number is offered as a link when the bank and its amount or maturity date
  agree, not added a second time. NPS schemes under PFRDA's new names (from
  01-12-2026) are read and stay the same schemes, and the review says what each
  was called. A retirement or children's fund merged into another, as SEBI now
  requires, carries its units across with their cost and dates instead of
  showing a sale. Life Cycle Funds are named on the review, folios with nothing
  left are folded away, and the deposit form says how far the government's
  known rates reach.
- **A family handbook.** If the person who keeps the money could not be there
  tomorrow, their family would need to know what is held, who is nominated and
  where the papers are. Every account, deposit, investment and insurance policy
  can now record its nominee, where its papers are kept (a locker, a folder)
  and whom to call. The new *Family handbook* screen lists everything with its
  holder and value, flags whatever has no nominee, carries each member's note
  to the family, and prints as an "If I'm not around" document. It lists only
  what its reader can see, so a private account stays in its holder's copy.
  The member export includes it, and the AI sees nominees only as initials.
- **View-only family members.** A parent or a grown child can now be added
  view only. They see the household's net worth, investments and the family
  handbook, and nothing of its budgets, envelopes or transactions, and nothing
  can be changed from their sign-in. They sign in the same ways anyone does. A
  viewer counts towards a plan's member limit.
- **Capital losses count in the tax estimate.** A short-term loss is now set
  against any capital gain and a long-term one against long-term gains, in
  whichever order leaves the least tax, and what is left carries into the next
  eight tax years. Losses brought forward come from your last return, entered
  per year, or from the sales recorded here in earlier years. The tax-free
  gains card measures the ₹1,25,000 exemption after set-off, and lists
  holdings at a loss while some gain is still taxable.
- **Interest for paying late or short is worked out.** 234C on each advance-tax
  instalment, 234B where less than 90% was paid in advance, and 234A once a
  filing date after 31 July is saved, shown as s425, s424 and s423 from tax
  year 2026-27. The Tax page also lists the year's dates: the four
  instalments, the return's due date and the last day for a belated or
  revised return.
- **Form 121 on your deposits.** Deposit interest is projected for the tax year
  and added up by bank, with the TDS likely once a bank passes ₹50,000
  (₹1,00,000 for a senior citizen). Mark a Form 121 as given on a deposit, or
  for a whole bank, and its TDS for that year is nil. When your estimate is
  nil and a bank would still deduct, the Tax page says so.
- **Shares from your employer, and Schedule FA.** Portfolio has a new
  *Employer shares* screen for RSUs, stock options and ESPP purchases: the
  vesting schedule with its cliff, each vest at the fair market value your
  employer used, units sold to cover tax, and unvested units shown with their
  value but kept out of net worth. A vest becomes an ordinary lot, so its cost
  for capital gains is that FMV. The perquisite is converted at SBI's TT
  buying rate for the last day of the month before, as the Income-tax Rules
  require, and the tax page lists it; it is not added unless you tick it,
  because Form 16 normally has it already. Dividends on foreign shares are
  recorded with the tax withheld abroad and added to the estimate, with Form
  67 named for the credit. A printable Schedule FA helper gives each foreign
  holding's initial, peak and closing value, dividends and sale proceeds for
  the calendar year, and each foreign account's peak and closing balance, and
  says what is missing. SBI's rates are entered by hand, since SBI has no free
  feed.
- **A cash-flow forecast, with what-ifs.** The new Forecast screen follows each
  account day by day for the next 3, 6 or 12 months, from your schedules (SIPs
  included), loan instalments, card bills by billing cycle, deposit interest,
  insurance premiums and your advance tax. It shows each account's lowest
  point and warns when one is heading below zero or below a floor you choose.
  Save a named what-if (a salary change from a date, a one-off or a new
  monthly cost, a loan prepayment, a new loan, something taken out) and see it
  beside the forecast. A what-if never touches your records and stays yours
  unless you share it. The cashflow calendar now counts interest a deposit
  pays out, and a loan rate change recorded ahead moves the instalments from
  its date. AI connections can read the forecast too.
- **EPF across employers, and NRI accounts and residence.** An EPF's page now
  lists its member IDs, one per employer, with the dates, the UAN and the
  passbook's employee, employer and pension shares. A past employer's member
  ID not yet transferred is flagged, and so are two UANs that need merging.
  Say whether the register is your own share and the page works out the PF
  interest that is taxable because your contributions passed ₹2,50,000 in the
  year (₹5,00,000 where no employer contributes). A bank account or deposit
  can be marked NRE, NRO or FCNR, and a new screen, *Days in India*, counts
  each member's days from the stays they enter and applies the residence
  tests in section 6, year by year, with the clause behind each step. The tax
  estimate reads both: NRE interest is exempt while you live outside India
  under FEMA, FCNR interest while you are non-resident or not ordinarily
  resident, NRO interest is taxable with the bank's TDS noted, and a
  non-resident's estimate drops the 87A rebate and the senior tables. EPFO's
  new withdrawal rules (approved 19-11-2026) are not shown, because they have
  not been notified yet.
- **Gold jewellery.** Portfolio › Gold jewellery records each piece: its
  karat, gross and net gold weight, whose it is, and whether it is at home, in
  a locker or pledged against a gold loan. Type the day's 24-carat rate (or
  let a newer SafeGold statement supply it) and every piece is valued at its
  net weight times the rate times its karat over 24. Jewellery counts in net
  worth and the allocation as gold, making charges are part of what a piece
  cost, and selling one puts the gain on the capital gains statement. A photo
  of the piece or its bill goes on its purchase payment.
- **Ledgers: chit funds, domestic help and gifts.** Three small registers under
  Ledgers in the menu, each with its own module switch. A chit keeps each
  month's dividend (worked out from the auction discount if you like) and what
  you paid, the month you won and the prize, and shows what it costs or earns a
  year; before you win it counts in net worth as what you have paid in, after
  as the instalments still to come. Domestic help keeps each person's pay,
  advances and what has been kept back from pay, bonuses and leave, with the
  balance either way, and brings in payments to their payee from the register.
  The gift register keeps gifts given and received at weddings and functions,
  summed by family so a return gift can be matched, and a transaction's page
  can record itself as a gift. Any of them can be private to whoever holds it.
- **A faster way through Review.** The review queue shows imported rows one
  card at a time, with an envelope box that completes as you type and large
  buttons that work on a phone. On a keyboard, `a` accepts, `e` picks the
  envelope, `t` makes it a transfer, `s` splits, `x` skips, `d` dismisses and
  `u` undoes. Filters narrow it by account, where the rows came from, payee,
  amount and date, and the filtered rows can be approved together after one
  confirmation that lists them and their total. One Undo takes a whole batch
  back.
- **A bank alert and its statement line become one.** When the statement for
  money an email or SMS alert already recorded arrives, Review offers the pair
  as one merge instead of a new row to approve twice. Merging keeps the
  envelope and notes you gave the alert and takes the statement's date and
  description. It is never done without you, and it can be undone in
  Activity. Undoing a dismissal in Activity now brings the row back too.
- **See what an import will do first.** A CSV or statement PDF is read and
  counted before anything is written: how many rows are new, which your rules
  would file, which match a transaction you have, which look like duplicates,
  which came in before and which could not be read, with the first rows.
  Nothing reaches Review or your ledger until you choose Import.

## 2.7.0 · 05-12-2026

[#43](https://github.com/flaxvin/Pathayam/pull/43)

- **Erasing the whole household needs proof it is you.** On a hosted plan it
  took one click and a tick from any open session, such as a computer left
  signed in. It now asks for your password, or, if you sign in with Google or
  your household's own sign-in, a sign-in in the last ten minutes. Every
  member still sees the request on every page and can cancel it for 48
  hours, and is emailed about it where the instance can send mail.
- **Erasing a member takes their unreviewed imports with them.** Lines they
  imported that were still waiting in Review, dismissed, or from an import
  they undid stayed after they were erased, with the bank's narration from
  their mailbox. They are now deleted, and their imports lose the file's
  name. Lines already approved are transactions and stay, as before. The
  privacy notice says so.
- **The hosted security log sees failed sign-ins and every download.** A
  wrong password and a locked account were only in the sign-in attempts
  table, which is cleared after seven days, and only the full exports were
  logged as exports. Both are now in the security log, kept a year: a failed
  sign-in or lockout with the address it came from and never the email typed,
  and every CSV (search results, net worth, the portfolio files, a loan's
  schedule) by its path.
- **Your devices names the browser.** Settings listed each signed-in device
  by its raw browser identification string; it now reads as, for example,
  "Chrome on Android".
- **A failed morning rate run is tried again at the next start.** The
  catch-up at start looked at the last run whatever its result, so a 04:00 run
  that failed was not retried until the next morning.
- **The demo's Refresh button says where its prices come from.** It said
  prices were fetched at midnight IST, but the demo starts again from its
  sample data whenever it wakes, so a visitor usually sees the prices of the
  day that data was made. It now says so.
- **The terms say what the tax estimate leaves out.** They still listed
  marginal relief on surcharge as not modelled, though the estimate now works
  it out; they now leave out only the case where capital gains alone take
  income over a surcharge threshold, as the tax screen says.
- **Settings on a hosted plan says who runs the server.** The statement
  password details and the Gmail access were described as "stored on your own
  server", and a hosted member was told to set `SECRETS_KEY` and restart,
  while the same instance's privacy notice says Flaxvin Technologies runs it.
  On a hosted instance Settings now says so, and asks the member to write to
  us rather than showing the operator's steps. A self-hosted install is
  unchanged.
- **The privacy policy lists the security log.** A hosted instance keeps a
  security log (sign-ins with their IP address, consents, exports, erasure
  requests, AI connections) for a year, as the DPDP Rules require; the in-app
  notice said so but the public policy did not. It now has a row for it.
- **On-demand instances are woken every hour.** Every scheduled job (the
  backup and its restore check, price and exchange-rate refreshes, and an
  erasure whose 48 hours are up) runs inside the app, so a machine stopped for
  being idle ran none of them, though the pricing page said scheduled work ran
  whether or not anyone was using the app. A scheduled workflow now asks each
  on-demand instance listed in `WAKE_URLS` for `/healthz` once an hour, and the
  pricing page says what happens: the work runs while the container is awake,
  and we wake it at least hourly. A start within six hours of a verified backup
  no longer takes another, so hourly wakes do not pile up copies.
- **Revalue refuses a rate no currency has.** A typed rate above 10,00,000
  is refused with a sentence; one that made the balance too large to hold
  was a server error. Editing a Revalue gain or loss with a bank amount is
  refused too: delete it and revalue again.
- **A CSV row dated before 1950 is listed, not imported.** "15/11/1900" was
  staged as a transaction from 1900; it is now an error row asking to check
  the year.
- **CAS and AIS figures are checked.** A deposit balance or NPS figure printed
  in brackets or with a minus in a CAS is listed as not read, not taken as a
  positive amount, and a figure too large to be a real amount in a CAS or an
  AIS is listed as not read rather than stored.
- **Two identical forwarded alerts are two rows.** A forwarded alert is told
  from another by what the bank signed, which now includes when it signed it.
  Two ₹100 debits with no reference, from a bank that signs neither the date
  nor the Message-ID, were one message to the import and the second was
  skipped as already imported. The same message forwarded twice is still one.
- **A wildly wrong exchange rate is not stored.** A rate fetched more than 20%
  away from the last one stored for that currency is refused: the old rate is
  kept and the morning run shows as failed on Health with the reason. A feed
  answering 100 times the rate used to re-value every foreign balance on Net
  worth. The first rate for a currency is always taken.
- **Kuwaiti, Bahraini and Omani statements import.** A CSV, PDF or budgeting
  app's export for an account in KWD, BHD or OMR is read with three decimals.
  Every row of a CSV ("-12.345") was refused as an amount with too many
  decimals, and a PDF statement was read to two decimals, so 12.345 was staged
  as 12.340.
- **Screen readers hear foreign amounts as written.** "$2,000" was read as
  "2000 US dollar" and KWD 500.250 as "500 Kuwaiti dinar and 250 thousandths".
  They are now "2,000 US dollars" and "500.250 Kuwaiti dinars".
- **A loan's name does not repeat itself.** A loan added from lender "Axis
  Car" with no nickname was named "Axis Car Car loan" everywhere, the import
  account list included; it is now "Axis Car loan".
- **An envelope that already holds its target no longer reads "Not funded".**
  Rent holding ₹73,000 against a ₹36,300 monthly target said "Not funded"
  because nothing had been assigned to it this month. It now reads "Covered by
  its balance".
- **No "13 years of spending" on day one.** A new household with one card
  spend read "more than 13 years of typical spending already assigned" and
  "about 443.8 months of typical spending" unassigned: one day's spending
  spread over 90. Until the ledger covers a month there is no typical
  spending to measure against, and the buffer and the hold suggestion wait.
- **A buyback with no lots is no longer counted twice in the tax estimate.**
  A buyback between 01-10-2024 and 31-03-2026 whose lots were not recorded
  had its whole proceeds added as dividend and its gain listed again as
  "unclassified". The proceeds are now the dividend once, and the cost is
  listed as a capital loss whose kind is unknown.
- **Cards splits what is due now from the next statement.** Before a
  statement was recorded, a card added with statement day 15 and due day 5
  read "₹15,450 · Due in 2 days", counting the ₹3,450 spent that morning,
  which bills on 15-12 and is due 05-01. With a statement day and due day set,
  Cards now says what was spent up to the last statement date and when it is
  due, and what was spent since and which statement it goes on.
- **A loan added part-way says where its lifetime figures start.** A ₹8 lakh
  car loan added owing ₹6.3 lakh read "0.0% of the principal is repaid" and
  "Interest paid ₹0", counting silently from the day it was added. The
  Lifetime section is now headed "since" that day, and the repaid share is
  the sanction less what is owed: about 21% (₹1,70,000 of ₹8,00,000).
- **"Worth noticing" compares like with like early in a month.** On the 3rd,
  three days of spending were set against whole months, so every envelope read
  "100% below its three-month average — ₹0 this month". The month so far is
  now set against the same days of the three months before, and against whole
  months once it is over.
- **FIRE judges the NPS exit rule on the balance at sixty.** An NPS of ₹5 lakh
  today was counted whole, because ₹5 lakh is under the ₹8 lakh line, though
  grown to sixty it is well past ₹12 lakh and only 80% of it can be taken as a
  lump sum. With your age given, Tier I is now grown to the unlock age at the
  return you assume, the rule picks its share from that, and the share is
  applied to today's Tier I. The NPS sentence on the page now reads as
  sentences, and the line no longer says "Tier I · Tier I".
- **The month close explains its two savings figures.** A close could say
  "You spent ₹37,960 more than came in" and, under net worth, "Money you
  actually saved ₹39,940". Both were right: the first is the budget's income
  against its spending, including household bills a member paid from their own
  account; the second is the cash of every shared account plus what was
  invested. A line under the net worth parts now gives the gap and its parts:
  spending paid from outside the budget, card balances paid down, and the rest.
- **A loan settlement says settlement.** Settling a loan wrote "instalment"
  on the bank line; it now says settlement, and a prepayment says prepayment.
- **The demo shows what is new.** The demo household now has a dollar and a
  dirham account (multi-currency is on for the demo), DBS savings available
  now beside a locked CPF, an NPS and an RD read from a CAS, a PPF and EPF at
  the government's rate, an SGB and a buyback, a billing-cycle change, a card
  EMI, a car loan added part-way, UPI Lite, an EPFO transfer, and one
  read-only AI connection. Seeded on any day, it writes nothing dated after
  that day, opens the month funded, and its prices and rates are this week's.
- **A savings account you only watch counts, at its rate.** A savings or
  current account kept as one you only keep an eye on was left out of FIRE
  altogether, and one in another currency was added to net worth as if its
  figure were rupees: S$42,000 counted as ₹42,000. FIRE now counts it as
  available now, and both pages carry a foreign one at the rate for the day.
- **Docker Compose passes every setting through.** compose.yaml did not list
  `LOCAL_LOGIN`, the `OIDC_*` settings, `AI_WRITE`, `HOSTED`, the grievance
  contact, `SECURITY_LOG_DAYS` or `ACME_DNS_PROVIDER`, so setting them in
  `.env` did nothing: a household without Google could not turn on passwords
  or its own sign-in provider, and one using a hosted `PLAN` preset could not
  switch the hosted privacy notice off.
- **A Bulgarian lev account gets its rate again.** Bulgaria took the euro on
  01-01-2026 and the ECB stopped publishing the lev, so the morning run failed
  for it every day and every entry needed a rate typed. The lev is now worked
  out from its fixed 1.95583 to the euro and that morning's euro rate.

## 2.6.1 · 03-12-2026

[#42](https://github.com/flaxvin/Pathayam/pull/42)

- **Guides and the website cover the new features.** A new part of the
  guides, *Money in other currencies*, walks through switching the module on,
  an account in another currency day to day, and transfers, revaluing and
  totals across budgets. New guides cover a billing cycle the bank moves and
  the interest-free period, UPI Lite and money from EPFO, NPS and deposits
  from a CAS, tax year 2026-27 with its new section numbers, gold bonds and
  buybacks, and privacy on a hosted plan. The financial-independence and
  deposit guides explain the NPS exit rules and the government's PPF and EPF
  rates. The features page, home page, roadmap, API guide and README say what
  shipped, and the module count reads twenty.
- **Rates for the Gulf currencies.** The ECB does not publish them, so an
  account in dirhams or riyals needed a rate typed on every entry, and net
  worth counted its balance at 1. The UAE dirham, the Saudi and Qatari riyals,
  the Bahraini dinar and the Omani rial are now priced each morning from their
  fixed US dollar pegs and that morning's dollar rate. The Kuwaiti dinar,
  pegged to a basket, comes from the community exchange-api's daily rates, with
  a second address if the first does not answer.
- **Exchange rates read as rates.** A foreign account's page showed its rate as
  the stored figure, such as 84.0714585203; it now reads 84.0715, as Settings
  already did, on the account's figures, each row and the Revalue field. The
  stored rate is unchanged.

## 2.6.0 · 03-12-2026

[#40](https://github.com/flaxvin/Pathayam/pull/40)

- **Tax year 2026-27, Sovereign Gold Bonds and buybacks.** The Tax page, the AI
  tool and the gains report now call the year from 01-04-2026 "Tax year
  2026-27", as the Income-tax Act, 2025 does, and keep "FY 2025-26 (AY
  2026-27)" for the year before. From TY 2026-27 each section shows its new
  number beside the old, such as "80C (s123)" and "87A (s156)", and Form 16 and
  26AS read "Form 130 (was Form 16)" and "Form 168 (was 26AS)"; every number was
  checked on the department's own pages, and the few that could not be are shown
  as before. A gold holding can be marked as a Sovereign Gold Bond bought at
  issue or on the exchange (migration 0081): only one bought at issue and
  redeemed at maturity is exempt, as Budget 2026 has it, and anything else is
  taxed as a listed security. A share's sale can be marked a buyback, and is
  taxed by its date: a capital gain from 01-04-2026, a dividend with the cost as
  a loss from 01-10-2024 to 31-03-2026. For FY 2025-26 the page adds a careful
  one-line hint when ITR-1 may fit.
- **A PPF or EPF can follow the government's rate.** Leave the rate empty on a
  PPF or EPF and each month earns the rate published for it: quarter by
  quarter for the PPF, year by year for the EPF, from a dated table of the
  small-savings and EPF rates (October 2023 to December 2026, each entry
  naming the order it was read from). A new rate no longer re-prices the past.
  Months the table does not cover use the last known rate, and the account
  page says which months are assumed, and when the table needs its next
  quarter. A rate typed in works exactly as before, and every existing deposit
  keeps its own rate. The rate field lists this quarter's post-office rates.
  Migration 0083 adds `deposit_terms.rate_source`. How to add a quarter is in
  docs/operations.md.
- **Money from EPFO is a transfer out of your EPF.** A bank credit that says
  EPFO or EPF WITHDRAWAL waits in Review as a proposed transfer from your EPF
  account, with the reason, instead of counting as income. It is proposed only
  when there is exactly one EPF account, and never approved on its own.
- **SafeGold says what digital gold is.** A short note on the SafeGold import
  and holding: SEBI said on 08-11-2025 that digital gold is not regulated by
  SEBI, and gold ETFs and Electronic Gold Receipts are. The add-holding form
  says how to track a gold ETF (priced from the exchanges' files) and an EGR
  (a commodity, priced by hand).
- **Cards: billing-cycle changes, the interest-free period, UPI Lite and UPI
  credit lines.** A card's billing cycle can be changed from a date on the
  card's page (*Billing cycle*), as RBI's 2025 card Directions let every
  cardholder do at least once: charges before the date keep the cycle they
  billed in, and the cashflow projection pays them by it. The account edit
  form's statement day stays a correction for a day entered wrong. Migration
  0084 adds `card_cycle_changes`. When a card's last statement is still unpaid
  after its due date, Cards and the digest say that new purchases may attract
  interest from the date of purchase, because the interest-free period is
  suspended while a previous bill is outstanding; before the due date they say
  so when the payment envelope holds less than what is left. An imported UPI
  Lite top-up is offered as a transfer to your UPI Lite wallet account, and
  Review suggests adding one when there is none. A UPI payment made from a
  credit line is recorded on a `credit` account, as it always could be; the
  docs now say so.
- **A CAS brings in your NPS, and is ready for bank deposits.** The NPS
  section of a depository CAS is read: each PRAN becomes one retirement
  balance holding all its schemes, in Tier I and Tier II, valued as on the
  statement's date, and the next statement updates the same account. Bank
  deposits, which the CAS is due to carry from January 2027, are matched by
  bank and last four digits against every account already here, so nothing is
  counted twice in net worth; a fixed or recurring deposit not tracked yet is
  added. No sample of the new layout exists yet, so anything the import cannot
  read with confidence is listed on the review as not read, with the reason,
  rather than guessed. A statement with only NPS and deposits no longer needs
  an investment account. Migration 0082.
- **FIRE follows the NPS exit rules.** It used to count the whole NPS at
  sixty. Tier II now counts as available now, and of Tier I only the lump-sum
  share counts: up to 80% (60% for a government employee), all of it up to
  ₹8 lakh. The share that buys a pension is listed as not counted, and the
  page explains the change.
- **Hosted instances meet the DPDP Rules, 2025.** With `HOSTED` (on by itself
  for a hosted `PLAN`), each member reads and accepts a plain privacy notice
  before anything else, and again when it changes. Gmail and AI apps ask for
  their own consent, and Settings → Your privacy takes each one back with one
  button. A member can ask to be erased, or ask for the whole household to be,
  with 48 hours to cancel; the ledger stays whole and a restore does not bring
  anyone back. Sign-ins, consents, exports, erasures and AI connections go to a
  security log kept a year (`SECURITY_LOG_DAYS`), and the grievance contact is
  `GRIEVANCE_NAME` and `GRIEVANCE_EMAIL`. docs/operations.md has the processors
  and a breach runbook. Self-hosted installs are unchanged.

## 2.5.0 · 03-12-2026

[#41](https://github.com/flaxvin/Pathayam/pull/41)

- **Cookie disclosure.** The privacy policy and terms now say that Cloudflare's
  bot detection, which is on for the website and demo, may set the
  `cf_clearance` security cookie. It is not used for analytics, and Pathayam
  never reads it.
- **Totals across budgets in one currency.** With multi-currency on, the
  Overview shows a budget's own figures in its currency and net worth in rupees,
  with the rate and its date. Net worth, Allocation and the AI connector's
  spending and cashflow totals add budgets in different currencies up at
  today's rate and name the rates, marking a stale one and counting a missing
  one at 1, as net worth always has. Spending insights are written in each
  envelope's own currency.
- **An account's currency can be changed while it is empty.** With
  multi-currency on, the account's page offers it until the first transaction,
  opening balance, schedule, statement or imported row goes in, and says why
  once it can't. The server refuses it too, and the change can be undone.
- **No advance-tax instalments for seniors.** When the date of birth in
  Settings makes you 60 or over in the year, the Tax page no longer lists four
  instalments and what you are "short" of each. It says, in one sentence, that
  a resident senior citizen with no business income pays no advance tax.
- **Senior citizens' slabs under the old regime.** With a date of birth saved
  in Settings, the old regime's estimate uses the table for 60 to 79 (nothing
  on the first ₹3,00,000) or for 80 and over (nothing on the first ₹5,00,000),
  and the card says which one it used. A 61-year-old with ₹8,00,000 taxable is
  now shown ₹72,800 rather than ₹75,400, and the lower regime is chosen on the
  right figures.
- **A quote mark inside a CSV narration no longer swallows rows.** A
  narration such as `12" PIZZA` opened a quoted field mid-cell, and a later
  quoted cell such as `"CAFE, KOCHI"` closed it, so every row in between was
  imported as one long narration without a word. Each row now stays its own.
- **pathayam.app shows a preview when shared.** Every page has a title that
  names it ("Pricing · Pathayam"), a canonical address, and Open Graph and
  Twitter card tags with one preview image, so a link pasted into a chat or
  Product Hunt shows a card instead of a bare address.
- **The terms say how to cancel.** They said to cancel from within the app,
  which has no billing screen. Cancelling a hosted plan is done by writing to
  support@pathayam.app.
- **Annual plans save at least four months, as the pricing page says.** Four
  annual prices sat a few rupees above eight months at the monthly price, so
  "4+ months free" was not quite true. Solo on demand is now ₹1,989 a year,
  Household ₹3,989 on demand and ₹5,429 always on, and Power ₹8,789 on
  demand. The terms said annual was charged at ten months' price, which
  matched no plan; they now say what the pricing page does.
- **Fixes from the 1 December review.** Settings no longer lists a device
  whose session has already run out; it used to stay there until the nightly
  tidy-up, a day or two later. The forwarding receiver ends a message only at
  `<CR><LF>.<CR><LF>`; a dot line beside a bare line feed stays part of the
  message, so it cannot be used to tuck a second message in behind the first.
  A protected PDF that was edited after it was made (a part saved again under
  a new generation number) now opens cleanly instead of reading as noise. An
  AES-256 statement whose bank gave you the owner password opens with it, as
  older kinds of protected statement already did, rather than saying the
  password is wrong. Settings names the Gmail mailbox you actually connected,
  even when you picked a different Google account from your sign-in one on
  Google's consent screen. A forwarded bank alert that arrives a second time
  under a new Message-ID is skipped as already imported, instead of waiting in
  Review as a possible duplicate. A rule pattern that turns out slow can no
  longer hold up an import: patterns now run on a time budget for each row and
  each import, a slow one is left out for the rest of that import, and the
  import says how many rows went to Review without it.
- **The demo keeps up with the calendar.** The public demo restored the
  database baked into it at its last deploy, so a month later it opened on an
  empty month with a negative Ready to Assign and the previous month asking to
  be closed. On the first start in a new month it now seeds itself again and
  keeps that copy for the rest of the month.
- **Spending from another member's private account adds up.** When a member
  pays for the household from their own private account and files it to a
  household envelope, the budget counted it but Explain, Reports, Query and the
  Overview's "Spent this month" did not, so Personal read ₹6,010 spent on the
  budget and ₹2,400 everywhere else. Each now shows one unnamed line per source,
  such as "₹3,610 spent from another member's private account", with no payee,
  account or day, so the figures reconcile and the account stays private.
- **No XIRR on a portfolio under a year old.** A portfolio four days old
  showed "XIRR -85.13%" for a dip of 1.5%, because XIRR stretches a few days'
  movement into a year's. Until the money has been in for a year, Portfolio and
  each holding show the return since the first purchase instead, and XIRR takes
  over from the anniversary.
- **Smaller fixes from the 01-12 review.** An account saved without a name
  now says "Give the account a name." rather than naming the form field. One
  transaction above ₹100 crore, on Add, the edit form or a transfer, is
  refused as the slip it almost certainly is, rather than filed and shown as
  an envelope over by lakhs of crores.
  "Private to me" on a new loan, asset, family arrangement or policy, with
  "Whose is it" left at jointly, makes it yours instead of asking "Private to
  whom?".
  A transfer's bank charge starts on "Choose…" for its envelope instead of
  the first one in the list, so an ATM fee no longer lands in Rent.
  A fund chosen from the scheme search is classed equity or debt from AMFI's
  scheme category, so the Tax page's harvest card counts it straight away;
  hybrid and index funds still wait to be classified.
  Review no longer offers a bank's ATM withdrawal as the twin of a transfer
  you typed to a deposit, and a transfer it does offer is named as one.
- **A large household's data reads without holding up the server.** The
  analysis snapshot (the AI connection's snapshot and
  `/export/analysis.json`) worked out each budget's whole history again for
  every month it covered. It now works it out once per budget and reads each
  month from that, with the same figures as before: on a synthetic household of
  55,000 transactions a 36-month snapshot fell from about 13.5 s to 7 s, and
  13 months of the budget grid inside it from 3.1 s to 0.7 s. Every page also
  works out the month's budget once per visit, where the sidebar's review count
  used to work it out a second time: the budget page fell from about 1.0 s to
  0.5 s on the same household, and Add, Reports and Cards by a third.
  Migration 0078 adds two indexes, so a card EMI instalment and an investment
  purchase are found from their transaction without reading every one: five
  years of the spending average fell from 266 ms to 174 ms. Your own data
  download (`/export.json`) is now written out a row at a time instead of being
  built as one long piece of text first. The file is the same, byte for byte,
  and the server needs about 200 MB less to send a 65 MB export. The
  Categories page no longer lists every envelope inside each envelope's row
  for merging; **Merge…** opens a page with the one list instead. With 158
  envelopes the page was 2 MB, and is now about 630 KB.
- **Accounts and budgets in other currencies (off unless switched on).** With
  `FEATURE_MULTI_CURRENCY` on, each budget has a currency, picked when it is
  opened, and an account can be in a different one from its budget: a dollar
  salary account in a rupee budget, say. Each of its transactions keeps the
  bank's figure, the rate on its date and the budget's figure, and the budget's
  figure never moves afterwards. The account shows the bank's balance with the
  budget's beside it and is reconciled in its own currency. **Revalue** brings
  an exchange-rate gain or loss into Ready to Assign when you choose; until then
  net worth shows it on a line of its own. Transfers between currencies take
  both amounts. Statements are imported in the account's currency, and the AI
  tools, analysis.json and the CSV download say which currency each figure is
  in. Yen are whole and the Gulf dinars have three decimals. With the module
  off, nothing you see changes. Migrations 0079 and 0080.
- **Exchange rates every morning.** Rates for every currency in use are fetched
  at 04:00 IST, one request at a time with retries, and caught up a minute after
  start if the server was off at four. Foreign holdings get them whether or not
  multi-currency is on; a household with nothing foreign makes no request.

## 2.4.0 · 03-12-2026

[#39](https://github.com/flaxvin/Pathayam/pull/39)

- **Refused now (inside 2.x, decided with 2.0.0):** a `BACKUP_DIR` that is, or sits above, the folder holding the database stops the app at start-up; one import takes at most 20,000 rows (2,000 on the demo) and a larger one is a 422 with nothing staged.
- **Refunds are not spending, and not income.** A refund filed to an envelope
  takes back that envelope's spending in its month (never below nothing), on
  Reports' "Income and spending" and the Overview's "Spent this month" and
  runway, as FIRE and the buffer already did. ₹50,000 bought on a card and
  refunded to it showed ₹50,000 spent; a refund into the bank was counted as
  income. The month close counts them the same way: a card refund was
  "came in", which overstated income and the savings rate.
- **Investing is not spending, everywhere.** Units bought through the
  portfolio and filed to an envelope were left out of FIRE and the buffer but
  counted as spending on Reports, the Overview (and its runway) and the month
  close. ₹1,00,000 in, ₹30,000 of groceries and a ₹50,000 SIP now reads Out
  ₹30,000 and net saved ₹70,000, and the runway is measured on ₹30,000 a month.
- **A very long import no longer takes Review down.** One import brings in at
  most 20,000 rows (2,000 on the demo); a longer file is turned away before
  anything is added, with the limit and a suggestion to split it by date
  range. Review shows imported rows 200 at a time with previous and next
  links, and approving or dismissing a row returns to the same page. A
  98,000-row CSV had held the server for about 9 s and made a 257 MB Review
  page for every member.

## 2.3.1 · 02-12-2026

[#38](https://github.com/flaxvin/Pathayam/pull/38)

- **Faster pages on a long history.** Every page counts what needs review
  for the sidebar, and three of the queries behind it read far more of the
  ledger than they needed: the payments made to each card, the claim raised by
  paying another budget's card, and the spending average's check for
  investment purchases and card EMI instalments. On a synthetic household of
  55,000 transactions the Overview fell from about 1.7 s to 0.6 s and an
  ordinary page from 250 ms to 150 ms. Nothing shown changes.

## 2.3.0 · 26-11-2026

[#35](https://github.com/flaxvin/Pathayam/pull/35)

- **Fixes from a weekly review (#35).** The evening price refresh runs again:
  the midnight run had marked each day done at 00:00, so funds (after 23:00
  IST) and shares (after 18:00) waited for the next midnight. A CSV whose
  amount or date cell is a long run of spaces, a YNAB or Actual export with
  such an amount, and a forwarded mail of many blank lines no longer hold up
  the server. A payee rule pattern of repeated choices or exact repeats is
  refused when saved. The AI connector's tax estimate and analysis.json list
  80TTA/80TTB and employer NPS, so their breakdown adds up to the Tax page's
  taxable income. Review's duplicate note reads "₹2,340.50 by hand on
  25-11-2026"; an envelope's *Explain this number* gives the envelope's share
  of a split row; Portfolio shows XIRR 0.00% rather than -0.00%.

## 2.2.3 · 26-11-2026

[#37](https://github.com/flaxvin/Pathayam/pull/37)

- **A new website (#37).** pathayam.app has one shared design across every
  page. The guides, the API reference and the legal pages keep their content.

## 2.2.2 · 25-11-2026

[#36](https://github.com/flaxvin/Pathayam/pull/36)

- **Demo back on demand** after launch week.

## 2.2.1 · 21-11-2026

[#34](https://github.com/flaxvin/Pathayam/pull/34)

- **Website, guides and README** cover the 18-11 pass and decisions 1 to 6.

## 2.2.0 · 21-11-2026

[#33](https://github.com/flaxvin/Pathayam/pull/33)

- **The tax estimate treats AIS income as the Act does (#33).** With an AIS
  imported for the year, the saved gross income is split into salary (at least
  the AIS's salary, and anything typed above the AIS's figures) and the AIS's
  interest and dividends. The standard deduction is capped at that salary, so
  interest and dividends no longer get it: an interest-only ₹12,50,000 in
  2026-27 was shown ₹0 under the new regime and is now ₹52,000. Under the old
  regime, 80TTB (deposit interest, up to ₹50,000) is taken when the date of
  birth saved in Settings makes the member 60 or over in the year, and 80TTA
  (savings interest, up to ₹10,000) otherwise; the page says when no date of
  birth is saved. The new regime allows neither. Nothing new is stored. A
  member who also typed 80TTA into "Other deductions" should take it out.
- **Reports count card spending (#33).** "Income and spending" now measures
  Out as envelope spending, the same figure as the Overview's "Spent this
  month": a card purchase counts on the day it was made and paying the card
  is not counted again, so Net saved is no longer overstated. In is
  unchanged, and the card says what each line counts.
- **A card EMI's processing fee counts in its cost (#33).** The fee and its
  GST, still charged to the card, are also recorded against the plan as a
  charge, so the plan's "Total cost of borrowing" matches what the conversion
  said (₹3,234.82 on a ₹36,000, nine-month plan at 16% with a ₹299 fee, where
  it showed ₹2,882). Outstanding, net worth and spending are unchanged.
  Plans converted earlier keep their old total. No migration.
- **Prices every night, and a calmer Refresh button (#33).** Every instance,
  the demo included, refreshes every held price at 00:00 IST, within the same
  daily limits as any other refresh, and fetches nothing with
  `FEATURE_ASSETS` off. *Refresh prices* fetches at most once every five
  minutes per household, a limit that holds across a restart; a press sooner
  says when prices were last refreshed. On the demo the button fetches nothing
  and shows the prices the scheduled runs fetched. A share whose symbol the
  exchanges now list under a new ISIN, usually after a split, is no longer
  priced at the post-split close against pre-split units: its holding page
  asks for the units to be checked and the new ISIN put in.
- **"Back up now" waits ten minutes (#33).** A press within ten minutes of the
  newest backup takes no new copy and says when the last one was taken and
  when another can be, so repeated presses neither push out earlier days
  (self-host) nor pile up copies (hosted plans).

## 2.1.4 · 21-11-2026

[#32](https://github.com/flaxvin/Pathayam/pull/32)

- **Fixes from a fresh review (#32).** A payee rule pattern built from many
  optional or bounded repeats (`\w{0,20}` eight times) is refused when saved,
  instead of stalling every import. A CSV with one very long narration no
  longer holds up the server, and neither does an AIS, CAS or SafeGold PDF
  with a long run of spaces. A share with an ISIN is looked up by ISIN on
  every exchange before any is asked for its symbol, so a BSE-only share whose
  ticker is another company's on NSE is no longer priced as that company. A
  loan with nothing drawn yet no longer says it is paid off. Prices such as
  ₹1,108.60 show two decimals rather than four. The AI connector's tax
  estimate leaves out the tax-free gains list when `FEATURE_ASSETS` is off,
  as the Tax page does.

## 2.1.3 · 21-11-2026

[#30](https://github.com/flaxvin/Pathayam/pull/30)

- **No test counts.** The README, website, changelog and docs no longer state a number of tests.

## 2.1.2 · 17-11-2026

[#31](https://github.com/flaxvin/Pathayam/pull/31)

- **Demo always on for launch week.** `min_machines_running = 1` on the demo.

## 2.1.1 · 15-11-2026

[#29](https://github.com/flaxvin/Pathayam/pull/29)

- **Website, guides and demo for #27 and #28.** Three new guides (AIS, tax-free gains, keyless share prices), and the demo household gets an invented AIS.

## 2.1.0 · 14-11-2026

[#28](https://github.com/flaxvin/Pathayam/pull/28)

- **Tax-free long-term gains left this year.** The Tax page shows, for the
  year in progress, how much of the ₹1,25,000 s112A exemption the member has
  used on long-term listed equity, what is left, and the days to 31 March; and
  for each listed equity holding of their own, the lots already long-term at
  the latest stored price and how many units could be sold, oldest lots first,
  without crossing what is left. Unlisted shares, hybrid funds, international
  holdings and anything without a price are listed as left out, never
  suggested. Portfolio links to it, and the AI connector's `tax_estimate`
  carries it as `ltcg_harvest`. No migration.
- **The tax estimate reads your Annual Information Statement.** On the Tax
  page, upload your own AIS PDF (it opens with your saved PAN and date of
  birth): TDS by deductor, salary, interest from savings and deposits,
  dividends and securities sold are read and shown, with the sales set beside
  what the app recorded. "Use these figures" raises the form's TDS and gross
  income to the AIS's, never lowers them, and saves nothing until you do. Only
  the figures are kept, never the file, and only for you. JSON and CSV
  downloads are not read; the PDF reader is checked against real
  statements for 2024-25 to 2026-27 (the Income-tax Act, 2025's codes and
  "Tax Year" heading included), and anything not recognised is listed as not read, TCS lines among them: tax collected at
  source is never counted as TDS. Refused on the demo. Migration 0077. See
  [docs/limitations.md](docs/limitations.md#tax).
- **Indian shares and ETFs priced without a key.** A rupee share or ETF given
  its ISIN or its NSE symbol or BSE scrip code (new fields on the add form, and
  a "Where its price comes from" card on its holding page,
  `POST /portfolio/instrument/:id/identifier`) is priced each evening from the
  exchanges' public end-of-day files (bhavcopy): NSE's first, BSE's when NSE
  does not list it, dated by the trading day in the file. One download per
  exchange per day serves every holding, nothing about the holding is sent,
  and each exchange is asked at most twelve times a day by one running server
  (the count is kept in memory and starts again on a restart). Alpha Vantage, when
  configured, remains for foreign shares and as the fallback for an instrument
  set up for it. The equity refresh now runs after 18:00 IST, once the files
  are out. New: `BHAVCOPY_PRICES` (default `true`). No migration.

## 2.0.0 · 14-11-2026

[#27](https://github.com/flaxvin/Pathayam/pull/27)

- **Breaking: `POST /move` refuses to take an envelope below zero** unless the request also sends the "Allow it to go below zero" box (`allow_below_zero=1`). A client that moved more than an envelope held now gets a refusal instead of an overdrawn envelope. This is why the major version changes.
- **A top-down pass through the app (#27).** 31 fixes from a review of every
  screen, and ten decisions taken with it. A private loan's payment envelope
  lives in its holder's own budget (moved by `setLoanVisibility`, and at
  startup for loans already private). Statement, CAS, SafeGold and AIS PDFs are
  read in a worker thread with a 10-second deadline and a 256 MB heap, one at a
  time; a second upload is told to try again, and on the demo waits its turn,
  at most five per address. A private payee nobody uses any more is no longer
  listed to other members (migration 0076). A "matches a pattern" rule that
  could backtrack for minutes is refused when saved. Reconciling a card or loan
  asks how much the statement says you owe; a move larger than an envelope
  holds is refused unless "Allow it to go below zero" is ticked; payments clear
  a card's opening balance first; a goal's monthly figure starts from what was
  saved at the start of the month; the FIRE target waits for 30 days of
  history; the tax page names the accounts its starting gross was summed from.
  The demo household now carries an AIS, a tax-free gains suggestion,
  exchange-priced holdings and a private loan.

## 1.7.0 · 12-11-2026

[#26](https://github.com/flaxvin/Pathayam/pull/26)

- **Let's Encrypt, renewed on its own.** The mail receiver gets a certificate
  for `MX_TLS_ACME_DOMAIN` and offers `STARTTLS` with it, so forwarded bank mail
  no longer crosses the internet in clear. A self-hosted app facing the
  internet without a proxy can do the same for HTTPS with `TLS_ACME_DOMAIN`
  (off by default; the hosted apps are unchanged). The domain is proved with a
  DNS record made through Cloudflare (`CLOUDFLARE_API_TOKEN`); the certificate
  is checked every 12 hours, renewed with 30 days left, and swapped in without
  a restart. New: `MX_TLS_ACME_DOMAIN`, `TLS_ACME_DOMAIN`, `HTTPS_PORT`,
  `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID`, `ACME_EMAIL`,
  `ACME_DIRECTORY`, `ACME_DIR`. See [docs/forwarding.md](docs/forwarding.md#tls-for-the-receiver)
  and [docs/operations.md](docs/operations.md#https-without-a-proxy).
- **The mail receiver keeps to its means.** It asks the app whether an address
  is in use before taking any data (`POST /inbound/check`, signed with
  `INBOUND_SECRET`), holds at most 96 MiB of mail across all sessions, takes 20
  sessions at once and 3 from one address, and ends any session after ten
  minutes; a sender over a limit is told to retry later. The app refuses an
  unsigned hand-off before reading its body and reads four at once. New:
  `MX_MEMORY_BYTES`, `MX_MAX_CONNECTIONS`, `MX_MAX_CONNECTIONS_PER_IP`,
  `MX_SESSION_SECONDS`, `MX_PROXY_PROTOCOL`, `MX_CHECK_RECIPIENTS`.

## 1.6.1 · 08-11-2026

[#25](https://github.com/flaxvin/Pathayam/pull/25)

- **Encryption at rest, described accurately.** The privacy page and docs say the hosted volume is encrypted at rest and what the audit log records.

## 1.6.0 · 08-11-2026

[#23](https://github.com/flaxvin/Pathayam/pull/23)

- **Forwarding address.** Each member can have an address
  (`<route>.<token>@INBOUND_DOMAIN`) to forward bank mail to with a filter;
  alerts and statements land in Review as they arrive, through the Gmail
  import's own path. Only known bank senders with a valid DKIM signature are
  read; locked statements wait, sealed, for a password; everything forwarded
  is purged at 90 days. A receive-only SMTP server with no dependencies
  (`src/mx`, `fly.mx.toml`, compose profile `mail`) hands each message over
  signed with `INBOUND_SECRET`. New: `FEATURE_FORWARDING` (on for selfhost, off
  in the hosted presets), `INBOUND_DOMAIN`, `INBOUND_ROUTE`, `INBOUND_SECRET`,
  migration 0074. See [docs/forwarding.md](docs/forwarding.md).

## 1.5.1 · 08-11-2026

[#24](https://github.com/flaxvin/Pathayam/pull/24), [#21](https://github.com/flaxvin/Pathayam/pull/21)

- **A professional company voice.** The website, README and docs are rewritten in one voice, and Pathayam is presented as a product of Flaxvin Technologies. Includes #21: the README names the licence and links the demo.

## 1.5.0 · 08-11-2026

[#22](https://github.com/flaxvin/Pathayam/pull/22)

- **Gmail on every plan.** A member or the household can bring their own Google OAuth client (Settings → Gmail), sealed with the new optional `SECRETS_KEY`. New: `FEATURE_GMAIL_BYO`, migration 0073.

## 1.4.0 · 08-11-2026

[#20](https://github.com/flaxvin/Pathayam/pull/20)

- **AI connections can make changes the member allows.** `AI_WRITE` (`off` by default, `standard`, `full`) and a per-connection "Allow changes" opt-in let an AI file, split and memo transactions, and suggest new ones in Review. Every change is traced with source `ai` and can be undone for the day.

## 1.3.1 · 08-11-2026

[#19](https://github.com/flaxvin/Pathayam/pull/19)

- **Pricing page.** Customised plans are available on request.

## 1.3.0 · 07-11-2026

[#17](https://github.com/flaxvin/Pathayam/pull/17)

- **Plans and modules.** `PLAN` (selfhost, solo, household, power) picks a preset; 18 `FEATURE_*` flags, `MAX_MEMBERS` and `BACKUP_RETENTION_DAYS` override it. A module that is off answers 404 and nothing links to it. With nothing set, nothing changes.

## 1.2.1 · 07-11-2026

[#18](https://github.com/flaxvin/Pathayam/pull/18)

- **Website covers Connect an AI.** API reference, a new guide, features, privacy and terms pages, and the in-app privacy page describe AI connections.

## 1.2.0 · 07-11-2026

[#15](https://github.com/flaxvin/Pathayam/pull/15)

- **Connect an AI.** A read-only MCP server at `POST /mcp`, OAuth 2.1 sign-in for Claude, ChatGPT and Gemini, masking of account numbers, UPI IDs and PAN per connection, an access log, the Connect an AI page at `/tokens/ai`, and `GET /export/analysis.json`. Migrations 0070 and 0071. New: `FEATURE_AI`.

## 1.1.1 · 07-11-2026

[#16](https://github.com/flaxvin/Pathayam/pull/16)

- **Test fix.** A card-digits check that failed whenever a page happened to contain the same two characters no longer blocks the deploy.

## 1.1.0 · 07-11-2026

[#14](https://github.com/flaxvin/Pathayam/pull/14)

- **Weekly pass of 04-11-2026, and real-statement readers.** 19 fixes and 24 recommended changes: refunds and employer NPS under 80CCD(2) in the tax estimate, unlisted shares taxed under s112, card EMI and loan statement readers, a SafeGold reader, and card statements that ask for the card's last digits.

## 1.0.1 · 29-10-2026

[#13](https://github.com/flaxvin/Pathayam/pull/13)

- **Fresh-eyes fixes.** 17 fixes across security, imports, the engine and the UI: the DNS-rebinding Host check now applies to bearer requests, one member can no longer make another's account private, a card refund printed `Cr` imports as a refund, and Gmail fetches after a long gap read the whole gap.

## 1.0.0 · 24-10-2026

First production release. Everything built since 19-09-2026, in one version.

- **Budgeting.** Zero-based envelope budgeting with rollover, two household-wide
  overspend models, targets, month closes, and credit-card payment envelopes
  that report how much of a card balance no envelope funds.
- **Money in.** CSV, YNAB and Actual Budget import; statement PDFs from twelve
  banks with derived passwords; Gmail statement and alert import; UPI narration
  parsing; duplicate detection and rules. Offline entry from the Add form.
- **Loans and assets.** Reducing-balance and flat loans, rate changes,
  prepayment comparison, EMI conversion with GST on interest; lending; FD, RD,
  PPF and EPF that value themselves; insurance; CAS portfolio import, listed
  bonds, foreign holdings; net worth; realised gains and tax by financial year;
  a financial-independence projection.
- **Household.** Per-member visibility, password, OpenID Connect or Google
  sign-in, one-time password links for members without a password, access
  tokens, printing.
- **Operations.** Server-only, SQLite, no runtime dependencies, 67 migrations,
  backups with restore verification, `/healthz`, Docker and Fly.io deploys.
  `/healthz` and the Health screen now report the version from one constant.
- **Verification.** The test suite includes the accounting identity and the
  cache-against-ledger check over a 36-month household simulation.

Merged into this release: #1-#3 (engine, security, loan, import and UI fix
rounds), #5 (74 fixes from a top-down debug and UI pass), #6 (deposits,
offline entry, tax from the ledger, insurance, printing, YNAB/Actual import),
#7 (Gmail import fixes), #8 (net worth and foreign holdings), #9 (password
links), #10 (EMI GST, FY 2024-25 gains, listed bonds, net worth parts, Gmail
card digits), #11 (docs, website and API reference).

Known constraints are listed in [docs/limitations.md](docs/limitations.md).
