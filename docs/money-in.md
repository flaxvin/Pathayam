# Import

Every source terminates in the same review queue. Nothing reaches the ledger
without passing through it, with two exceptions decided at import time: a row
an auto-approve rule files (see Rules), and a `strong` duplicate that marks a
ledger row cleared (see Duplicate detection). An uploaded CSV or PDF shows both
in its preview before either happens.

```
CSV ┐
PDF ┼→ parse → duplicate check → rules → staged_transactions → approve → ledger
Gmail ┘                                                       → merge
                                                              → reject
```

Each row keeps what the source actually wrote (`raw_date`, `raw_amount`,
`raw_narration`) from staging through approval, and a merge copies them onto
the transaction it merges into where that transaction has none. Raw is the
text as printed (`03/08/26`, `1,450.50 Dr`, `INR 600.00`,
`28-08-26, 00:01:28 IST`), never the parsed date or the signed rupees. An alert
dated only by the message's received date has no raw date, and stores NULL.

## How much one import takes

One import stages at most 20,000 rows (2,000 with `DEMO_MODE`), counting rows
that could not be read. A larger file is refused before anything is staged,
with the limit and a suggestion to split it by date range, shown on the Import
form (as JSON `error` with a 422 to a caller that asked for JSON). The check is in
`ingest()`, so CSV, PDF, the mapping step and Gmail share it; a YNAB or Actual
export is held to it over the whole file, not per account. The Import screen
states the limit.

Review shows imported rows 200 at a time (`/review?page=N`), with previous and
next links. The counts and the badge are the whole queue. Every Approve,
Dismiss and Merge acts on its own row, and returns to the page it was on. The
review queue (below) pages the same way, and a batch approval there takes at
most 200 rows per confirmation.

## Preview before importing

A CSV pasted or chosen on `/import`, a statement PDF, and a file whose columns
were just named on the mapping screen are not imported when the form is sent.
The forms send `preview=1`; the route reads the file, checks the row limit, and
keeps the parsed rows in `import_previews` (migration 0092) for the member who
uploaded it, then shows `/import/preview/:id`:

- counts: new rows to review, rows an auto-approve rule would file, rows to
  merge with what you have (split into those the bank's reference ties to a
  ledger row, which are marked cleared, and those offered as a merge in
  Review), possible duplicates, rows already imported or dismissed, rows a
  rule ignores, and rows that could not be read;
- the first 10 rows, each with what importing will do to it, and the first
  unreadable rows with their reasons;
- "Import these rows" and "Discard the file".

The counts come from running `ingest()` itself inside a transaction that is
then rolled back (`dryRunIngest` in `src/import/preview.ts`), so they are
exactly what confirming does, worked out again each time the page is opened.
While the preview waits, nothing of the file is in `import_batches`,
`staged_transactions`, `transactions` or the event log. Confirming runs the
import, saves a column mapping that was guessed or named (deferred until now),
and deletes the preview. Discarding deletes it. A preview left alone is deleted
after 24 hours. Review lists the member's waiting previews at the top
("Waiting for your go-ahead"). A preview is never shown to another member,
exported or counted by backup, and is erased with its member.

What does not preview: rows fetched from Gmail (alerts and statement PDFs),
forwarded mail, and a YNAB or Actual Budget export, which has its own account
step before it imports. Those are staged straight away as before. A `POST
/import` without `preview=1` (a script, an older page) also imports at once.

## CSV

`POST /import` with a pasted or uploaded delimited file.

A chosen file (`csv_file`) is used instead of anything pasted. It is read as
UTF-8, or as UTF-16 by its byte-order mark (or, without one, by its zero
bytes). Bytes that are not UTF-8, as in an old Windows-1252 export, are
replaced with `�` and the file still imports; a note says so on the mapping
screen, on the check page and after importing.

A chosen file that cannot be a CSV is refused on the Import form, before the
mapping screen, with the account, the pasted text and the file name left as
they were (`whyNotCsv` in `src/import/csv.ts`):

- an empty file (0 bytes), or one with nothing but spaces in it;
- a PDF, which belongs under "A statement PDF" on the same page;
- a spreadsheet workbook (`.xlsx`, `.xls`, `.ods`), which needs saving as CSV;
- a zip file or a picture;
- any other file that is not text, told by its control characters.

An empty file is refused even when text was also pasted, because the file is
what the form says it will use.

1. The delimiter is detected.
2. `guessMapping` proposes which column is date, narration, debit, credit,
   balance and reference, and which row is the header. Where a file has both a
   transaction date and a value date, the transaction date is taken; a value
   date only when it is the only date column.
3. The mapping is confirmed on `/import/map` and may be saved as a profile.
4. A saved profile is matched on subsequent imports by header signature.

Both layouts are supported: a single signed amount column, or separate debit and
credit columns. With separate columns exactly one may carry money; the other is
empty, `0.00` or a dash. A row with money in both, an unreadable figure in
either, or zero in both is an error row naming which of those it is. It is never
read as whichever column happens to win.

A third layout is an unsigned amount with a column beside it saying `Dr` / `Cr`
(or `Debit` / `Credit`). The guess finds that column by what it holds (only
those words) and uses the one nearest after the amount, so a second `Dr / Cr`
column describing the balance is left alone; an amount column with its own
signs or markers is never given one. A row whose indicator says neither is an
error row. The mapping screen can name the column too.

In a single amount column, a bare figure is money in, unless the file marks
some figures as money in (`Cr`, a leading `+`) and none as money out. That is a
card's CSV: payments and refunds say `Cr`, purchases are left bare, so there a
bare figure is a purchase, the same as on a card's PDF.

### Reading an amount

CSV cells, PDF figures and alert amounts are read by the same rules
(`parseAmount` in `src/core/money.ts`, in its `statement` context):

- `Dr` and `Cr` are the bank's markers, attached or spaced, any case, with or
  without a dot: `1,200.00Cr` is a ₹1,200 credit, `1200DR` a ₹1,200 debit.
- A bank never writes shorthand, so `L`, `K` and crore are not read in a file:
  `1.2L` in a CSV is an error row.
- Grouping must be Indian (`12,34,567`) or Western (`1,234,567`); `1,23` is
  refused. More than two decimal places is refused, not rounded.
- A figure that says "minus" twice (`-450 Dr`, `(450) Dr`, `(-450)`) is
  refused.
- `₹`, `Rs.`, `Rs ` and `INR` prefixes and the Unicode minus `−` are accepted.

In a form (typed), `Cr` can also mean crore. It is the credit marker on a
statement-shaped figure (grouped, or four or more rupee digits: `1200Cr`),
crore on one or two rupee digits written against it (`3Cr`, `1.25Cr`), and
refused in between (`450Cr`, `3 Cr`), because reading either way wrongly is
an error of 10^7.

A typed amount may also end with `/-`, the way rupees are written by hand on a
cheque or a receipt: `500/-` and `Rs. 500/-` are ₹500. In a file that mark is
not read.

One transaction typed on Add, the edit form or a transfer can be at most ₹100
crore. Anything above that is refused as a slip of the finger rather than
filed.

### Reading a date

CSV cells, PDF rows, alerts and typed dates all end in one calendar check
(`calendarDate` in `src/core/dates.ts`):

- The day must exist in that month: `31/02/2026` and `29/02/2026` are refused,
  `29/02/2028` is read.
- The year must be between 1900 and 2199: `15-01-0026` is a typo, refused
  rather than stored two thousand years early.
- A two-digit year below 70 is this century (`26` is 2026), 70 and above the
  last (`85` is 1985).

The shapes read are the same everywhere: `15-01-2026`, `15/01/26`,
`15.01.2026`, `2026-01-15`, `2026/01/15`, `15-Jan-2026`, `15 Jan 2026`,
`15 January 26`, and any of them followed by a time (`15-01-2026 10:32`,
`28-08-26, 00:01:28 IST`), which is dropped. A two-digit year-first date
(`26-08-15`) is read as day-first unless the mapping's `dateFormat` is
`yyyy-mm-dd`.

A CSV's numeric dates are day first unless the file shows otherwise: when a
date column's second part passes 12 (`09/13/2026`) and its first never does,
the mapping's `dateFormat` is `mm-dd-yyyy` and every row is read month first.
The mapping screen asks how the dates are written (day, month or year first,
or "work it out from the file"), since a month-first file whose days are all
12 or under looks day first. A column that proves both orders (`13/09` and
`09/14`) is refused there, asking the question, rather than read half wrong.

A CSV row whose date cannot be read is an error row, never a silent skip. A
row is skipped as a footer only when its date cell says so (`Total`,
`Opening Balance`, `Page 2 of 3`), or its date cell is empty and it carries no
amount or a footer marker. A merchant named `SWIGGY*ORDER` or `TOTAL GAS` no
longer makes its row a footer.

## Moving from YNAB or Actual Budget

A household leaving another budgeting app pastes its transaction export on the
ordinary CSV screen. `parseBudgetApp` (`src/import/budget-apps.ts`) recognises
it from the header row before any bank mapping is tried:

- **YNAB's register export**: `Account, Flag, Date, Payee, Category
  Group/Category, Category Group, Category, Memo, Outflow, Inflow, Cleared`.
  YNAB 4's `Master Category` / `Sub Category` columns are read too.
- **Actual Budget's transaction export**: `Account, Date, Payee, Notes,
  Category, Amount`, with `Split_Amount` on a split's lines [unverified: from
  memory of Actual's export code, not a file it produced, so each column is
  found by name, in any order, and most are optional].

One file covers every account the household had there, so the next screen
(`POST /import/budget-app`) asks which Pathayam account each of them is, or to
leave it out. An exact name is suggested; nothing is created.

**Amounts** carry the budget's currency symbol and number format. The symbol
is dropped, and the decimal separator is the column's, not each cell's:
`1.234,56 €` and `₹1,234.56` are both read. Nothing is converted.

**Dates** are in the budget's own format, which the file never names. A first
part over 12 proves day first, a second part over 12 month first. When every
date reads both ways (all days 12 or under) the screen asks; nothing is read
until it is answered. A file that proves both orders is refused.

**Categories** become envelopes by name: an envelope of that name in a group of
that name ("Group: Category") first, then the category's name alone when only
one envelope has it. Unmatched rows have no envelope and wait in Review.
"Ready to Assign" / "To be Budgeted" is new money, as here.

**Transfers.** YNAB's `Transfer : HDFC Savings` payee (in Actual, a payee
that is another account in the file) between two accounts both brought across
is staged with `transfer_account_id`, and Review has "Transfer to/from" that
account chosen already. Approving one leg pairs the other (see Transfers in
Review), so it is a transfer, not an expense and an income.

**Splits.** YNAB's `Split (1/3)`…`(3/3)` rows, and Actual's parent row with
its split lines, become one staged row with `splits_json`. Approving it posts
a split transaction; an envelope chosen in Review fills the lines that matched
none. A split line that is itself a transfer comes out as a transfer of its
own, since a split cannot hold one. A split with a part missing, or lines that
do not add up to the parent, is an error row.

Each Pathayam account's rows are a batch through `ingest()` with adapter
`ynab` or `actual`, so duplicates, rules and Review apply as for a statement,
re-importing the file adds nothing, and each batch can be undone. A transfer
or a split is never auto-approved. "Starting Balance" rows are left out.

**Budget assignments are never imported**, and the screen says so: they were
worked out against the other app's balances and months, and written into
envelopes they would count the same money twice and overwrite the plan made
here.

## PDF statements

`POST /import/pdf` with a statement file. The reader is implemented in
`src/pdf/`: object parsing, RC4 and AES decryption, and text extraction that
preserves column layout.

### Password derivation

With a statement identity saved (Settings → statement identity: name, date of
birth, PAN, registered mobile, the Axis and HDFC customer IDs, and an HSBC
card's last six digits), candidates are derived and tried in order. The
bank is taken from the destination account's institution, so its own rule is
tried first.

| Rule | Bank |
|---|---|
| Name + DDMM, several capitalisations | most |
| Name + DDMM + YY | RBL |
| DDMMYYYY, DDMM, YYYYMMDD | general |
| PAN, upper and lower | general |
| PAN + DDMMYYYY; first five PAN letters + DDMMYYYY | brokers |
| Last five of the mobile + DDMMYY | SBI account |
| DDMMYYYY + last four of the card | SBI Card |
| Last four of the card alone | Canara |
| DDMMYY + last six of the card (the account's number, or the six saved in Settings) | HSBC |
| First four of the name in capitals + the 9-digit customer ID | Axis account |
| The customer ID alone | HDFC account |
| First three of the name in capitals + last four of the mobile | ESAF |

Each candidate is tried both as the password a reader opens the file with and
as the file's owner password, since several banks tell their customers the
owner password and keep the other one to themselves. That holds for every kind
of protection a statement arrives in, AES-256 included.

The interface reports which candidate opened the file, described rather than
quoted. The password itself is never stored or logged. Customer IDs and the
HSBC six are shown masked, and like the rest of the identity are never
exported or logged.

When no candidate works and the bank's rule needs a detail the household has not
saved, the message names that detail.

### Bank layouts

Twelve banks are recognised by signature: HDFC, ICICI, Axis, SBI, Union Bank,
Canara, YES, IndusInd, Kotak, RBL, HSBC, Standard Chartered. A further profile
covers broker contract notes.

Each profile carries its signatures, a password hint, and a skip list of lines
that are never transactions.

### Reading rows

Amounts are derived from **balance movement**: the difference between
consecutive running balances is the amount, sign included. The printed amount
verifies that movement. Where the two disagree, the row is reported as an error
rather than guessed. A balance marked `Dr` (or bracketed, or with a leading
minus) is overdrawn and counts below zero, so an overdraft account's rows keep
their signs; the opening and closing balances the reconciliation checks are
read the same way.

Where a statement prints no balance column, amounts are read by column position
against the table header.

A statement printed newest-first is read bottom to top: when every row agrees
with the balance movement from the row below while some disagree with the row
above (or the dates themselves run newest-first), or when most rows disagree
with the row above and fewer than half as many with the row below, the rows are
read in that order. A table whose dates run oldest-first is never turned over.
Each row keeps the number of its place on the page.

A table headed by one Amount column and a Balance column (a heading line made
only of column-heading words: a date, a description, one "Amount" and then one
"Balance", with no due, limit, total, previous or available word) is read as
amount then balance. The balance movement gives the sign. A row whose direction
nothing states (the earliest row when no opening balance is printed and the
amount carries no `Cr` or `Dr`) is reported as an error row and not imported.

Two layout cases are handled explicitly, each as a second attempt made only
after the ordinary read yields nothing:

- **Figures drawn in pieces.** Some generators emit one number as several text
  runs, leaving single spaces inside dates and amounts. The date, figure and
  header readers each have a tolerant pattern that matches across those spaces
  and reports the span in the original line, preserving every column offset.
- **A summary column beside the table.** Where the page places another block to
  the left of the transactions, the table's own Date heading marks its left edge
  and lines are sliced there.

Lines matching opening balance, brought forward or carried forward are never
transactions.

### A file cut short

A PDF with no `%%EOF` after its last object, a stream with no `endstream`, or a
page (or a page's content) that the file refers to and does not hold, is taken
to be cut short: an interrupted download or a clipped attachment. The rows that
can still be reached are read as before, `StatementParse.cutShort` is set, and
the statement carries the note "This file looks cut short, so rows may be
missing: download the statement again and import that." on Check before
importing, in the notice once imported, and in the notes of a Gmail fetch.

### Reconciliation

Where a statement prints both an opening and a closing balance, the parse is
checked against them: `opening + Σ amounts − closing` must be zero. The result is
exposed on `StatementParse.reconciliation` and reported after import.

### Reading in a worker

Every PDF the app reads (statements, CAS, SafeGold, the AIS, Gmail and
forwarded attachments, held statements) goes through `src/import/pdf-read.ts`,
which runs the reader in a worker thread with a 10-second deadline and a
256 MB heap, one file at a time, so a heavy or hostile file cannot hold up
other requests. An upload that arrives while another file is being read gets
503 "Another statement is being read, try again in a moment"; background reads
wait their turn. In `DEMO_MODE` an upload waits its turn instead, with at most
five from one address being read or waiting at once.

### Unreadable files

A PDF with no extractable text is refused with an explanation, as it is a scan.
A PDF whose table cannot be parsed falls through to the manual column mapping
screen, the same one an unrecognised CSV uses. Its lines are cut into cells by
position under the header row, so an empty Withdrawal or Deposit stays an empty
cell, and the screen posts back the delimiter it split on rather than guessing
again. A mapping that reads no transaction at all is not remembered.

## Gmail

Opt-in, separate from sign-in, scope `gmail.readonly`. Granted from Settings and
revocable there. Settings names the mailbox Google actually granted, which
can be a different Google account from the one you sign in with; only if Gmail
will not say does it show your sign-in address instead.

`STATEMENT_SENDERS` maps sender addresses to banks; only recognised senders are
read. Attachments are passed to the PDF path; alert bodies to the email-alert
parser. The refresh token is stored in `gmail_connections` (sealed with
`SECRETS_KEY` when one is set) and excluded from every export. It is deleted
when the member disconnects, is removed from the household, is made view only,
or is erased. On the first three Google is asked to forget the grant as well.

The OAuth client is the member's own, else the household's, else the
deployment's `GOOGLE_CLIENT_ID` when `FEATURE_GMAIL` is on
(`src/gmail/clients.ts`). Keys a household brings are saved from Settings →
Gmail (`POST /gmail/keys`) into `gmail_clients`, the secret sealed. A
connection records the client id that issued its token and always renews
under it. See [operations](operations.md#gmail-with-your-own-google-keys).

### Which alert emails are read

Each bank's own wording has a reader (`ALERT_PROFILES` in
`src/import/email-alerts.ts`): card spends and refunds from HDFC, Axis, ICICI,
IndusInd, SBI Card, Yes, Standard Chartered, RBL, HSBC and Canara; HDFC
savings-account UPI payments ("… is debited from your account ending …
towards VPA …"), UPI money received and NetBanking/IMPS transfers; Axis
account debits and credits, ATM withdrawals and IMPS receipts; ICICI
savings-account alerts, whose three masked digits are matched to the account
that ends in them; card payments received on ICICI and IndusInd cards;
payments credited to Axis and Canara loan accounts; Axis NEFT/RTGS
confirmations, placed on the receiving account when it is one of yours; and
Amazon Pay balance spends, refunds and cashback, placed on the account named
"Amazon Pay" (an Amazon Pay payment made by UPI or card is left to the bank's
own alert). Only the amount the balance paid is taken off it: a payment split
with a card or UPI takes the balance's part, and one that does not say that
part is not read but noted as unread. A refund reads the refunded amount, not
the order total.

Banks with no reader of their own (`GENERIC_SENDERS`: SBI, Kotak, IDFC FIRST,
Bank of Baroda, PNB, Union, Bank of India, Indian Bank, IOB, Central, IDBI,
Federal, South Indian, KVB, CSB, AU, Bandhan, Equitas, Ujjivan, DBS, American
Express and OneCard) are searched only together with a transaction word, and
read by one general reader that takes an alert only when a verb says the
money has moved, an amount sits in the same sentence and a masked account or
card number places it. A balance or limit is never read as the amount.
Notices of a payment still to come (judged on the transaction's own sentence,
so an EMI reminder in a footer does not hide a debit), declines, failures and
one-time passwords are left alone. Every alert, whichever reader took it, lands in Review. Only
the first 16 KB of an alert's text is read (real alerts are under 5 KB).

An alert is routed by the last four digits it names, among only the accounts
and cards the member whose mailbox it came from can see. Another member's
private account ending in the same digits is never a candidate. The ones that
member holds are preferred; if two still match, the alert is left alone with a
note rather than guessed. A statement attachment is routed the same way.

A statement attachment's password is derived as for an upload, and gets the
card digits too: the last four of the one account at the sender's bank it
routes to, and of that account's cards. When the route is unknown (no account
at that bank, or several), the digits of every account and card the member can
see are tried instead, so a statement that opens but has nowhere to go is
reported as unmatched rather than as one that would not open. A statement that
still will not open is reported with the detail it needs where the bank's rule
names one the household has not saved (SBI's mobile, a card's last four,
HSBC's last six, an Axis or HDFC customer ID), so the fix is one field in
Settings or on the account.

A message from an alert sender that reads like a transaction (an amount beside
"spent", "debited" or "credited") but that no profile can read is not dropped
silently: the fetch's summary counts the alerts it could not read, so they
can be added by hand. Promotions and one-time passwords from the same senders
are not counted.

## Forwarding address

The same alerts and statements, pushed rather than fetched: a member forwards
their bank mail to their own address with a filter, and each message runs
through the Gmail fetch's own path (`startMailIngest` in `src/gmail/fetch.ts`)
as it arrives. Only bank senders the fetch reads are opened, and only when the
bank's DKIM signature checks out. A statement no password opens waits, sealed,
for **Try them again** on Settings. Details: [forwarding.md](forwarding.md).

## Duplicate detection

Every staged row is compared against existing transactions **in the same
account** and against rows already pending in that account.

| Tier | Test | Handling |
|---|---|---|
| `exact` | Same `source_id`: in the ledger, pending in Review, or dismissed from it. | Skipped. Re-importing a file adds nothing, and a dismissed row stays dismissed. |
| `strong` | Same amount and the same bank reference, dated within 5 days of each other. | Upgrades the existing transaction automatically, with a note. A reference repeated a month later (a loan or employee number on a standing instruction) is a new transaction, not this. Two rows of the same kind (two statement lines, or two alerts) dated on different days are queued for a decision instead, "keep both" suggested, since the number they share is as often a phone, FASTag or consumer number as the bank's own; so is a row joining a transaction that a row of its kind, dated another day, was already joined to (an alert matched to one statement line, and now a second line). |
| `manual-vs-imported` | Same amount as a transaction typed by hand, dated within 5 days of it (the counter dates it today; the bank posts it days later). A transfer typed by hand says so in the note ("a ₹5,000 transfer to SBI RD"). | Queued for a decision, "merge" suggested. The typed side keeps its envelope, the imported side brings the bank's payee and reference. |
| alert and statement | A bank alert in the ledger (source `email` or `sms`) and a statement line (`csv` or `pdf`) for the same amount, dated within 5 days, whose payees share a word of three letters or more ("Swiggy" and "UPI-SWIGGY LIMITED-swiggy@icici"), bank and UPI-handle words aside. An alert with no payee matches only within 2 days. Stored as `probable`. | Queued for a decision, "merge" suggested, and never merged on its own. Merging keeps the alert's envelope, split, notes and payee, and takes the statement's date, raw fields and card. |
| `probable` | Same amount and the same payee (normalised: `SWIGGY*ORDER123` is Swiggy), dated within 3 days. | Queued for a decision, "merge" suggested. |
| `weak` | Same amount within 1 day, but a different payee. | Queued at low prominence, "keep both" suggested, since two people often pay the same bill at one restaurant. |

A cash withdrawal (`ATM WDL`, `NWD`, `CASH WITHDRAWAL`) is never offered as
the twin of a transfer typed by hand unless that transfer went into a cash
account. Without the bank's own reference, a withdrawal and a transfer to a
deposit or another bank are two different events, and merging them would drop
one.

Tiers are checked in that order and the first that fits wins, so a reference
match is never demoted to a fuzzy one. Same date, amount and narration without
a bank reference is not `strong`: nothing proves it is the same event rather
than a second identical payment, so it is queued as `probable`, never merged
on its own.

A row still pending from an earlier import has no transaction to merge into.
A strong match with one (an alert awaiting approval when its statement line
arrives) is folded into the queued row; a weaker match is queued beside it
with its reason, and approving one and dismissing the other is the decision.
Rows of the same file are never compared with each other (D2).
An alert, entry or queued row that one line of a file was matched to is not
offered to a later line of the same file: that line is matched among the rest
(a second alert for the same amount, say), or stands as new. Two lines of one
statement are two payments.

`source_id` is `adapter:sha256(date, amount, narration, reference):occurrence`.
Because it names its adapter, the exact tier compares it alone; approval keeps
the batch's own source (`pdf`, `email`, …) on the transaction. A row that is
somehow already in the ledger when approved is resolved onto that transaction
rather than added twice.
The occurrence counter distinguishes genuinely identical rows within one file.
Uniqueness is enforced per account.

## Transfers in Review

Money moved between the household's own accounts (a card bill paid from the
bank, a sweep to a deposit) is neither spending nor new money. A staged row's
envelope list ends with "Transfer to / from" each of the viewer's other
accounts (not the derived-value ones). Choosing one posts the transfer pair,
the imported side carrying the row's source identity and raw fields. If the
other account's own imported row is also waiting (the opposite amount, within
three days), it becomes the other leg, dated as its own statement dates it;
otherwise that leg is posted uncleared, for its statement to merge into later.
Undoing either side's import removes both legs, and returns the other side's
row, if it came from another import, to Review.

## Rules

A rule has a stage, conditions, and actions.

- **Stages:** `pre`, `default`, `post`. Rules run in that order, so a broad rule
  can be overridden by a later specific one.
- **Condition fields:** `narration`, `channel`, `vpa`, `merchant`, `reference`,
  `importedPayee`, `payee`, `account`, `amount`, `absoluteAmount`, `direction`,
  `date`, `dayOfMonth`, `memo`, `tags`, `category`, `cleared`, `source`, and
  `cardLast4` (the last four digits of the card the row was charged to).
- **Amounts** are typed in rupees on `/rules` and stored in paise, like every
  other amount; an amount that is not a figure is refused (422). Migration
  0057 converted the plain figures saved before this.
- **Operators:** `is`, `isNot`, `contains`, `doesNotContain`, `startsWith`,
  `endsWith`, `matches`, `oneOf`, `notOneOf`, `greaterThan`, `lessThan`,
  `between`. Text comparison is case-insensitive. The /rules form takes one
  value, so it refuses `oneOf`, `notOneOf` and `between` (which need a list or
  a low–high pair), and any field or operator not in these lists, with a 422.
  A stored condition that still has one is read tolerantly: a lone value for
  `oneOf`/`notOneOf` is a list of one, and `between` without a pair matches
  nothing. An import never fails on it.
- **Patterns** (`matches`) are checked when a rule is saved or tried
  (`/rules/new`, `/rules/test`): one that does not compile, is over 200
  characters, repeats something that itself repeats (`(a+)+`), repeats a choice
  whose options can start alike (`(a|ab)+`), repeats something optional
  (`(\w?\w){1,20}`), has more than two open-ended repeats, or has so many
  optional and bounded parts that together they could backtrack for minutes
  (`\w{0,20}` eight times, `\w?` twenty times) is refused with the reason. At match time only the first 500
  characters of a narration are tested, and a bad pattern stored earlier is
  skipped with a logged warning. Patterns also run on a time budget, whatever
  the check above let through: one that takes over 100 ms on a row is not run
  again in that import, a row stops running patterns once they have taken
  100 ms between them, and an import (a file, a mail fetch, a rule test or
  apply) stops running them after 2 s in all. A pattern left out does not
  match, so the row lands in Review as if that rule were not there; the
  import's message counts those rows, and the warning names the pattern.
- **Actions:** `setCategory`, `setPayee`, `setMemo` (set, prepend or append),
  `addTag`, `removeTag`, `setOwner`, `setCleared`, `setAccount`, `setDate`,
  `splitFixed`, plus flags to mark for review or ignore.
- **Match mode:** all conditions, or any.

A rule can be tested against existing transactions before saving, and applied
retroactively after. Both read only the history the person doing it can see
(their own and shared accounts, and envelopes they can see on every line), and
only budget accounts' unsplit, non-transfer rows. Applying files each row the
way an edit would: a card's payment envelope, a commitment envelope or a
deleted one is never a rule's target (saving such a rule is refused), a row in
a personal budget with nothing linking it to the envelope's budget is left as
it is, and filing across two linked budgets opens the envelope between them.
The preview's "would change" count leaves those rows out. The apply is one
entry in Activity, and undoing it puts back every row it changed, except one
changed again since, which stays as it is and is counted in the notice.

### Narration extraction

`extractNarrationFields` derives `channel` (UPI, NEFT, IMPS, …), `vpa`,
`reference` (the longest digit run of six or more) and `merchant` from raw
narration. The merchant is the longest remaining segment after removing the
rail, the reference, and known noise tokens; a trailing reference, bracketed or
bare, is stripped. Only the first 500 characters are read for these, so one
very long cell cannot hold up an import; the whole narration is still stored.

## Learning

Filing the same payee into the same envelope repeatedly proposes a rule. The
proposal records the evidence count in `rules.strength` and states it in
`rules.because`.

Proposals are never applied. They are listed strongest first, the leading few
shown and the remainder behind a count, on both `/review` and `/rules`.
Confirming clears `proposed`. Dismissing sets `dismissed_at` and records a
suppression so the same suggestion is not made again.

## Undoing an import

An entire batch can be undone from `/import`, which removes the transactions it
created and marks the batch `undone_at`. A row of it that was merged into a
transaction already in the ledger has that merge reversed (cleared, payee and
raw fields as they were), unless the transaction changed since, when it is
left and listed with the edited records. A row that upgraded an earlier
transaction automatically (the `strong` tier: a statement line arriving after
its alert) is reversed the same way: the upgrade's event names the batch, and
the transaction's cleared flag, memo and raw fields go back to what they were
before it, unless the transaction changed since, when it is left and listed.
Undoing a merge on its own, from Activity, returns its imported row to Review.
An alert-and-statement merge also gets its alert's date and raw fields back.
Dismissing a row is undone the same way (the row returns to Review), unless it
was decided again since or its batch was undone. A merged row's `source_id`
counts as imported, so importing the same statement again does not offer it a
second time.

## The review queue

`/review/queue` is the same queue as Review's imported rows, one card per row,
for working through a statement quickly. Each card has an envelope box that
completes envelope names as you type (only envelopes this member may use; a
name two groups share is offered as "Group · Name"), a "It's a transfer" list,
and buttons: Accept, Split (accepts it into the envelope typed, then opens the
transaction to divide it), Dismiss and Skip; a suspected duplicate has Merge,
Keep both and Dismiss. With the script, keys act on the row in hand: `j`/`k` or
the arrows move, `a` or Enter accepts, `e` the envelope, `t` transfer, `s`
split, `x` skip, `d` dismiss, `u` undo. Without it every card is a plain form.
After an action the next row is in hand.

Filters narrow the queue by account, where it came from (statement CSV or PDF,
email alert, SMS, another app), payee or description, amount range (either
sign, or money in or out only) and dates. "Approve these…" approves the
filtered set behind one confirmation that lists the rows and their total: with
an envelope chosen, it goes on every row of money out; without one, each row
keeps the envelope its rule gave it and money in goes to Ready to Assign. Money
in under a chosen envelope, suspected duplicates, rows proposed as transfers or
splits, and money out with no envelope are left, and the confirmation says how
many. At most 200 rows go per confirmation.

Every queue action carries an idempotency key of the member's own (`rq:` for
one row, `rqb:` for a batch), and "Undo" on the queue reverses the member's
last one still in place today with `undoByIdempotencyKey`, a whole batch at
once. It refuses, pointing to Activity, when those rows were changed since.

Importing the same file again after an undo stages its rows afresh, and they
can be approved: the undone transactions give up their `source_id` (it is
kept with a `~deleted:<id>` suffix) so the new ones can take it. Rows dismissed
from an undone batch come back with the rest.
