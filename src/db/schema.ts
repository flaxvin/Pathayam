/**
 * Schema migrations.
 *
 * Each entry is applied once, in order, inside a transaction, and its index+1
 * becomes `user_version`. Migrations are append-only: never edit one that has
 * shipped, add another.
 *
 * Amounts are integer paise (see core/money.ts). Dates are "YYYY-MM-DD" and
 * months are "YYYY-MM" (see core/dates.ts). Timestamps are ISO strings with an
 * IST offset.
 */

export interface Migration {
  name: string;
  sql: string;
  /**
   * Set when the migration rebuilds a table other tables point at.
   *
   * SQLite's own recipe for rebuilding a table requires `foreign_keys` to be
   * OFF, and the pragma is a no-op inside a transaction — so the runner has to
   * turn it off around the whole thing. `DROP TABLE` on a parent increments the
   * deferred-violation counter for every child row, and re-parenting the rows
   * by renaming the replacement back into place does not decrement it: the
   * COMMIT fails with a violation that `PRAGMA foreign_key_check` cannot find.
   *
   * The runner still runs `foreign_key_check` before committing, so a rebuild
   * that genuinely orphans a row is still refused.
   */
  rebuildsTable?: true;
}

export const MIGRATIONS: Migration[] = [
  {
    name: "0001-initial",
    sql: `
--------------------------------------------------------------------------------
-- Household, members and identity (F1, R38)
--------------------------------------------------------------------------------

-- Exactly one row. The household's single shared budget (02 §3).
CREATE TABLE household (
  id                      INTEGER PRIMARY KEY CHECK (id = 1),
  name                    TEXT    NOT NULL DEFAULT 'Household',
  base_currency           TEXT    NOT NULL DEFAULT 'INR',
  -- Q1: both overspend models ship. 'reduce-rta' is Actual's, the default.
  overspend_model         TEXT    NOT NULL DEFAULT 'reduce-rta'
                                  CHECK (overspend_model IN ('reduce-rta','carry-negative')),
  -- R13.5 / Q6: off by default. The monthly sit-down stays a deliberate act.
  auto_assign_on_rollover INTEGER NOT NULL DEFAULT 0,
  first_day_of_week       INTEGER NOT NULL DEFAULT 1,
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 4,
  -- F8.3: warn this many days before a card due date with an unfunded shortfall.
  card_due_warning_days   INTEGER NOT NULL DEFAULT 5,
  setup_completed_at      TEXT,
  created_at              TEXT    NOT NULL
);

CREATE TABLE members (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  google_sub    TEXT UNIQUE,
  avatar_url    TEXT,
  -- R39.1: follow system by default, stored server-side so the first response
  -- can render the resolved theme and there is no flash of the wrong one.
  theme         TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('light','dark','system')),
  -- F1.2: the allow-list. A member row may exist before its first sign-in.
  allowed        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  last_seen_at   TEXT,
  -- F1.6: removable, but historical attributions are retained.
  removed_at     TEXT
);

CREATE TABLE sessions (
  id             TEXT PRIMARY KEY,
  member_id      TEXT NOT NULL REFERENCES members(id),
  created_at     TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  user_agent     TEXT,
  ip_hint        TEXT,
  revoked_at     TEXT,
  -- R38.6-R38.12: "view as". Read-only unless writes are explicitly enabled
  -- for the session, and always expiring.
  impersonating_member_id TEXT REFERENCES members(id),
  impersonation_writes    INTEGER NOT NULL DEFAULT 0,
  impersonation_expires_at TEXT
);
CREATE INDEX idx_sessions_member ON sessions(member_id) WHERE revoked_at IS NULL;

-- F30: personal API tokens. The secret is stored only as a hash (F30.4).
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  member_id    TEXT NOT NULL REFERENCES members(id),
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scope        TEXT NOT NULL CHECK (scope IN ('read','read-write')),
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  expires_at   TEXT,
  revoked_at   TEXT
);

-- R38.16: failed authentication is rate-limited per source.
CREATE TABLE auth_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  source     TEXT NOT NULL,
  at         TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  detail     TEXT
);
CREATE INDEX idx_auth_attempts ON auth_attempts(source, at);

--------------------------------------------------------------------------------
-- R37 · The event log — append-only, immutable, attributed
--------------------------------------------------------------------------------

CREATE TABLE events (
  seq                INTEGER PRIMARY KEY AUTOINCREMENT,
  id                 TEXT NOT NULL UNIQUE,
  at                 TEXT NOT NULL,
  -- The member the action is attributed to. When impersonating, real_member_id
  -- is the person actually at the keyboard (R38.9) — the trail never loses it.
  actor_member_id    TEXT REFERENCES members(id),
  real_member_id     TEXT REFERENCES members(id),
  source             TEXT NOT NULL
                     CHECK (source IN ('ui','import','rule','schedule','api','job','system')),
  -- Names the rule or job responsible for an automated write (R37.6).
  source_detail      TEXT,
  entity             TEXT NOT NULL,
  entity_id          TEXT,
  action             TEXT NOT NULL,
  before_json        TEXT,
  after_json         TEXT,
  summary            TEXT,
  idempotency_key    TEXT,
  -- R37.2: a correction is a new event. These columns link them, and never
  -- edit or remove the original.
  undo_of_event_id   TEXT,
  undone_by_event_id TEXT
);
CREATE INDEX idx_events_entity ON events(entity, entity_id, seq);
CREATE INDEX idx_events_at     ON events(at);
CREATE INDEX idx_events_actor  ON events(actor_member_id, seq);

--------------------------------------------------------------------------------
-- R36 · Idempotency
--------------------------------------------------------------------------------

CREATE TABLE idempotency_keys (
  key          TEXT NOT NULL,
  -- R36.4: scoped to the member, so two members cannot collide.
  member_id    TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('in-progress','done')),
  status_code  INTEGER,
  response_json TEXT,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (key, member_id)
);
CREATE INDEX idx_idem_created ON idempotency_keys(created_at);

--------------------------------------------------------------------------------
-- Accounts (F2)
--------------------------------------------------------------------------------

CREATE TABLE accounts (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  -- F2.9: the household's nickname, distinct from the bank's own name.
  nickname     TEXT,
  -- 'budget' balances fund the budget; 'credit' spending creates a liability
  -- and consumes envelope money (R6); 'tracking' does neither (F18.g).
  kind         TEXT NOT NULL CHECK (kind IN ('budget','credit','tracking')),
  subtype      TEXT NOT NULL,
  institution  TEXT,
  -- F2.9: matched against SMS and email alerts.
  last4        TEXT,
  currency     TEXT NOT NULL DEFAULT 'INR',
  opening_balance INTEGER NOT NULL DEFAULT 0,
  opening_date TEXT NOT NULL,
  -- R6 India specifics: statement cycles are not calendar months.
  statement_day INTEGER,
  due_day       INTEGER,
  credit_limit  INTEGER,
  sort          INTEGER NOT NULL DEFAULT 0,
  -- F2.7: closeable without deletion; history is retained.
  closed_at     TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id)
);

-- R6.a: an add-on card is a sub-card of a Credit account, never an account of
-- its own. The primary card is a row here too, so every transaction can name
-- the card it was made on (R6.c).
CREATE TABLE cards (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  label           TEXT NOT NULL,
  last4           TEXT,
  is_primary      INTEGER NOT NULL DEFAULT 0,
  -- The member who holds this card; defaults the owner of its transactions
  -- (R6.e), which is what keeps the ownership model honest.
  holder_member_id TEXT REFERENCES members(id),
  -- R6.g: a limit belongs to the account. Any per-add-on cap is a note.
  spend_cap_note  TEXT,
  -- R6.f: closing an add-on does not close the account or its payment category.
  closed_at       TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_cards_account ON cards(account_id);
CREATE INDEX idx_cards_last4   ON cards(last4);

--------------------------------------------------------------------------------
-- Categories (F3)
--------------------------------------------------------------------------------

CREATE TABLE category_groups (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  -- 'credit-payments' and 'loan-payments' groups are created by the app and
  -- hold payment categories, which cannot be deleted while their account lives.
  kind      TEXT NOT NULL DEFAULT 'normal'
            CHECK (kind IN ('normal','credit-payments','loan-payments','internal')),
  sort      INTEGER NOT NULL DEFAULT 0,
  hidden_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE categories (
  id         TEXT PRIMARY KEY,
  group_id   TEXT NOT NULL REFERENCES category_groups(id),
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  -- F3.2: a hidden category keeps its balance and history but leaves
  -- auto-assign and the underfunded total.
  hidden_at  TEXT,
  deleted_at TEXT,
  note       TEXT,
  -- Set on a payment category, linking it to the Credit account it settles
  -- (R6). Its activity is derived from that account, never stored.
  payment_account_id TEXT REFERENCES accounts(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_categories_payment_account
  ON categories(payment_account_id) WHERE payment_account_id IS NOT NULL;
CREATE INDEX idx_categories_group ON categories(group_id);

-- The atomic budgeting act. One row per (month, category) holding the net
-- assigned figure; the event log holds how it got there (R37.3 permits a
-- materialised state that is reconstructible from the log).
CREATE TABLE assignments (
  month       TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  amount      INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (month, category_id)
);

-- R11: income explicitly set aside for the following month.
CREATE TABLE held_for_next_month (
  month      TEXT PRIMARY KEY,
  amount     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- R8: at most one target per category.
CREATE TABLE targets (
  category_id  TEXT PRIMARY KEY REFERENCES categories(id),
  type         TEXT NOT NULL CHECK (type IN (
                 'monthly','refill','refill-hold','spending-period',
                 'by-date','by-date-repeating','debt-payoff','schedule-linked')),
  amount       INTEGER,
  target_date  TEXT,
  period       TEXT CHECK (period IN ('day','week','month')),
  schedule_id  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);


--------------------------------------------------------------------------------
-- Payees (F5)
--------------------------------------------------------------------------------

CREATE TABLE payees (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  -- Dropped again in 0020: it was never written or read, and payeeStats derives
  -- the same answer from the ledger. Kept here so that migration has a column
  -- to drop on a database created from scratch.
  default_category_id TEXT REFERENCES categories(id),
  default_account_id  TEXT REFERENCES accounts(id),
  -- F5.2: merging preserves history by pointing the loser at the winner
  -- rather than deleting it.
  merged_into_id      TEXT REFERENCES payees(id),
  created_at          TEXT NOT NULL
);
CREATE INDEX idx_payees_name ON payees(name);

-- P4 / F5.1: every raw string ever mapped to this payee, kept forever.
CREATE TABLE payee_aliases (
  id         TEXT PRIMARY KEY,
  payee_id   TEXT NOT NULL REFERENCES payees(id),
  raw        TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_payee_alias_raw ON payee_aliases(raw);

--------------------------------------------------------------------------------
-- Transactions (F4)
--------------------------------------------------------------------------------

CREATE TABLE transactions (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id),
  -- R6.c: which physical card this was made on, so add-on spending is not
  -- silently attributed to the primary holder.
  card_id     TEXT REFERENCES cards(id),
  date        TEXT NOT NULL,
  -- Signed paise relative to this account. Negative = money left it.
  amount      INTEGER NOT NULL,
  payee_id    TEXT REFERENCES payees(id),
  -- NULL when split, when a transfer leg, or when genuinely uncategorised
  -- (which F4.1 flags as needing attention).
  category_id TEXT REFERENCES categories(id),
  is_split    INTEGER NOT NULL DEFAULT 0,
  memo        TEXT,
  cleared     INTEGER NOT NULL DEFAULT 0,
  -- H2: who spent it, defaulting to the entering member, editable.
  owner_member_id TEXT REFERENCES members(id),
  -- Groups the two legs of a transfer. A transfer to a Credit account is a
  -- card payment (F4.4, R6).
  transfer_pair_id TEXT,
  reimbursable  INTEGER NOT NULL DEFAULT 0,
  source        TEXT NOT NULL DEFAULT 'manual'
                CHECK (source IN ('manual','csv','pdf','email','sms','api','schedule')),
  import_batch_id TEXT,
  -- Guarantees I5: re-importing the same file creates nothing new.
  source_id     TEXT,
  -- P4 / N4: the original record is never overwritten.
  raw_payee     TEXT,
  raw_amount    TEXT,
  raw_date      TEXT,
  raw_narration TEXT,
  -- 04 §6.5: auto-approved rows stay visually marked in the register for 7 days.
  auto_approved_at TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id),
  updated_at    TEXT NOT NULL,
  -- F4.8: soft for 30 days with restore, then hard.
  deleted_at    TEXT
);
CREATE INDEX idx_tx_account_date ON transactions(account_id, date) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_category     ON transactions(category_id, date) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_date         ON transactions(date) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_payee        ON transactions(payee_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_tx_transfer     ON transactions(transfer_pair_id);
-- I5, per account: the same statement line can genuinely occur on two accounts,
-- and the pipeline's own duplicate check is scoped to one. See migration 0037.
CREATE UNIQUE INDEX idx_tx_source_id ON transactions(account_id, source, source_id)
  WHERE source_id IS NOT NULL;

-- F4.3: splits across unlimited categories, summing to the transaction total.
CREATE TABLE transaction_splits (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  category_id    TEXT REFERENCES categories(id),
  amount         INTEGER NOT NULL,
  memo           TEXT,
  sort           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_splits_tx       ON transaction_splits(transaction_id);
CREATE INDEX idx_splits_category ON transaction_splits(category_id);

--------------------------------------------------------------------------------
-- Tags (F12)
--------------------------------------------------------------------------------

CREATE TABLE tags (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  -- F12.4: an optional amount turns a trip tag into an ad-hoc budget without
  -- touching the envelope tree.
  budget_amount INTEGER,
  starts_on  TEXT,
  ends_on    TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE transaction_tags (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  tag_id         TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (transaction_id, tag_id)
);
CREATE INDEX idx_tx_tags_tag ON transaction_tags(tag_id);

--------------------------------------------------------------------------------
-- Import, review queue and rules (F6, F13, 04)
--------------------------------------------------------------------------------

-- IL1: every import is a batch with a log and a single-action undo.
CREATE TABLE import_batches (
  id            TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  adapter       TEXT NOT NULL,
  account_id    TEXT REFERENCES accounts(id),
  file_name     TEXT,
  member_id     TEXT REFERENCES members(id),
  created_at    TEXT NOT NULL,
  rows_read     INTEGER NOT NULL DEFAULT 0,
  created_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  auto_approved_count INTEGER NOT NULL DEFAULT 0,
  error_count   INTEGER NOT NULL DEFAULT 0,
  errors_json   TEXT,
  undone_at     TEXT
);

-- 04 §3.2: saved per bank+account, auto-detected by header signature.
CREATE TABLE import_profiles (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  account_id       TEXT REFERENCES accounts(id),
  header_signature TEXT,
  mapping_json     TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  last_used_at     TEXT
);

-- I2: nothing enters the ledger from an automated source without confirmation
-- or an explicit auto-approve rule. This is where imported rows wait.
CREATE TABLE staged_transactions (
  id              TEXT PRIMARY KEY,
  batch_id        TEXT NOT NULL REFERENCES import_batches(id),
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  card_id         TEXT REFERENCES cards(id),
  row_number      INTEGER,
  date            TEXT NOT NULL,
  amount          INTEGER NOT NULL,
  -- I1: the raw record, retained unchanged forever.
  raw_narration   TEXT,
  raw_payee       TEXT,
  raw_amount      TEXT,
  raw_date        TEXT,
  source_id       TEXT,
  reference       TEXT,
  -- Proposed values from the rules engine, all of them suggestions (N9).
  payee_id        TEXT REFERENCES payees(id),
  proposed_payee  TEXT,
  category_id     TEXT REFERENCES categories(id),
  memo            TEXT,
  tags_json       TEXT,
  owner_member_id TEXT REFERENCES members(id),
  applied_rules_json TEXT,
  -- Set when dedupe suspects this is already in the ledger (04 §4).
  duplicate_of_id TEXT REFERENCES transactions(id),
  duplicate_tier  TEXT CHECK (duplicate_tier IN ('strong','probable','weak','manual-vs-imported')),
  duplicate_reason TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected','merged')),
  resolved_at     TEXT,
  resolved_by     TEXT REFERENCES members(id),
  transaction_id  TEXT REFERENCES transactions(id),
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_staged_status ON staged_transactions(status, created_at);
CREATE INDEX idx_staged_batch  ON staged_transactions(batch_id);

CREATE TABLE rules (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  -- R-E1: three ordered stages. Within a stage rules are auto-ordered
  -- least-specific to most-specific (R-E2) — users never hand-order them.
  stage           TEXT NOT NULL CHECK (stage IN ('pre','default','post')),
  conditions_json TEXT NOT NULL,
  actions_json    TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  -- L1/L2: a rule proposed by the app from behaviour, awaiting confirmation.
  proposed        INTEGER NOT NULL DEFAULT 0,
  dismissed_at    TEXT,
  times_applied   INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  created_by      TEXT REFERENCES members(id)
);
CREATE INDEX idx_rules_stage ON rules(stage, enabled);

-- R-E4 / F6.8: which rules touched a transaction, shown in its details pane.
CREATE TABLE rule_applications (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  rule_id        TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  at             TEXT NOT NULL,
  PRIMARY KEY (transaction_id, rule_id)
);

-- S4: the one destination for everything needing a human. Item kinds beyond
-- imports (overspent, unfunded card, broken checkpoint, proposed rule) are
-- computed live rather than stored; this table holds only what must persist —
-- chiefly dismissals, which are remembered.
CREATE TABLE review_dismissals (
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  at         TEXT NOT NULL,
  member_id  TEXT REFERENCES members(id),
  PRIMARY KEY (kind, ref)
);

--------------------------------------------------------------------------------
-- Reconciliation (F9, and the Q5 breakage rule in 09 §5)
--------------------------------------------------------------------------------

CREATE TABLE reconciliations (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id),
  as_of         TEXT NOT NULL,
  bank_balance  INTEGER NOT NULL,
  app_balance   INTEGER NOT NULL,
  adjustment_transaction_id TEXT REFERENCES transactions(id),
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id),
  -- R7.c: marked broken when something on or before as_of is edited, and
  -- never silently repaired (R7.f).
  broken_at     TEXT,
  broken_reason TEXT
);
CREATE INDEX idx_recon_account ON reconciliations(account_id, as_of);

--------------------------------------------------------------------------------
-- Schedules (F7) — declared here in P0 because schedule-linked targets (R8)
-- and the loan/EMI obligations reference them. The calendar itself is P1.
--------------------------------------------------------------------------------

CREATE TABLE schedules (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  account_id   TEXT REFERENCES accounts(id),
  payee_id     TEXT REFERENCES payees(id),
  category_id  TEXT REFERENCES categories(id),
  amount       INTEGER,
  amount_is_estimate INTEGER NOT NULL DEFAULT 0,
  recurrence   TEXT NOT NULL,
  next_due     TEXT,
  short_month_policy TEXT NOT NULL DEFAULT 'last-day'
               CHECK (short_month_policy IN ('last-day','skip','next-day')),
  auto_post    INTEGER NOT NULL DEFAULT 0,
  is_subscription INTEGER NOT NULL DEFAULT 0,
  -- F7.8: detected-but-unconfirmed schedules are distinguished from confirmed.
  detected     INTEGER NOT NULL DEFAULT 0,
  confidence   TEXT,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL
);

--------------------------------------------------------------------------------
-- Operations (F26, F27)
--------------------------------------------------------------------------------

CREATE TABLE job_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  job         TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running','ok','failed','skipped')),
  detail      TEXT
);
CREATE INDEX idx_job_runs ON job_runs(job, started_at);

CREATE TABLE settings_kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    name: "0002-loans",
    sql: `
--------------------------------------------------------------------------------
-- F18 · Loans (06-loans.md). Promoted to P1 by 10 §2 E9.
--
-- A loan is a specialisation of a Tracking account, which is what makes
-- F18.g structural: to_budget only ever counts Budget accounts, so a
-- liability can never reach Ready to Assign.
--------------------------------------------------------------------------------

CREATE TABLE loans (
  id                   TEXT PRIMARY KEY,
  account_id           TEXT NOT NULL REFERENCES accounts(id),
  lender               TEXT NOT NULL,
  nickname             TEXT,
  loan_type            TEXT NOT NULL,
  -- R14: sanctioned, disbursed and undrawn are three distinct figures.
  -- Only disbursed is a liability.
  sanctioned           INTEGER NOT NULL,
  sanction_date        TEXT NOT NULL,
  -- R16: fixed per loan at creation, changeable only with an explicit recompute.
  interest_model       TEXT NOT NULL DEFAULT 'reducing'
                       CHECK (interest_model IN
                         ('reducing','flat','moratorium-serviced','moratorium-capitalised')),
  benchmark            TEXT,
  tenure_months        INTEGER NOT NULL,
  first_instalment_date TEXT,
  instalment_day       INTEGER,
  repayment_account_id TEXT REFERENCES accounts(id),
  -- R14: the loan's own envelope, symmetric with a card's (R6). Cannot be
  -- deleted while the loan is open.
  payment_category_id  TEXT REFERENCES categories(id),
  -- R14/R22.3: set when the loan predates the app, so lifetime figures are
  -- labelled "from DD-MM-YYYY" rather than presented as complete.
  history_from         TEXT,
  -- R14: a loan created mid-life has no tranche records, but it is not
  -- undrawn. This is what was already disbursed when the loan was added,
  -- so "undrawn" does not report the whole sanction as available.
  disbursed_at_creation INTEGER NOT NULL DEFAULT 0,
  closed_at            TEXT,
  created_at           TEXT NOT NULL,
  created_by           TEXT REFERENCES members(id)
);
CREATE INDEX idx_loans_account ON loans(account_id);

-- R15: each release of principal, with a destination. The destination is the
-- whole point: a tranche paid to a builder must never look like spendable money.
CREATE TABLE loan_disbursements (
  id                     TEXT PRIMARY KEY,
  loan_id                TEXT NOT NULL REFERENCES loans(id),
  date                   TEXT NOT NULL,
  amount                 INTEGER NOT NULL,
  destination            TEXT NOT NULL CHECK (destination IN ('budget-account','third-party')),
  destination_account_id TEXT REFERENCES accounts(id),
  note                   TEXT,
  created_at             TEXT NOT NULL
);
CREATE INDEX idx_disbursements_loan ON loan_disbursements(loan_id, date);

-- R16/R20.1: a rate change is a new dated period, never an edit to the old one.
CREATE TABLE loan_rates (
  id              TEXT PRIMARY KEY,
  loan_id         TEXT NOT NULL REFERENCES loans(id),
  effective_from  TEXT NOT NULL,
  annual_rate_pct REAL NOT NULL,
  note            TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_loan_rates ON loan_rates(loan_id, effective_from);

-- R18: recorded actuals. Authoritative for the outstanding balance, which is
-- why the projection re-anchors to these rather than the reverse.
CREATE TABLE loan_payments (
  id             TEXT PRIMARY KEY,
  loan_id        TEXT NOT NULL REFERENCES loans(id),
  date           TEXT NOT NULL,
  amount         INTEGER NOT NULL,
  principal      INTEGER NOT NULL,
  interest       INTEGER NOT NULL,
  -- R18.3: an estimated split stays visually distinct from a confirmed one.
  estimated      INTEGER NOT NULL DEFAULT 0,
  kind           TEXT NOT NULL DEFAULT 'instalment'
                 CHECK (kind IN ('instalment','prepayment','extra','charge','foreclosure')),
  transaction_id TEXT REFERENCES transactions(id),
  note           TEXT,
  created_at     TEXT NOT NULL,
  created_by     TEXT REFERENCES members(id)
);
CREATE INDEX idx_loan_payments ON loan_payments(loan_id, date);

-- R18.8 · Loan reconciliation against a lender statement.
--
-- Drift (R18.4) is only meaningful against a balance the *lender* stated.
-- Comparing the projection to our own ledger would report every extra payment
-- as drift, which is the household doing something deliberate rather than the
-- projection going wrong.
CREATE TABLE loan_statements (
  id                 TEXT PRIMARY KEY,
  loan_id            TEXT NOT NULL REFERENCES loans(id),
  as_of              TEXT NOT NULL,
  lender_outstanding INTEGER NOT NULL,
  interest_paid_ytd  INTEGER,
  instalments_remaining INTEGER,
  -- The app's own figure at the time, kept so the drift can be reasoned about.
  app_outstanding    INTEGER NOT NULL,
  resolved           INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  created_by         TEXT REFERENCES members(id)
);
CREATE INDEX idx_loan_statements ON loan_statements(loan_id, as_of);
`,
  },
  {
    name: "0003-goals",
    sql: `
--------------------------------------------------------------------------------
-- F11 · Goals (piggy banks).
--
-- A goal holds no money of its own. Progress is the combined balance of the
-- categories it is linked to, so the goal screen and the budget screen can
-- never report different figures for the same rupees.
--------------------------------------------------------------------------------

CREATE TABLE goals (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  target_amount INTEGER NOT NULL,
  target_date   TEXT,
  note          TEXT,
  completed_at  TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id)
);

-- F11.1: one or more categories, whose combined balance measures progress.
CREATE TABLE goal_categories (
  goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (goal_id, category_id)
);
CREATE INDEX idx_goal_categories ON goal_categories(category_id);

`,
  },
  {
    name: "0004-assets",
    sql: `
--------------------------------------------------------------------------------
-- F19 · Assets, holdings and net worth · F20 · Multi-currency (07).
--
-- R30 is what makes this safe to have: asset accounts are Tracking accounts,
-- so their value can never reach Ready to Assign (FW1), and no table here is
-- ever read by the budget engine.
--------------------------------------------------------------------------------

-- R24.6: identified by provider symbol AND ISIN where available, so changing
-- price provider does not orphan the holding.
CREATE TABLE instruments (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL
                CHECK (kind IN ('mutual-fund','equity','etf','bond','commodity','other')),
  symbol        TEXT,
  isin          TEXT,
  currency      TEXT NOT NULL DEFAULT 'INR',
  provider      TEXT NOT NULL DEFAULT 'manual'
                CHECK (provider IN ('mfapi','alphavantage','manual')),
  -- R26.6: an instrument may be pinned to manual pricing permanently.
  manual_only   INTEGER NOT NULL DEFAULT 0,
  -- P4: refresh cadence differs by class; equities burn a scarce quota.
  refresh       TEXT NOT NULL DEFAULT 'daily'
                CHECK (refresh IN ('daily','weekly','never')),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_instruments_isin ON instruments(isin);

CREATE TABLE holdings (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  note          TEXT,
  closed_at     TEXT,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_holdings_unique ON holdings(account_id, instrument_id)
  WHERE closed_at IS NULL;

-- R25.1: every purchase creates a lot, and lots are never merged.
CREATE TABLE lots (
  id          TEXT PRIMARY KEY,
  holding_id  TEXT NOT NULL REFERENCES holdings(id),
  trade_date  TEXT NOT NULL,
  -- Integer milliunits (1e-3), per R24.3.
  units       INTEGER NOT NULL,
  -- Integer micro-rupees (1e-6) per unit; a NAV carries five decimals.
  price       INTEGER NOT NULL,
  fees        INTEGER NOT NULL DEFAULT 0,
  -- Paise, including capitalised fees (R24.5).
  cost        INTEGER NOT NULL,
  -- R33.1: frozen at trade date and never revalued (FW8).
  fx_rate     REAL,
  -- The transaction that paid for it, so FW4's transfer is traceable.
  transaction_id TEXT REFERENCES transactions(id),
  closed_at   TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_lots_holding ON lots(holding_id, trade_date);

-- R27 · Sales, dividends and corporate actions. Kept apart from lots because
-- a realised gain is a fact about the past, not a position.
CREATE TABLE holding_events (
  id            TEXT PRIMARY KEY,
  holding_id    TEXT NOT NULL REFERENCES holdings(id),
  date          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN
                  ('sale','dividend','dividend-reinvested','split','bonus',
                   'merger','rights','return-of-capital')),
  units         INTEGER,
  price         INTEGER,
  amount        INTEGER,
  -- R27.4: realised gains are never folded into an unlabelled "gain".
  realised_gain INTEGER,
  ratio         REAL,
  detail_json   TEXT,
  transaction_id TEXT REFERENCES transactions(id),
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id)
);
CREATE INDEX idx_holding_events ON holding_events(holding_id, date);

-- R26.7: a price history, so portfolio value over time is real history rather
-- than today's price applied backwards.
CREATE TABLE prices (
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  -- R26.2/R26.8: the date the price was actually published, never interpolated.
  as_of         TEXT NOT NULL,
  price         INTEGER NOT NULL,
  source        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  PRIMARY KEY (instrument_id, as_of)
);

-- P3: every fetch is logged, which is what makes a bad number explainable
-- three months later.
CREATE TABLE price_fetches (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id TEXT REFERENCES instruments(id),
  provider      TEXT NOT NULL,
  requested_at  TEXT NOT NULL,
  status        TEXT NOT NULL,
  detail        TEXT
);
CREATE INDEX idx_price_fetches ON price_fetches(provider, requested_at);

-- R32 · FX rates, with publication dates and full history (R32.6), because
-- historical net worth cannot be recomputed without it.
CREATE TABLE fx_rates (
  base          TEXT NOT NULL,
  quote         TEXT NOT NULL,
  as_of         TEXT NOT NULL,
  rate          REAL NOT NULL,
  source        TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  PRIMARY KEY (base, quote, as_of)
);

-- R23.2 · A manually valued asset stores a dated history, not one mutable
-- number. Net worth over time is meaningless otherwise.
CREATE TABLE asset_valuations (
  id          TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id),
  as_of       TEXT NOT NULL,
  value       INTEGER NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  created_by  TEXT REFERENCES members(id)
);
CREATE INDEX idx_asset_valuations ON asset_valuations(account_id, as_of);

-- R29.2 · A dated net worth history, snapshotted at least monthly, so the
-- trend is real rather than reconstructed from today's prices.
CREATE TABLE net_worth_snapshots (
  as_of             TEXT PRIMARY KEY,
  cash              INTEGER NOT NULL,
  investments       INTEGER NOT NULL,
  other_assets      INTEGER NOT NULL,
  credit_cards      INTEGER NOT NULL,
  loans             INTEGER NOT NULL,
  net_worth         INTEGER NOT NULL,
  -- R29.1: the staleness of its worst input, so the figure carries its caveat.
  worst_price_date  TEXT,
  created_at        TEXT NOT NULL
);
`,
  },
  {
    name: "0005-rule-reasons",
    sql: `
--------------------------------------------------------------------------------
-- N9 · A proposed rule must say what it was inferred from.
--
-- The reason was previously written only to the event log, which meant Review
-- showed "Swiggy → Eating out" with no way to see why. That presents a
-- heuristic as a fact — exactly what N9 forbids. It is stored on the rule so
-- the sentence sits next to the button that acts on it.
--------------------------------------------------------------------------------

ALTER TABLE rules ADD COLUMN because TEXT;
`,
  },
  {
    name: "0006-cas-source-refs",
    sql: `
--------------------------------------------------------------------------------
-- 09 §6.2 · A CAS restates months it has already reported, so importing one
-- must reconcile rather than duplicate.
--
-- Matching a statement row against a lot by trade date and units looks
-- sufficient and is not: R25.4 splits a lot on a partial sale, so the original
-- 500-unit purchase is a 400-unit residual by the time the next statement
-- arrives, and the row that created it no longer matches anything. The row's
-- identity has to be *recorded*, not inferred from state that legitimately
-- changes underneath it.
--------------------------------------------------------------------------------

ALTER TABLE lots ADD COLUMN source_ref TEXT;
ALTER TABLE holding_events ADD COLUMN source_ref TEXT;

CREATE INDEX idx_lots_source_ref ON lots(source_ref);
CREATE INDEX idx_holding_events_source_ref ON holding_events(source_ref);
`,
  },
  {
    name: "0007-month-close",
    sql: `
--------------------------------------------------------------------------------
-- 08 S5 · The month-close ritual, adopted at P1 by Q26.
--
-- Note what is *not* here: nothing that locks a month. R13's rollover is
-- derived arithmetic rather than a job, and R7.g keeps every past month
-- editable. A close records that a human looked at the month and took a net
-- worth snapshot; it is a statement about attention, not a state transition.
-- The figures are stored so the history reads back without recomputing four
-- years of ledger, not because they are authoritative — they are not
-- (R7.g.1).
--------------------------------------------------------------------------------

CREATE TABLE month_closes (
  month     TEXT PRIMARY KEY,
  closed_at TEXT NOT NULL,
  closed_by TEXT REFERENCES members(id),
  note      TEXT,
  income    INTEGER NOT NULL DEFAULT 0,
  spending  INTEGER NOT NULL DEFAULT 0,
  assigned  INTEGER NOT NULL DEFAULT 0
);

-- F14.2 · Every notification type is individually toggleable per member.
-- A row means "off": the useful default is on, and a member who has never
-- touched settings should get the digest.
CREATE TABLE digest_mutes (
  member_id TEXT NOT NULL REFERENCES members(id),
  kind      TEXT NOT NULL,
  muted_at  TEXT NOT NULL,
  PRIMARY KEY (member_id, kind)
);
`,
  },
  {
    name: "0008-price-fetch-log",
    sql: `
--------------------------------------------------------------------------------
-- 07 P3 · "Every fetch MUST record: instrument, provider, request time,
-- response status, **and the price returned**. This log is what makes a bad
-- number explainable three months later."
--
-- The price and its publication date were the two the table was missing, which
-- is precisely the pair that makes the log answer the question it exists for:
-- not "did the call succeed" but "where did that number come from". The class
-- is here so P4's per-class cadence can ask when it last ran.
--------------------------------------------------------------------------------

ALTER TABLE price_fetches ADD COLUMN class TEXT;
ALTER TABLE price_fetches ADD COLUMN price INTEGER;
ALTER TABLE price_fetches ADD COLUMN as_of TEXT;

CREATE INDEX idx_price_fetches_class ON price_fetches(class, requested_at);
`,
  },
  {
    name: "0009-family-loans",
    sql: `
--------------------------------------------------------------------------------
-- 10 §3.5 · F2.10, FL1-FL9 · Private lending within the family.
--
-- What is NOT in this table is the point: there is no balance column. FL2
-- makes the outstanding figure derived from dated advances and repayments,
-- which are ordinary transfers against the account below — that is the entire
-- difference between this and a Tracking account, and the reason the subtype
-- exists rather than a note in a memo field.
--
-- There is also no rate, no tenure and no schedule. FL5: these arrangements
-- are made as an agreed total ("give me back Rs 55,000"), and 06's
-- amortisation machinery has nothing to say about them.
--------------------------------------------------------------------------------

CREATE TABLE family_loans (
  id            TEXT PRIMARY KEY,
  -- The Tracking account holding the transfers. FW1 keeps it out of the budget.
  account_id    TEXT NOT NULL REFERENCES accounts(id),
  -- FL1: a name, not a member. The other side is usually not in the household.
  counterparty  TEXT NOT NULL,
  direction     TEXT NOT NULL CHECK (direction IN ('lent','borrowed')),
  -- FL5: an agreed total, never a rate.
  agreed_total  INTEGER,
  note          TEXT,
  started_at    TEXT NOT NULL,
  closed_at     TEXT,
  -- FL7: the honest end state, and the transaction that recorded it.
  written_off_at           TEXT,
  write_off_transaction_id TEXT REFERENCES transactions(id),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_family_loans_account ON family_loans(account_id);
`,
  },
  {
    name: "0010-statement-identity",
    sql: `
--------------------------------------------------------------------------------
-- 10 §3.6 · What statement passwords are derived from.
--
-- This table exists because Indian banks do not let you choose a statement
-- password: each derives it from your name, your date of birth or your PAN,
-- and every bank picks differently. Unattended fetching (04 §3.4) is
-- impossible without holding those three values.
--
-- **It reverses PR5**, which says statement passwords are used in memory for a
-- single import and never persisted. Storing the ingredients is storing the
-- password. That reversal is deliberate, opt-in, and recorded in 10 §3.6 with
-- its cost; it is not an oversight.
--
-- Stored in the clear, consistent with 08 S9: that decision declined
-- database encryption at rest on the reasoning that the key must live where
-- the app can read it, and chose to encrypt the *backups* instead. Adding
-- bespoke field encryption here would be exactly the key-management step S9
-- rejected, for the same little benefit.
--
-- Two things this table is NOT allowed to do, enforced in code:
--   · appear in an export (F15 exports the budget; this is not budget data,
--     and an export travels)
--   · appear in the event log or any log line
--------------------------------------------------------------------------------

CREATE TABLE statement_identity (
  member_id TEXT PRIMARY KEY REFERENCES members(id),
  -- As printed on the statement: the "first four letters" rule uses this.
  name      TEXT NOT NULL,
  pan       TEXT,
  -- DDMMYYYY, the form every bank's own instructions use.
  dob       TEXT,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    name: "0011-statement-identity-mobile",
    sql: `
--------------------------------------------------------------------------------
-- 10 §3.6 · SBI's account statement derives its password from the last five
-- digits of the registered mobile number plus the date of birth. That is the
-- only rule that needs a mobile, so it is added rather than assumed — and, like
-- every other field in this table, it never leaves the server (PR5.3).
--------------------------------------------------------------------------------
ALTER TABLE statement_identity ADD COLUMN mobile TEXT;
`,
  },
  {
    name: "0012-asset-allocation",
    sql: `
--------------------------------------------------------------------------------
-- 07 F19.11 · Asset allocation by class (MUST) and by geography (SHOULD).
--
-- The instrument's *kind* — 'mutual-fund', 'equity' — does not answer the
-- allocation question: a mutual fund is equity or debt or gold, and grouping
-- by kind would report a portfolio as "100% mutual-fund". So class is stored
-- separately, defaulted from kind where the kind decides it (an ETF is equity)
-- and left null where it does not (a mutual fund needs classifying). N9: an
-- unclassified holding is shown as unclassified, never guessed into a bucket.
--
-- Region carries the F20 geography split, kept orthogonal to class so an
-- international equity fund is both.
--------------------------------------------------------------------------------

ALTER TABLE instruments ADD COLUMN asset_class TEXT;
ALTER TABLE instruments ADD COLUMN region TEXT;

-- Seed the classes the kind already determines. Mutual funds and 'other' stay
-- null until the household sets them.
UPDATE instruments SET asset_class = 'equity' WHERE kind IN ('equity','etf');
UPDATE instruments SET asset_class = 'debt'   WHERE kind = 'bond';
UPDATE instruments SET asset_class = 'gold'   WHERE kind = 'commodity';
`,
  },
  {
    name: "0013-gmail-connection",
    sql: `
--------------------------------------------------------------------------------
-- 04 §3.4 · Gmail ingestion — the stored connection.
--
-- One mailbox per member ("one member's mailbox at a time"). The refresh token
-- is a secret at rest granting read access to the mailbox, held under the same
-- discipline as statement_identity: never exported (F15), never logged (R37),
-- and deleted on revocation. The scope is gmail.readonly and nothing broader;
-- message bodies are never stored — only the fields extracted into the ledger.
--
-- last_history_id / last_fetched_at let a fetch resume where it left off, so a
-- daily poll re-reads only what is new.
--------------------------------------------------------------------------------

CREATE TABLE gmail_connections (
  member_id       TEXT PRIMARY KEY REFERENCES members(id),
  email           TEXT NOT NULL,
  refresh_token   TEXT NOT NULL,
  scope           TEXT NOT NULL,
  connected_at    TEXT NOT NULL,
  last_fetched_at TEXT,
  last_history_id TEXT
);
`,
  },
  {
    name: "0014-attachments",
    sql: `
--------------------------------------------------------------------------------
-- Q10 / F4.5 · Receipt attachments on a transaction.
--
-- The bytes live here, as a BLOB, not on a parallel disk tree. On a one-box
-- homelab (Q8) that is the simplest thing that satisfies Q10's two demands at
-- once: the backup is a copy of this database, so an attachment is backed up
-- automatically and "counts toward backup size"; and it is a row, so it counts
-- toward the restore-verification control totals (R40.2) with no special
-- handling.
--
-- Server-only and never cached on the device (R35): every view is a fresh
-- fetch served with no-store. There is no offline access to a receipt.
--
-- sha256 is stored so an identical re-upload is recognised, and so a corrupted
-- restore is detectable byte-for-byte, not merely by row count.
--------------------------------------------------------------------------------

CREATE TABLE attachments (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  filename       TEXT NOT NULL,
  mime           TEXT NOT NULL,
  size           INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  bytes          BLOB NOT NULL,
  uploaded_by    TEXT REFERENCES members(id),
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_attachments_txn ON attachments(transaction_id);
`,
  },
  {
    name: "0015-loan-moratorium",
    sql: `
--------------------------------------------------------------------------------
-- 06 R16 M3/M4 · How many months a loan's moratorium runs.
--
-- The interest_model already distinguishes the two moratorium kinds (serviced
-- vs capitalised); this is the length. Zero for a loan with no moratorium,
-- which is every loan the household currently holds — the column exists so an
-- under-construction or education loan can be modelled when one is taken.
--------------------------------------------------------------------------------
ALTER TABLE loans ADD COLUMN moratorium_months INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    name: "0016-card-statements",
    sql: `
--------------------------------------------------------------------------------
-- 02 F2.3 / 06 R6 · A credit card's statement.
--
-- A card's billing cycle is not the calendar month, and the app cannot infer
-- it — the statement date and due date are entered from the statement itself,
-- with the statemented balance. Funding advice keys off the most recent one
-- rather than the month boundary: the cash to clear the *statement* must be set
-- aside by the *due date*, whatever days those fall on.
--
-- The balance is stored in paise as a positive number (what is owed). The
-- minimum due is optional — recorded when known so the app can warn if only the
-- minimum is funded, never to encourage paying just the minimum.
--------------------------------------------------------------------------------
CREATE TABLE card_statements (
  id            TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id),
  statement_date TEXT NOT NULL,
  due_date      TEXT NOT NULL,
  amount        INTEGER NOT NULL,
  minimum_due   INTEGER,
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id)
);
CREATE INDEX idx_card_statements ON card_statements(account_id, statement_date);
`,
  },
  {
    name: "0017-request-failures",
    sql: `
--------------------------------------------------------------------------------
-- B66 · Request failures, so a 500 is visible after the fact.
--
-- job_runs records what the scheduled jobs did, and the health page counted
-- failures from it — but a route that threw was recorded nowhere at all. In
-- production the request log line is debug and filtered out, and onError
-- handled the error before the server's error branch could log it, so a 500
-- produced no output and no signal on the one page you open when something is
-- wrong. This table is the record; the health page reads it alongside job_runs.
--
-- S7 applies as everywhere else: a path and a message, never a body and never a
-- financial value.
--------------------------------------------------------------------------------
CREATE TABLE request_failures (
  id        TEXT PRIMARY KEY,
  at        TEXT NOT NULL,
  method    TEXT NOT NULL,
  path      TEXT NOT NULL,
  status    INTEGER NOT NULL,
  message   TEXT,
  stack     TEXT
);
CREATE INDEX idx_request_failures ON request_failures(at);

--------------------------------------------------------------------------------
-- B67 · Two tables nothing can ever write.
--
-- autoassign_rules was the store behind the original rule-driven auto-assign.
-- That was replaced by funding straight to each category's target, and the
-- replacement reads targets. No code has inserted into this table since; it
-- was read by a loader nothing called, feeding an engine function nothing
-- reached. saved_views was never referenced by any code at all.
--
-- Both were still exported in every backup and still counted in control totals,
-- which is the cost of keeping a table that cannot hold anything.
--------------------------------------------------------------------------------
DROP TABLE IF EXISTS autoassign_rules;
DROP TABLE IF EXISTS saved_views;
`,
  },
  {
    name: "0018-month-rollups",
    sql: `
--------------------------------------------------------------------------------
-- B74 · Per-month rollups, so old history costs months rather than rows.
--
-- The budget is derived from the whole ledger, every time, which is what makes
-- R7.g possible: edit any past month and every figure since re-derives with no
-- stored total to go stale. The cost is that opening the budget scans every
-- transaction the household has ever made. Measured: 41ms at five years, 389ms
-- at twenty.
--
-- A month more than six months old is one nobody is still entering receipts
-- into, so its aggregate is computed once and kept here. Recent months are
-- still derived live on every request, and an edit to a sealed month simply
-- drops that month's rollup and it is recomputed on the next read.
--
-- The invalidation is a trigger rather than a call in the domain layer, which
-- is the whole point: there is no code path — an import, a rule, a repair
-- script, a future feature nobody has written yet — that can change a
-- transaction without the rollup for its month disappearing in the same
-- statement. A cache that code has to remember to clear is the bug this
-- codebase spends most of its effort avoiding.
--------------------------------------------------------------------------------
CREATE TABLE month_rollups (
  month       TEXT NOT NULL,
  -- Which of the engine's facts this row carries.
  fact        TEXT NOT NULL CHECK (fact IN ('categorised','account-flow','transfer-flow')),
  -- Empty string rather than NULL: SQLite treats NULLs in a primary key as
  -- distinct, which would silently allow duplicates.
  category_id TEXT NOT NULL DEFAULT '',
  account_id  TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT '',
  amount      INTEGER NOT NULL,
  PRIMARY KEY (month, fact, category_id, account_id)
) WITHOUT ROWID;

-- A month with no activity at all has no rows, which is indistinguishable from
-- a month that has not been computed. This says which months are done.
CREATE TABLE month_rollup_state (
  month    TEXT PRIMARY KEY,
  built_at TEXT NOT NULL
);

CREATE TRIGGER trg_rollup_tx_insert AFTER INSERT ON transactions
BEGIN
  DELETE FROM month_rollups      WHERE month = substr(NEW.date, 1, 7);
  DELETE FROM month_rollup_state WHERE month = substr(NEW.date, 1, 7);
END;

-- An update can move a transaction between months, so both ends are dropped.
CREATE TRIGGER trg_rollup_tx_update AFTER UPDATE ON transactions
BEGIN
  DELETE FROM month_rollups      WHERE month IN (substr(OLD.date, 1, 7), substr(NEW.date, 1, 7));
  DELETE FROM month_rollup_state WHERE month IN (substr(OLD.date, 1, 7), substr(NEW.date, 1, 7));
END;

CREATE TRIGGER trg_rollup_tx_delete AFTER DELETE ON transactions
BEGIN
  DELETE FROM month_rollups      WHERE month = substr(OLD.date, 1, 7);
  DELETE FROM month_rollup_state WHERE month = substr(OLD.date, 1, 7);
END;

-- A split carries its own category and amount, and its month comes from the
-- transaction it belongs to.
CREATE TRIGGER trg_rollup_split_insert AFTER INSERT ON transaction_splits
BEGIN
  DELETE FROM month_rollups WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id = NEW.transaction_id);
  DELETE FROM month_rollup_state WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id = NEW.transaction_id);
END;

CREATE TRIGGER trg_rollup_split_update AFTER UPDATE ON transaction_splits
BEGIN
  DELETE FROM month_rollups WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id));
  DELETE FROM month_rollup_state WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id IN (OLD.transaction_id, NEW.transaction_id));
END;

CREATE TRIGGER trg_rollup_split_delete AFTER DELETE ON transaction_splits
BEGIN
  DELETE FROM month_rollups WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id = OLD.transaction_id);
  DELETE FROM month_rollup_state WHERE month IN
    (SELECT substr(date, 1, 7) FROM transactions WHERE id = OLD.transaction_id);
END;

-- An account's kind decides which bucket its every transaction falls in, and
-- its opening balance reaches RTA as income. Either changing re-colours history
-- wholesale, so the safe answer is to drop everything and rebuild.
CREATE TRIGGER trg_rollup_account_update AFTER UPDATE ON accounts
WHEN OLD.kind <> NEW.kind
  OR OLD.opening_balance <> NEW.opening_balance
  OR OLD.opening_date <> NEW.opening_date
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;

CREATE TRIGGER trg_rollup_account_insert AFTER INSERT ON accounts
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
`,
  },
  {
    name: "0019-rollup-balances",
    sql: `
--------------------------------------------------------------------------------
-- B74 · The rollup also carries account balances now.
--
-- A balance is the sum of every transaction ever recorded against an account,
-- which was the other place a long history was paid for on every page load.
-- It reads from the same sealed months as the budget facts, so it needs a
-- fourth value in the fact column.
--
-- The table is dropped and recreated rather than altered: it holds nothing but
-- a cache of figures derived from the ledger, so throwing it away costs one
-- rebuild on the next read and is the safest way to change its shape. Doing it
-- as a new migration rather than editing the last one means a database that
-- already ran 0018 is corrected too.
--------------------------------------------------------------------------------
DROP TABLE IF EXISTS month_rollups;

CREATE TABLE month_rollups (
  month       TEXT NOT NULL,
  fact        TEXT NOT NULL
              CHECK (fact IN ('categorised','account-flow','transfer-flow','balance')),
  category_id TEXT NOT NULL DEFAULT '',
  account_id  TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT '',
  amount      INTEGER NOT NULL,
  PRIMARY KEY (month, fact, category_id, account_id, kind)
) WITHOUT ROWID;

-- Everything sealed so far predates the balance rows, so it all rebuilds.
DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0020-drop-payee-default-category",
    sql: `
--------------------------------------------------------------------------------
-- B82 · payees.default_category_id, which nothing ever wrote or read.
--
-- The intent was clearly that a payee should remember where its money goes, and
-- that turned out to be answerable without storing anything: payeeStats already
-- derives the usual category from the transactions themselves, which cannot
-- drift from the ledger and needs no screen to maintain. The add form now uses
-- that.
--
-- A stored override would be a second, quieter answer to the same question, and
-- the first thing a household would notice is the two disagreeing.
--------------------------------------------------------------------------------
ALTER TABLE payees DROP COLUMN default_category_id;
`,
  },
  {
    name: "0021-rollup-credit-unfiled",
    sql: `
--------------------------------------------------------------------------------
-- B97 · A fifth fact: card charges nobody has filed yet.
--
-- The payment envelope holds money a category gave up in order to meet a card's
-- debt. An unreviewed charge gave nothing up, so it must not raise the envelope
-- — and while it did, the accounting identity was out by the amount of every
-- card transaction sitting in the review queue.
--
-- Dropped and recreated rather than altered, as in 0019: the table is a cache
-- of figures derived from the ledger, so throwing it away costs one rebuild.
--------------------------------------------------------------------------------
DROP TABLE IF EXISTS month_rollups;

CREATE TABLE month_rollups (
  month       TEXT NOT NULL,
  fact        TEXT NOT NULL
              CHECK (fact IN ('categorised','account-flow','transfer-flow','balance','credit-unfiled')),
  category_id TEXT NOT NULL DEFAULT '',
  account_id  TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT '',
  amount      INTEGER NOT NULL,
  PRIMARY KEY (month, fact, category_id, account_id, kind)
) WITHOUT ROWID;

DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0022-account-holder",
    sql: `
--------------------------------------------------------------------------------
-- H2 · Whose account is this
--------------------------------------------------------------------------------
-- Every account still funds the one shared budget — that is 02 §3 and it does
-- not move. This records *whose* account it is, which a household with two
-- current accounts and four cards knows perfectly well and previously could not
-- tell the app.
--
-- Deliberately nullable and deliberately inert: nothing in the engine reads it.
-- An account with a holder and an account without one behave identically, so a
-- household that does not care never has to fill it in.
ALTER TABLE accounts ADD COLUMN holder_member_id TEXT REFERENCES members(id);
`,
  },
  {
    name: "0023-account-visibility",
    sql: `
--------------------------------------------------------------------------------
-- H2.2 · Private accounts
--------------------------------------------------------------------------------
-- Only a Tracking account may be private, and the reason is arithmetic rather
-- than policy. Ready to Assign is a sum over every Budget account, so hiding one
-- while showing the total publishes it anyway: subtract the visible balances
-- from Ready to Assign plus what is assigned, and the hidden figure falls out.
-- Tracking accounts fund nothing (FW1) and appear in no shared total the engine
-- computes, so they can be hidden without lying about it.
--
-- The CHECK enforces that. It is not a convention someone can quietly break in
-- a later migration.
ALTER TABLE accounts ADD COLUMN visibility TEXT NOT NULL DEFAULT 'household'
  CHECK (visibility IN ('household','private'));
`,
  },
  {
    name: "0024-budgets",
    sql: `
--------------------------------------------------------------------------------
-- 15 · Budgets — the unit that owns money
--------------------------------------------------------------------------------
-- A budget is what an account's money belongs to and what an envelope lives in.
-- Exactly one household budget, and at most one personal budget per member.
--
-- This migration deliberately changes no behaviour. Every existing account and
-- every existing envelope lands in the household budget, so a household that
-- never touches the feature keeps precisely the app it had. The riskiest part
-- of 15 is this backfill, and it is done first while nothing depends on it.
CREATE TABLE budgets (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('household','personal')),
  -- Null for the household budget; the owner for a personal one.
  member_id  TEXT REFERENCES members(id),
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((kind = 'household') = (member_id IS NULL))
);

-- SQLite treats NULLs as distinct in a UNIQUE constraint, so "exactly one
-- household" and "one personal each" both need partial indexes rather than a
-- table constraint.
CREATE UNIQUE INDEX idx_budgets_one_household ON budgets(kind) WHERE kind = 'household';
CREATE UNIQUE INDEX idx_budgets_member ON budgets(member_id) WHERE member_id IS NOT NULL;

-- Tracking accounts stay null: FW1 keeps them out of every budget, which is why
-- loans and assets need no change at all.
ALTER TABLE accounts        ADD COLUMN budget_id TEXT REFERENCES budgets(id);
ALTER TABLE category_groups ADD COLUMN budget_id TEXT REFERENCES budgets(id);
ALTER TABLE categories      ADD COLUMN budget_id TEXT REFERENCES budgets(id);

INSERT INTO budgets (id, kind, member_id, name, created_at)
VALUES ('budget-household', 'household', NULL, 'Household', datetime('now'));

UPDATE accounts        SET budget_id = 'budget-household' WHERE kind IN ('budget','credit');
UPDATE category_groups SET budget_id = 'budget-household';
UPDATE categories      SET budget_id = 'budget-household';

CREATE INDEX idx_accounts_budget   ON accounts(budget_id);
CREATE INDEX idx_categories_budget ON categories(budget_id);
`,
  },
  {
    name: "0025-budget-scoped-state",
    sql: `
--------------------------------------------------------------------------------
-- 15 · The remaining per-budget state
--------------------------------------------------------------------------------
-- Held money and a closed month belong to one budget, not to the household in
-- general. Both backfill to the household budget, so nothing changes today.
ALTER TABLE held_for_next_month ADD COLUMN budget_id TEXT REFERENCES budgets(id);
ALTER TABLE month_closes        ADD COLUMN budget_id TEXT REFERENCES budgets(id);

UPDATE held_for_next_month SET budget_id = 'budget-household';
UPDATE month_closes        SET budget_id = 'budget-household';

-- The rollup now records which account a transfer leg moved, so a sealed month
-- can be read back for one budget. Existing rows predate that column being
-- populated, so the cache is emptied and rebuilt rather than left half-right.
DELETE FROM month_rollups;
DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0026-private-personal-accounts",
    rebuildsTable: true,
    sql: `
--------------------------------------------------------------------------------
-- H2.2a · Privacy follows the budget
--------------------------------------------------------------------------------
-- 0023 forbade a private Budget or Credit account, and was right while every
-- account sat in the one household budget: Ready to Assign summed it, so hiding
-- it published it by subtraction.
--
-- With personal budgets that stops being true. The household budget never sums a
-- personal account — it sums only what its owner has committed (15 §3.3) — so a
-- private account in a personal budget publishes nothing. SQLite cannot alter a
-- CHECK in place, so the table is rebuilt.
--
-- Rebuilding a table half the schema points at needs one more thing: with
-- foreign_keys ON, DROP TABLE accounts is an implicit DELETE of every row, and
-- every transaction, card and reconciliation referencing one of them raises a
-- violation. PRAGMA foreign_keys cannot be changed inside a transaction and
-- every migration runs in one, so defer the checking instead — by COMMIT the
-- table is back under its own name with all its rows, and the check passes.
-- Found the way it should be: this migration failed on a real database with
-- data in it while passing on every empty one in the test suite. The runner
-- turns foreign_keys off around a migration marked rebuildsTable, and checks
-- for real orphans before it commits.
CREATE TABLE accounts_new (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  nickname         TEXT,
  kind             TEXT NOT NULL CHECK (kind IN ('budget','credit','tracking')),
  subtype          TEXT NOT NULL,
  institution      TEXT,
  last4            TEXT,
  currency         TEXT NOT NULL DEFAULT 'INR',
  opening_balance  INTEGER NOT NULL DEFAULT 0,
  opening_date     TEXT NOT NULL,
  statement_day    INTEGER,
  due_day          INTEGER,
  credit_limit     INTEGER,
  sort             INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  created_by       TEXT,
  closed_at        TEXT,
  holder_member_id TEXT REFERENCES members(id),
  budget_id        TEXT REFERENCES budgets(id),
  visibility       TEXT NOT NULL DEFAULT 'household'
                   CHECK (visibility IN ('household','private')),
  -- The rule, restated: private is allowed for a Tracking account, or for one
  -- whose budget is somebody's own. Never for an account in the household
  -- budget, where the household's own Ready to Assign would give it away.
  CHECK (
    visibility = 'household'
    OR kind = 'tracking'
    OR (budget_id IS NOT NULL AND budget_id <> 'budget-household')
  )
);

INSERT INTO accounts_new
  SELECT id, name, nickname, kind, subtype, institution, last4, currency,
         opening_balance, opening_date, statement_day, due_day, credit_limit,
         sort, created_at, created_by, closed_at, holder_member_id, budget_id,
         visibility
    FROM accounts;

DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;

CREATE INDEX idx_accounts_budget ON accounts(budget_id);

-- DROP TABLE takes the table's triggers with it, and 0018's rollup
-- invalidation lives on this one. Without these two the cache would go stale
-- the moment an account was added or its kind changed, which is precisely the
-- disagreement B74's test exists to catch — and did.
CREATE TRIGGER trg_rollup_account_update AFTER UPDATE ON accounts
WHEN OLD.kind <> NEW.kind
  OR OLD.opening_balance <> NEW.opening_balance
  OR OLD.opening_date <> NEW.opening_date
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;

CREATE TRIGGER trg_rollup_account_insert AFTER INSERT ON accounts
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
`,
  },
  {
    name: "0027-household-commitment-envelope",
    sql: `
--------------------------------------------------------------------------------
-- 15 §3 · Committing money to the household without moving any
--------------------------------------------------------------------------------
-- An envelope in a personal budget whose purpose is the household's budget.
-- Assigning to it commits that money; no cash leaves the account holding it,
-- which is what lets a private account fund shared spending without publishing
-- its balance (15 §3.3).
--
-- The claim the household sees is the sum of these envelopes' balances. It is
-- derived, never stored, so there is no second ledger to keep in step — the
-- same reasoning that makes a card's payment envelope trustworthy (R6).
ALTER TABLE categories ADD COLUMN commits_to_budget_id TEXT REFERENCES budgets(id);

-- One envelope per pair of budgets. Two envelopes both committing to the
-- household would double-count the claim, and nothing downstream could tell.
CREATE UNIQUE INDEX idx_categories_commitment
  ON categories(budget_id, commits_to_budget_id)
  WHERE commits_to_budget_id IS NOT NULL;

-- A commitment is money the other budget is counting on, so a change to one
-- invalidates the cached months of both. The rollup cache is all-or-nothing, so
-- clearing it is the whole of the invalidation.
CREATE TRIGGER trg_rollup_commitment_insert AFTER INSERT ON categories
WHEN NEW.commits_to_budget_id IS NOT NULL
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
`,
  },
  {
    name: "0028-every-envelope-has-a-budget",
    sql: `
--------------------------------------------------------------------------------
-- 15 · An envelope with no budget belongs to nobody, and is read by nobody
--------------------------------------------------------------------------------
-- 0024 put every existing row in the household budget, and four creators were
-- never told to do the same: a card's payment envelope, a loan's, the
-- Reconciliation envelope, and the blank-start group. Anything they made
-- afterwards had budget_id NULL, and every scoped read compares with "=", which
-- NULL never satisfies — so those envelopes and their assignments vanished from
-- the household's grid and from its identity, which failed by exactly their
-- balance.
--
-- The creators now set it. This puts right what they left behind: a payment
-- envelope joins its account's budget, a loan's joins the account that repays
-- it, and anything else joins the household's.
UPDATE categories
   SET budget_id = COALESCE(
     (SELECT a.budget_id FROM accounts a WHERE a.id = categories.payment_account_id),
     (SELECT a.budget_id FROM loans l
        LEFT JOIN accounts a ON a.id = l.repayment_account_id
       WHERE l.payment_category_id = categories.id),
     'budget-household'
   )
 WHERE budget_id IS NULL;

UPDATE category_groups
   SET budget_id = COALESCE(
     (SELECT c.budget_id FROM categories c
       WHERE c.group_id = category_groups.id AND c.budget_id IS NOT NULL
       LIMIT 1),
     'budget-household'
   )
 WHERE budget_id IS NULL;

-- A tracking account funds no budget (FW1), so a NULL there is correct and is
-- deliberately left alone. Every other account belongs somewhere.
UPDATE accounts
   SET budget_id = 'budget-household'
 WHERE budget_id IS NULL AND kind <> 'tracking';
`,
  },
  {
    name: "0029-rebuild-rollup-for-cross-budget-transfers",
    sql: `
--------------------------------------------------------------------------------
-- 15 §3.5 · "Internal to the budget" now means what it says
--------------------------------------------------------------------------------
-- A transfer leg was excluded from Ready to Assign whenever its other leg was a
-- Budget or Credit account, on the reasoning that the money never left the
-- budget. With one budget that was true. With two it was not: ₹5,000 moved from
-- a personal account to the joint one, and ₹8,400 paid toward a household card,
-- both left the payer's budget while being treated as though they had not.
--
-- The rule is now checked rather than assumed, so every cached month computed
-- under the old one is wrong. The rollup is a summary of the ledger and can
-- always be rebuilt from it, so it is simply emptied; the next read builds what
-- it needs.
DELETE FROM month_rollups;
DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0030-calling-it-even",
    sql: `
--------------------------------------------------------------------------------
-- 15 §4A · When one of you has put in more
--------------------------------------------------------------------------------
-- A balance between two budgets can end three ways, and only one of them is
-- letting something go. The first two need nothing stored — putting it down to
-- yourself is an ordinary move out of Ready to Assign, and picking it up is an
-- ordinary commitment. This table is the third.
--
-- 15 §4A.4 · What is given up is an expense for the one giving it and income for
-- the one receiving it, which is the rule writeOffFamilyLoan already encodes.
-- So each row means two things at once: the giving budget spends that amount from
-- the category named here, and the receiving budget's commitment envelope falls
-- by the same amount against income of the same amount. Both sets of books close
-- and neither gains a figure with no history behind it.
CREATE TABLE even_calls (
  id                 TEXT PRIMARY KEY,
  -- The month it is counted in, so it lands where the conversation happened.
  month              TEXT NOT NULL,
  -- The commitment envelope whose balance is being closed, and the direction is
  -- read from its sign: positive means the envelope's budget was behind.
  envelope_id        TEXT NOT NULL REFERENCES categories(id),
  -- The budget letting it go, and the envelope the expense lands in.
  giving_budget_id   TEXT NOT NULL REFERENCES budgets(id),
  giving_category_id TEXT NOT NULL REFERENCES categories(id),
  -- Always positive. Partial amounts are ordinary (15 §4A.5).
  amount             INTEGER NOT NULL CHECK (amount > 0),
  note               TEXT,
  created_at         TEXT NOT NULL,
  created_by         TEXT REFERENCES members(id)
);
CREATE INDEX idx_even_calls_month ON even_calls(month);
CREATE INDEX idx_even_calls_envelope ON even_calls(envelope_id);

-- It changes what two budgets' months say, so every cached month goes.
CREATE TRIGGER trg_rollup_even_call_insert AFTER INSERT ON even_calls
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
CREATE TRIGGER trg_rollup_even_call_delete AFTER DELETE ON even_calls
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
`,
  },
  {
    name: "0031-month-close-per-budget",
    rebuildsTable: true,
    sql: `
--------------------------------------------------------------------------------
-- 15 §6.1 · Each budget closes on its own
--------------------------------------------------------------------------------
-- The household month can close while a personal one is still open, and the
-- other way round. Coupling them would let one person's procrastination block
-- the other's ritual, which is the opposite of what the ritual is for.
--
-- So a close is identified by month *and* budget. Every close made until now was
-- a household one, because it was the only budget there was.
CREATE TABLE month_closes_new (
  month      TEXT NOT NULL,
  budget_id  TEXT NOT NULL REFERENCES budgets(id),
  closed_at  TEXT NOT NULL,
  closed_by  TEXT REFERENCES members(id),
  note       TEXT,
  income     INTEGER NOT NULL DEFAULT 0,
  spending   INTEGER NOT NULL DEFAULT 0,
  assigned   INTEGER NOT NULL DEFAULT 0,
  -- 15 §3 · What each member had committed when the month was closed, as JSON.
  -- A record of what was true then, not a figure anything derives from: the live
  -- numbers always come from the envelopes.
  commitments TEXT,
  PRIMARY KEY (month, budget_id)
);

INSERT INTO month_closes_new (month, budget_id, closed_at, closed_by, note, income, spending, assigned)
  SELECT month, 'budget-household', closed_at, closed_by, note, income, spending, assigned
    FROM month_closes;

DROP TABLE month_closes;
ALTER TABLE month_closes_new RENAME TO month_closes;
`,
  },
  {
    name: "0032-goals-belong-to-a-budget",
    sql: `
--------------------------------------------------------------------------------
-- 15 §6B · A goal is personal or shared, chosen once
--------------------------------------------------------------------------------
-- A goal is measured by its categories' balances (F11), so moving it between
-- budgets would move the meaning of money underneath a figure people have been
-- watching for months: the trip fund that was yours becomes the household's, and
-- the history stops describing the same thing. Creating a new goal in the other
-- budget and closing this one is honest about what happened; silently
-- re-pointing it is not.
--
-- So there is no edit path for this column, only a choice at creation. Every
-- goal that exists today was the household's, because the household's was the
-- only budget there was.
ALTER TABLE goals ADD COLUMN budget_id TEXT REFERENCES budgets(id);
UPDATE goals SET budget_id = 'budget-household' WHERE budget_id IS NULL;
CREATE INDEX idx_goals_budget ON goals(budget_id);
`,
  },
  {
    name: "0033-card-emi-conversion",
    sql: `
--------------------------------------------------------------------------------
-- 06 §7.4 · Converting a card purchase to EMI
--------------------------------------------------------------------------------
-- A card EMI is an ordinary loan with one thing worth recording that no other
-- loan has: which card the purchase was made on. An EMI converted on an add-on
-- belongs to the primary account and its instalments appear on that account's
-- statement, so the card matters for attribution even though the liability does
-- not move (09 §4, R6.c).
ALTER TABLE loans ADD COLUMN card_id TEXT REFERENCES cards(id);

-- And the charge that was converted, so the conversion can be traced back to the
-- purchase it came from rather than being an unexplained credit on the card.
ALTER TABLE loans ADD COLUMN converted_from_transaction_id TEXT REFERENCES transactions(id);
`,
  },
  {
    name: "0034-rescue-accounts-private-to-nobody",
    sql: `
--------------------------------------------------------------------------------
-- H2.2 · A thing private to nobody is a thing nobody can find
--------------------------------------------------------------------------------
-- "Private" filters on the holder: visible when holder_member_id matches the
-- viewer. With no holder it matches no member, so a private account with no
-- holder is invisible to every single person — including whoever set it, which
-- makes it unfixable through the app, because undoing it would require seeing it.
-- Everything hanging off such an account goes with it: its transactions, its
-- balance, and any schedule that pays from it.
--
-- The combination is refused now, in both directions. This rescues rows that
-- reached it before the guard existed, and the only recoverable choice is to make
-- them shared: the app cannot guess whose they were meant to be, and leaving them
-- hidden leaves money nobody can reach. A household that wanted one private can
-- set it again, this time saying whose.
UPDATE accounts
   SET visibility = 'household'
 WHERE visibility = 'private' AND holder_member_id IS NULL;
`,
  },
  {
    name: "0035-loans-remember-their-original-tenure",
    sql: `
--------------------------------------------------------------------------------
-- R19.1 / R20.2 · The tenure moves, so the original has to be kept
--------------------------------------------------------------------------------
-- Two of the choices a borrower actually gets to make change the tenure: a
-- prepayment applied by shortening the term, and a rate reset taken by keeping
-- the instalment. Until now neither was applied at all, because tenure_months
-- was the only tenure the loan had and it doubled as the baseline every lifetime
-- figure is measured against. Shortening it would have silently erased the very
-- saving the household had just bought: "instalments saved" is the projection
-- against the baseline, and moving both together always reads zero.
--
-- So the original is recorded once, here, and never moves again. tenure_months
-- becomes the live tenure, free to shorten or extend as the loan is actually
-- repaid, and R22's lifetime metrics keep comparing against the loan as it was
-- first scheduled -- which is the only comparison that means anything.
ALTER TABLE loans ADD COLUMN original_tenure_months INTEGER;
UPDATE loans SET original_tenure_months = tenure_months;
`,
  },
  {
    name: "0036-a-proposal-remembers-its-evidence",
    sql: `
--------------------------------------------------------------------------------
-- N9 · How many times the app saw the pattern it is proposing
--------------------------------------------------------------------------------
-- A proposal already states its evidence in words — "You've put Zomato in Going
-- out 4 times" — and three years of filing produces forty-three of them, shown
-- as one flat list in the order they happened to be written. Every one is
-- individually reasonable and collectively they are a wall: the eye stops at
-- four, and the proposal seen thirty-six times sits below the one seen three.
--
-- The count was in the sentence and nowhere a query could reach. Here it is, so
-- the strongest can lead and the rest can wait behind a number.
ALTER TABLE rules ADD COLUMN strength INTEGER;
`,
  },
  {
    name: "0037-one-line-can-happen-on-two-accounts",
    sql: `
--------------------------------------------------------------------------------
-- I5 · A row's identity belongs to its account
--------------------------------------------------------------------------------
-- A statement line's source id is a hash of date, amount, narration and
-- reference. Two accounts can produce the same four: "UPI/SWIGGY/4471" for
-- 450.00 on the 5th of August is one payment from the joint account and another
-- from a personal one, and a household with two accounts at the same bank hits
-- this the first time it imports both.
--
-- The pipeline already knew that. Its duplicate check is scoped to the account
-- being imported into, so it staged both rows — correctly — and then the
-- database refused the second with UNIQUE constraint failed, as a 500 with a SQL
-- message in it, leaving the row stuck in the queue with no way to approve it.
--
-- Two layers disagreeing about what makes a row unique. The pipeline was right:
-- the index is now scoped the same way it is.
DROP INDEX IF EXISTS idx_tx_source_id;
CREATE UNIQUE INDEX idx_tx_source_id ON transactions(account_id, source, source_id)
  WHERE source_id IS NOT NULL;
`,
  },
  {
    name: "0038-a-way-in-that-is-not-google",
    sql: `
--------------------------------------------------------------------------------
-- F1.6 · A household may sign in without an account somewhere else
--------------------------------------------------------------------------------
-- GOOGLE_CLIENT_ID was documented as configuration and was in practice
-- mandatory: /auth/google was the only door that opens in production, so
-- running this app on your own machine still meant registering a project with
-- a company and routing every sign-in through it. For an application whose
-- whole claim is that the data stays on your server, that was the one
-- dependency that contradicted it.
--
-- A password lives in its own table rather than a column on members, for two
-- reasons. It keeps the secret out of every query that reads a member — the
-- member row is selected on nearly every request, and a hash that is never
-- loaded cannot be logged, serialised into a view model or exported by
-- accident. And it makes "has no password" the absence of a row, so a
-- household using OIDC or Google never carries an empty credential.
CREATE TABLE member_passwords (
  member_id     TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  hash          TEXT NOT NULL,
  -- Set when an administrator assigns a password rather than the member
  -- choosing it, so the app can insist it is changed at first use.
  must_change   INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  -- Lockout is per credential, not per address: an attacker on a fresh IP each
  -- time must still not get unlimited guesses at one person's password.
  failed_count  INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT
);
`,
  },
  {
    name: "0039-what-the-tax-estimate-was-told",
    sql: `
--------------------------------------------------------------------------------
-- Q31 · The figures behind a tax estimate
--------------------------------------------------------------------------------
-- Document 02, N15 said this app must never compute a tax liability or a
-- deduction. That is deliberately reversed; the reasoning is in the decisions
-- log. What
-- the reversal does not change is that the estimate is arithmetic on numbers a
-- person supplies, so those numbers have to be stored somewhere they can be
-- corrected and kept year to year.
--
-- Per member and per financial year, because income tax in India is assessed
-- on an individual. A household figure would be meaningless, and worse, it
-- would mix one member's salary into another's estimate — exactly the kind of
-- leak the budget screens are careful about.
--
-- Amounts are paise, like everything else. Gross is stored rather than derived
-- because the ledger can only see money that arrived in accounts this app
-- holds, which is not the same as taxable income and never will be.
CREATE TABLE tax_declarations (
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  fy            INTEGER NOT NULL,
  gross         INTEGER NOT NULL DEFAULT 0,
  s80c          INTEGER NOT NULL DEFAULT 0,
  s80d          INTEGER NOT NULL DEFAULT 0,
  s80d_senior   INTEGER NOT NULL DEFAULT 0,
  other         INTEGER NOT NULL DEFAULT 0,
  hra_received  INTEGER NOT NULL DEFAULT 0,
  hra_rent_paid INTEGER NOT NULL DEFAULT 0,
  hra_basic     INTEGER NOT NULL DEFAULT 0,
  hra_metro     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (member_id, fy)
);
`,
  },
  {
    name: "0040-a-schedule-can-split-the-way-a-transaction-does",
    sql: `
--------------------------------------------------------------------------------
-- F7 · A recurring payment that lands in more than one envelope
--------------------------------------------------------------------------------
-- A schedule posted to exactly one category, which is wrong for the two most
-- regular things a household has. A salary arrives and is immediately three
-- things: what went to provident fund, what was deducted as tax, and what
-- actually landed. Rent is often rent plus maintenance plus parking, one
-- payment on one date every month.
--
-- Both had to be entered by hand every month and then split by hand, which is
-- precisely the work a schedule exists to remove.
--
-- The lines mirror transaction_splits rather than inventing a second shape,
-- because when the schedule posts, these become that.
CREATE TABLE schedule_splits (
  id          TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES categories(id),
  amount      INTEGER NOT NULL,
  memo        TEXT,
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_schedule_splits ON schedule_splits(schedule_id);
`,
  },
  {
    name: "0041-the-first-sunday-of-each-month",
    sql: `
--------------------------------------------------------------------------------
-- F7.3 · A schedule that falls on a weekday rather than a date
--------------------------------------------------------------------------------
-- Some commitments are not "the 5th" — they are "the first Sunday", "the last
-- Friday". The domestic help paid on the first Sunday; the standing order that
-- runs on the last working day.
--
-- 'monthly-nth-weekday' has been in the Recurrence union and in the
-- annualisation table behind the subscriptions view since P1, but
-- nextOccurrence() never had a case for it: it fell through to the default and
-- advanced by day of month. A schedule set that way would have behaved as
-- ordinary monthly and said nothing. It was unreachable from the UI, which is
-- the only reason it never bit anyone.
--
-- The ordinal and the weekday are stored rather than inferred from next_due,
-- because inference cannot tell "the 8th" from "the second Sunday" once the
-- date has moved on, and the two diverge the following month.
--
-- Ordinals stop at the fourth, with -1 for "last". A fifth weekday exists in
-- some months and not others, so offering it would mean a schedule that
-- silently skips four months a year, or a policy for what to do instead —
-- which is not a question anybody wants to answer about their rent.
ALTER TABLE schedules ADD COLUMN recurrence_ordinal INTEGER;
ALTER TABLE schedules ADD COLUMN recurrence_weekday INTEGER;
`,
  },
  {
    name: "0042-a-prepayment-penalty-is-not-interest",
    sql: `
--------------------------------------------------------------------------------
-- R19.5 · A charge is a cost, not a repayment
--------------------------------------------------------------------------------
-- A prepayment charge was written with its whole amount in the interest column.
-- That put the same money in two places: in fees, which sums the charge
-- rows' amounts, and again in paidInterest, which sums every row's interest
-- — so totalCostOfBorrowing counted it twice. And it reached
-- loanInterestByFinancialYear, which is the figure a household would carry to
-- a section 24(b) home-loan interest deduction. A prepayment penalty is a fee
-- for closing early, not interest on borrowed capital.
--
-- The foreclosure charge has always written zeros, because it inserts its row
-- directly and never went through the repayment split rule. The two paths
-- disagreed; they now agree, and these rows are brought into line.
--
-- No money moves. The charge's amount is untouched and the cash leg it
-- posted is untouched; only the split that says what kind of money it was.
UPDATE loan_payments SET principal = 0, interest = 0 WHERE kind = 'charge';
`,
  },
  {
    name: "0043-a-settlement-below-what-is-owed-is-a-waiver",
    sql: `
--------------------------------------------------------------------------------
-- R19 · Settling a loan for less than the outstanding
--------------------------------------------------------------------------------
-- closeLoan booked the settlement as one payment with interest set to
-- settlement minus outstanding. Settling a 50,000 outstanding for 40,000 stored
-- interest of minus 10,000, and loanInterestByFinancialYear then reported
-- negative interest for the year. Interest paid is never negative: what was
-- not paid was principal the lender forgave.
--
-- Each such row becomes the amount paid, all principal, plus a zero-amount row
-- carrying the waived principal - the shape the fixed closeLoan now writes.
--
-- What this cannot repair: the old code also moved no money for a settlement,
-- so no account was debited. Which account paid is not recorded anywhere, so
-- that half has to be entered through the app; docs/loans-and-assets.md lists
-- the query that finds them.
INSERT INTO loan_payments
  (id, loan_id, date, amount, principal, interest, estimated, kind, transaction_id, note, created_at, created_by)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), loan_id, date, 0, -interest, 0, 0, 'foreclosure', NULL,
       'Principal waived at settlement (corrected)', created_at, created_by
  FROM loan_payments WHERE kind = 'foreclosure' AND interest < 0;
UPDATE loan_payments SET principal = amount, interest = 0
 WHERE kind = 'foreclosure' AND interest < 0;
`,
  },
  {
    name: "0044-a-bonus-issue-is-new-shares-at-nil-cost",
    sql: `
--------------------------------------------------------------------------------
-- R27 · Bonus issues recorded as if they were splits
--------------------------------------------------------------------------------
-- A bonus multiplied the units of every open lot and divided its per-unit
-- price, keeping each lot's original date and cost. That is a split. A bonus
-- is new shares at nil cost, dated on allotment, so selling them is a separate
-- gain with its own holding period: 100 units bought at 1,000 in 2023 with a
-- 1:1 bonus in June 2025, sold 100 then 100 at 600, is a long-term loss of
-- 40,000 and a short-term gain of 60,000 - not two long-term gains of 10,000.
--
-- Repaired only where nothing has happened to the holding since the bonus: no
-- later sale, split or bonus. Where a sale followed, realised gains were booked
-- on the wrong basis and need a person to review them; docs/loans-and-assets.md
-- says how to find those.
CREATE TEMP TABLE bonus_fix AS
SELECT e.id AS event_id, e.holding_id, e.date, e.ratio, e.created_at
  FROM holding_events e
 WHERE e.kind = 'bonus' AND e.ratio > 1
   AND NOT EXISTS (SELECT 1 FROM holding_events l
                    WHERE l.holding_id = e.holding_id AND l.id <> e.id
                      AND l.kind IN ('sale', 'split', 'bonus') AND l.created_at > e.created_at);
CREATE TEMP TABLE bonus_lots AS
SELECT f.event_id, l.id AS lot_id, l.fx_rate, l.units AS inflated_units,
       CAST(round(l.units * 1.0 / f.ratio) AS INTEGER) AS original_units,
       CAST(round(l.price * f.ratio) AS INTEGER)       AS original_price
  FROM bonus_fix f
  JOIN lots l ON l.holding_id = f.holding_id AND l.closed_at IS NULL AND l.created_at <= f.created_at;
INSERT INTO lots (id, holding_id, trade_date, units, price, fees, cost, fx_rate, created_at)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), f.holding_id, f.date,
       SUM(b.inflated_units - b.original_units), 0, 0, 0, MAX(b.fx_rate), strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30'
  FROM bonus_fix f JOIN bonus_lots b ON b.event_id = f.event_id
 GROUP BY f.event_id, f.holding_id, f.date;
UPDATE lots SET
  units = (SELECT original_units FROM bonus_lots WHERE lot_id = lots.id),
  price = (SELECT original_price FROM bonus_lots WHERE lot_id = lots.id)
 WHERE id IN (SELECT lot_id FROM bonus_lots);
DROP TABLE bonus_lots;
DROP TABLE bonus_fix;
`,
  },
  {
    name: "0045-a-deleted-import-gives-up-its-identity",
    sql: `
--------------------------------------------------------------------------------
-- Import · Re-importing a row whose earlier copy was undone
--------------------------------------------------------------------------------
-- The uniqueness of an imported row covered deleted rows too, while the
-- pipeline's duplicate check skips them. Import a statement, approve it, undo
-- the import, import it again, approve: the pipeline saw nothing live to match,
-- the index saw the deleted copy, and the approval failed with a UNIQUE
-- constraint as a 500. Gmail re-reads a fortnight on every fetch, so this was
-- ordinary use, not an edge case.
--
-- Uniqueness now covers live rows only, which is what the pipeline has always
-- meant. approveStaged also suffixes a deleted twin's source_id, so restoring
-- an undone row after its identity was re-imported cannot collide either.
DROP INDEX IF EXISTS idx_tx_source_id;
CREATE UNIQUE INDEX idx_tx_source_id ON transactions(account_id, source, source_id)
  WHERE source_id IS NOT NULL AND deleted_at IS NULL;
`,
  },
  {
    name: "0046-an-imported-row-remembers-what-was-actually-printed",
    sql: `
--------------------------------------------------------------------------------
-- Import · Correcting what earlier imports stored
--------------------------------------------------------------------------------
-- Three things older imports got wrong, all in columns that say where a row
-- came from rather than how much it was. No amount or date changes here.
--
-- 1 · Approving a PDF or email row stored its source as csv, whatever it was.
UPDATE transactions
   SET source = (SELECT b.source FROM import_batches b WHERE b.id = transactions.import_batch_id)
 WHERE source = 'csv' AND import_batch_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM import_batches b
                WHERE b.id = transactions.import_batch_id AND b.source <> 'csv');

-- 2 · raw_date never reached the ledger on approve or merge; the staged row
--     kept it, so copy it across.
UPDATE transactions
   SET raw_date = (SELECT s.raw_date FROM staged_transactions s
                    WHERE s.transaction_id = transactions.id AND s.raw_date IS NOT NULL
                    ORDER BY s.resolved_at LIMIT 1)
 WHERE raw_date IS NULL
   AND EXISTS (SELECT 1 FROM staged_transactions s
                WHERE s.transaction_id = transactions.id AND s.raw_date IS NOT NULL);

-- 3 · PDF and email imports stored computed values as raw - an ISO date, a
--     signed figure - where the raw columns promise the text as printed. Every
--     PDF and email batch in the database at this point was written by the old
--     code (migrations run before anything is served), and the parsed date
--     and amount are still in their own columns, so clearing these loses
--     nothing and stops them claiming to be source text.
UPDATE staged_transactions SET raw_date = NULL, raw_amount = NULL
 WHERE batch_id IN (SELECT id FROM import_batches WHERE source IN ('pdf', 'email'));
UPDATE transactions SET raw_date = NULL, raw_amount = NULL
 WHERE import_batch_id IN (SELECT id FROM import_batches WHERE source IN ('pdf', 'email'));

-- 4 · Email narrations had a "[card of <name>]" tag appended that no bank ever
--     wrote; the card itself now carries who holds it.
UPDATE staged_transactions
   SET raw_narration = substr(raw_narration, 1, instr(raw_narration, ' [card of ') - 1)
 WHERE instr(raw_narration, ' [card of ') > 0;
UPDATE transactions
   SET raw_narration = substr(raw_narration, 1, instr(raw_narration, ' [card of ') - 1)
 WHERE instr(raw_narration, ' [card of ') > 0;
`,
  },
  {
    name: "0047-an-envelope-lives-in-a-group-of-its-own-budget",
    sql: `
--------------------------------------------------------------------------------
-- 15 · An envelope in a group that belongs to a different budget
--------------------------------------------------------------------------------
-- Deleting a personal goal moved its envelope into a "Savings" group - and
-- created or found that group in the household budget. The envelope kept its
-- own budget_id, so it now sat in a household group while belonging to one
-- member's budget: inconsistent, and visible to every other member on the
-- budget and categories screens.
--
-- Each such envelope goes back into a normal "Savings goals" or "Savings"
-- group of its own budget, which is created where there is none.
INSERT INTO category_groups (id, name, kind, sort, created_at, budget_id)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), 'Savings', 'normal',
       (SELECT COALESCE(MAX(sort), 0) + 1 FROM category_groups), strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30', b.budget_id
  FROM (SELECT DISTINCT c.budget_id
          FROM categories c JOIN category_groups g ON g.id = c.group_id
         WHERE c.budget_id IS NOT NULL AND c.budget_id IS NOT g.budget_id) b
 WHERE NOT EXISTS (SELECT 1 FROM category_groups x
                    WHERE x.budget_id = b.budget_id AND x.kind = 'normal'
                      AND x.name IN ('Savings goals', 'Savings'));
UPDATE categories SET group_id = (
    SELECT x.id FROM category_groups x
     WHERE x.budget_id = categories.budget_id AND x.kind = 'normal'
       AND x.name IN ('Savings goals', 'Savings')
     ORDER BY x.name = 'Savings goals' DESC LIMIT 1)
 WHERE budget_id IS NOT NULL
   AND budget_id IS NOT (SELECT g.budget_id FROM category_groups g WHERE g.id = categories.group_id);
`,
  },
  {
    name: "0048-a-schedule-remembers-the-day-it-was-set-for",
    sql: `
--------------------------------------------------------------------------------
-- F7.3 · A monthly schedule's day, kept apart from its next due date
--------------------------------------------------------------------------------
-- The day of the month was read back from next_due, which by then had already
-- been clamped: rent on the 31st went 31 Jan, 28 Feb, 28 Mar, and stayed on the
-- 28th for good. Quarterly, half-yearly and yearly did the same, and a yearly
-- 29 February became the 28th even in leap years.
--
-- Backfilled from next_due. A schedule that has already drifted is given the
-- day it drifted to - the day it was set for is not recorded anywhere a
-- migration can read reliably; docs/budgeting.md says how to reset one.
ALTER TABLE schedules ADD COLUMN recurrence_day INTEGER
  CHECK (recurrence_day IS NULL OR recurrence_day BETWEEN 1 AND 31);
UPDATE schedules
   SET recurrence_day = CAST(substr(next_due, 9, 2) AS INTEGER)
 WHERE next_due IS NOT NULL
   AND recurrence IN ('monthly', 'quarterly', 'half-yearly', 'yearly');
`,
  },
  {
    name: "0049-a-split-schedule-adds-up-to-its-amount",
    sql: `
--------------------------------------------------------------------------------
-- F7 · Split schedules left with lines that no longer add up
--------------------------------------------------------------------------------
-- Changing a split schedule's amount left its lines at the old total, and from
-- then on marking it paid was refused for ever - the schedule could not post.
-- The rule everywhere else is that the first line takes whatever the others
-- leave; applied here wherever that leaves the first line real money on the
-- same side as the schedule. Anything else has to be re-entered by hand.
UPDATE schedule_splits
   SET amount = (SELECT s.amount FROM schedules s WHERE s.id = schedule_splits.schedule_id)
              - (SELECT COALESCE(SUM(o.amount), 0) FROM schedule_splits o
                  WHERE o.schedule_id = schedule_splits.schedule_id AND o.id <> schedule_splits.id)
 WHERE id IN (
   SELECT f.id FROM schedule_splits f JOIN schedules s ON s.id = f.schedule_id
    WHERE s.amount IS NOT NULL
      AND f.id = (SELECT x.id FROM schedule_splits x WHERE x.schedule_id = f.schedule_id
                   ORDER BY x.sort, x.rowid LIMIT 1)
      AND (SELECT SUM(a.amount) FROM schedule_splits a WHERE a.schedule_id = f.schedule_id) <> s.amount
      AND (s.amount - (SELECT COALESCE(SUM(o.amount), 0) FROM schedule_splits o WHERE o.schedule_id = f.schedule_id AND o.id <> f.id)) <> 0
      AND ((s.amount - (SELECT COALESCE(SUM(o.amount), 0) FROM schedule_splits o WHERE o.schedule_id = f.schedule_id AND o.id <> f.id)) < 0) = (s.amount < 0)
 );
`,
  },
  {
    name: "0050-each-budget-holds-its-own-money-for-next-month",
    sql: `
--------------------------------------------------------------------------------
-- 15 · Hold for next month, per budget
--------------------------------------------------------------------------------
-- The table was keyed by month alone, and setHeld wrote a NULL budget while
-- the budget-scoped loader filtered on budget_id - so holding money did nothing
-- on any budget page, and two budgets could never each hold something in the
-- same month. Keyed by (month, budget) now; a row with no budget was the
-- household's, and becomes so explicitly.
CREATE TABLE held_for_next_month_new (
  month      TEXT NOT NULL,
  budget_id  TEXT NOT NULL REFERENCES budgets(id),
  amount     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (month, budget_id)
);
INSERT INTO held_for_next_month_new (month, budget_id, amount, updated_at)
SELECT month,
       COALESCE(budget_id, (SELECT id FROM budgets WHERE kind = 'household' LIMIT 1), 'budget-household'),
       amount, updated_at
  FROM held_for_next_month;
DROP TABLE held_for_next_month;
ALTER TABLE held_for_next_month_new RENAME TO held_for_next_month;
`,
  },
  {
    name: "0051-moving-an-account-between-budgets-invalidates-the-rollup",
    sql: `
--------------------------------------------------------------------------------
-- B74 · Sealed months that stopped matching the ledger
--------------------------------------------------------------------------------
-- The rollup cache is dropped when an account's kind, opening balance or date
-- changes - but not when it moves to another budget, which changes every
-- budget-scoped figure it touches. Ravi's sealed months kept reading ₹50,000 of
-- Ready to Assign against a live ₹50,400. The code now invalidates on a move
-- itself; the trigger watches budget_id too, so a write from anywhere else
-- cannot reintroduce it.
--
-- The cache is rebuilt from scratch here as well: sealed months hold facts
-- computed by the card-transfer and cross-budget SQL this release corrects.
DROP TRIGGER IF EXISTS trg_rollup_account_update;
CREATE TRIGGER trg_rollup_account_update AFTER UPDATE ON accounts
WHEN OLD.kind <> NEW.kind
  OR OLD.opening_balance <> NEW.opening_balance
  OR OLD.opening_date <> NEW.opening_date
  OR OLD.budget_id IS NOT NEW.budget_id
BEGIN
  DELETE FROM month_rollups;
  DELETE FROM month_rollup_state;
END;
DELETE FROM month_rollups;
DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0052-an-envelope-with-spending-behind-it-is-not-deleted",
    sql: `
--------------------------------------------------------------------------------
-- F3 · Envelopes deleted while spending was still filed to them
--------------------------------------------------------------------------------
-- Deleting an envelope without choosing where its spending should go removed
-- its assignments and left its transactions pointing at it. Assign ₹1,000,
-- spend ₹1,000, delete: Ready to Assign rose by ₹1,000 that did not exist, and
-- the identity stayed out by that much for good. Deleting one now requires a
-- remap (or Merge). The ones already deleted come back hidden, so the identity
-- holds again; they show overspent, and merging them into the right envelope
-- settles them.
UPDATE categories
   SET deleted_at = NULL,
       hidden_at = COALESCE(hidden_at, strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30')
 WHERE deleted_at IS NOT NULL AND payment_account_id IS NULL
   AND (EXISTS (SELECT 1 FROM transactions t WHERE t.category_id = categories.id)
     OR EXISTS (SELECT 1 FROM transaction_splits s WHERE s.category_id = categories.id));
DELETE FROM month_rollups;
DELETE FROM month_rollup_state;
`,
  },
  {
    name: "0053-an-instalment-credits-the-loan-with-its-principal",
    sql: `
--------------------------------------------------------------------------------
-- R18 · The loan account credited with interest as if it were repayment
--------------------------------------------------------------------------------
-- Every instalment credited the loan's tracking account with the whole amount
-- paid, interest included, while the outstanding (rightly) fell by the
-- principal alone. One EMI of 8,997.26 on a 10 lakh loan at 9% left the
-- account saying 9,91,002.74 owed against a schedule of 9,98,502.74, and net
-- worth then blamed the household for "a payment entered straight onto the
-- account". The gap grew by every month's interest. A prepayment charge did
-- the same with its whole amount, though a fee repays nothing.
--
-- The loan leg now carries the principal, and its id is kept on the payment
-- (loan_transaction_id) so undo can remove both sides and the leg cannot be
-- removed on its own. The rows already written are repaired two ways:
--
-- 1. Since B124 the leg was written as its own transaction, memo
--    "<loan> instalment", same date and amount as the payment. Each payment
--    is paired with such a leg in creation order and the leg is set to the
--    principal - or removed (soft-deleted) where the principal is nil: a
--    charge, or interest-only servicing.
-- 2. Before B124 the instalment was a transfer, and a transfer's two legs are
--    one movement that must stay equal. Those keep their legs; the interest
--    is taken back out with one correcting debit on the loan account, dated
--    with the instalment.
--
-- A waiver row (principal forgiven at settlement) is linked to the credit it
-- wrote, so undoing that settlement's close can take the credit back too.
-- A leg the household has since edited or deleted no longer matches and is
-- left alone: net worth's drift line will show it, and it is theirs to judge.
ALTER TABLE loan_payments ADD COLUMN loan_transaction_id TEXT REFERENCES transactions(id);

CREATE TEMP TABLE fix_pay AS
SELECT p.id AS payment_id, l.account_id, p.date, p.amount,
       ROW_NUMBER() OVER (PARTITION BY l.account_id, p.date, p.amount ORDER BY p.created_at, p.rowid) AS rn
  FROM loan_payments p
  JOIN loans l ON l.id = p.loan_id
  JOIN transactions b ON b.id = p.transaction_id
 WHERE p.amount > 0 AND b.transfer_pair_id IS NULL;
CREATE TEMP TABLE fix_leg AS
SELECT t.id AS transaction_id, t.account_id, t.date, t.amount,
       ROW_NUMBER() OVER (PARTITION BY t.account_id, t.date, t.amount ORDER BY t.created_at, t.rowid) AS rn
  FROM transactions t JOIN loans l ON l.account_id = t.account_id
 WHERE t.deleted_at IS NULL AND t.transfer_pair_id IS NULL AND t.amount > 0
   AND t.memo LIKE '% instalment';
UPDATE loan_payments
   SET loan_transaction_id = (
     SELECT g.transaction_id FROM fix_pay f
       JOIN fix_leg g ON g.account_id = f.account_id AND g.date = f.date
                     AND g.amount = f.amount AND g.rn = f.rn
      WHERE f.payment_id = loan_payments.id)
 WHERE id IN (SELECT payment_id FROM fix_pay);
UPDATE transactions
   SET amount = (SELECT p.principal FROM loan_payments p WHERE p.loan_transaction_id = transactions.id),
       updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30'
 WHERE id IN (SELECT loan_transaction_id FROM loan_payments
               WHERE loan_transaction_id IS NOT NULL AND principal > 0 AND principal <> amount);
UPDATE transactions
   SET deleted_at = strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30', updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30'
 WHERE id IN (SELECT loan_transaction_id FROM loan_payments
               WHERE loan_transaction_id IS NOT NULL AND principal <= 0);
UPDATE loan_payments SET loan_transaction_id = NULL
 WHERE loan_transaction_id IN (SELECT id FROM transactions WHERE deleted_at IS NOT NULL);
DROP TABLE fix_pay;
DROP TABLE fix_leg;

INSERT INTO transactions (id, account_id, date, amount, memo, cleared, source, created_at, updated_at)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
       t.account_id, p.date, -(p.amount - p.principal),
       'Interest in the ' || p.date || ' instalment, which is not repayment (corrected)',
       1, 'manual', strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30', strftime('%Y-%m-%dT%H:%M:%f', 'now', '+330 minutes') || '+05:30'
  FROM loan_payments p
  JOIN loans l ON l.id = p.loan_id
  JOIN transactions b ON b.id = p.transaction_id AND b.transfer_pair_id IS NOT NULL
  JOIN transactions t ON t.transfer_pair_id = b.transfer_pair_id AND t.id <> b.id
                     AND t.account_id = l.account_id
 WHERE t.deleted_at IS NULL AND t.amount = p.amount AND p.amount > p.principal;

CREATE TEMP TABLE fix_pay AS
SELECT p.id AS payment_id, l.account_id, p.date, p.principal AS amount,
       ROW_NUMBER() OVER (PARTITION BY l.account_id, p.date, p.principal ORDER BY p.created_at, p.rowid) AS rn
  FROM loan_payments p JOIN loans l ON l.id = p.loan_id
 WHERE p.kind = 'foreclosure' AND p.amount = 0 AND p.principal > 0;
CREATE TEMP TABLE fix_leg AS
SELECT t.id AS transaction_id, t.account_id, t.date, t.amount,
       ROW_NUMBER() OVER (PARTITION BY t.account_id, t.date, t.amount ORDER BY t.created_at, t.rowid) AS rn
  FROM transactions t JOIN loans l ON l.account_id = t.account_id
 WHERE t.deleted_at IS NULL AND t.memo LIKE '% principal waived at settlement';
UPDATE loan_payments
   SET loan_transaction_id = (
     SELECT g.transaction_id FROM fix_pay f
       JOIN fix_leg g ON g.account_id = f.account_id AND g.date = f.date
                     AND g.amount = f.amount AND g.rn = f.rn
      WHERE f.payment_id = loan_payments.id)
 WHERE id IN (SELECT payment_id FROM fix_pay);
DROP TABLE fix_pay;
DROP TABLE fix_leg;
`,
  },
  {
    name: "0054-a-month-close-records-its-own-budget",
    sql: `
--------------------------------------------------------------------------------
-- BUDGET-25 · Month closes that counted every budget
--------------------------------------------------------------------------------
-- A close is per budget, but what it stored as the month's income and spending
-- was read from every budget's transactions. The household's August recorded
-- Priya's salary into her private account as money that came in, and /months
-- prints those two figures for every closed month. Recomputed here the way the
-- close now reads them: this budget's transactions - by the account the money
-- moved on or the envelope it was filed to - less transfers and deleted rows.
-- It is the ledger as it stands today, which is also what closing the month
-- again would record. Assigned was always one budget's, and is left alone.
UPDATE month_closes
   SET income = (
         SELECT COALESCE(SUM(CASE WHEN l.amount > 0 THEN l.amount ELSE 0 END), 0)
           FROM transactions t
           JOIN (SELECT id AS tx_id, category_id, amount FROM transactions WHERE is_split = 0
                 UNION ALL
                 SELECT transaction_id, category_id, amount FROM transaction_splits) l
             ON l.tx_id = t.id
           JOIN accounts a ON a.id = t.account_id
          WHERE t.deleted_at IS NULL AND t.transfer_pair_id IS NULL
            AND substr(t.date, 1, 7) = month_closes.month
            AND (a.budget_id = month_closes.budget_id
              OR l.category_id IN (SELECT id FROM categories WHERE budget_id = month_closes.budget_id))),
       spending = (
         SELECT COALESCE(SUM(CASE WHEN l.amount < 0 THEN -l.amount ELSE 0 END), 0)
           FROM transactions t
           JOIN (SELECT id AS tx_id, category_id, amount FROM transactions WHERE is_split = 0
                 UNION ALL
                 SELECT transaction_id, category_id, amount FROM transaction_splits) l
             ON l.tx_id = t.id
           JOIN accounts a ON a.id = t.account_id
          WHERE t.deleted_at IS NULL AND t.transfer_pair_id IS NULL
            AND substr(t.date, 1, 7) = month_closes.month
            AND (a.budget_id = month_closes.budget_id
              OR l.category_id IN (SELECT id FROM categories WHERE budget_id = month_closes.budget_id)));
`,
  },
  {
    name: "0055-a-closed-loan-asks-for-no-instalment",
    sql: `
--------------------------------------------------------------------------------
-- BUDGET-27 · Closed loans whose envelope still asked for the EMI
--------------------------------------------------------------------------------
-- Closing a loan left the monthly target the loan had put on its payment
-- envelope, so a loan settled in full stayed "underfunded" by its EMI every
-- month and Auto-assign funded it. Closing now clears the target; the loans
-- closed before that lose theirs here.
DELETE FROM targets
 WHERE category_id IN (SELECT payment_category_id FROM loans
                        WHERE closed_at IS NOT NULL AND payment_category_id IS NOT NULL);
`,
  },
  {
    name: "0056-rules-follow-a-merged-envelope",
    sql: `
--------------------------------------------------------------------------------
-- F6 · Rules left naming an envelope that was merged away
--------------------------------------------------------------------------------
-- Merging (or deleting with a remap) moved an envelope's history, schedules
-- and queued rows to the other envelope and left the rules naming the old one.
-- /rules hid them, since their envelope was gone, while they went on filing
-- imports into it, and "Apply to existing" wrote the dead id onto transactions.
-- The code now moves them with the rest. Here, each rule naming a merged-away
-- envelope follows the merge - through any later merge of the winner - to the
-- envelope that is still there; run twice for a rule naming two of them. A
-- rule still naming a deleted envelope after that has nowhere to file, and is
-- switched off rather than left firing.
WITH RECURSIVE merged(loser, winner) AS (
  SELECT e.entity_id, json_extract(e.after_json, '$.id') FROM events e
   WHERE e.entity = 'category' AND e.action = 'merge' AND e.undone_by_event_id IS NULL
     AND json_extract(e.after_json, '$.id') IS NOT NULL
),
hop(start, id, depth) AS (
  SELECT loser, winner, 1 FROM merged
  UNION ALL
  SELECT hop.start, merged.winner, hop.depth + 1 FROM hop JOIN merged ON merged.loser = hop.id
   WHERE hop.depth < 20
),
final(loser, winner) AS (
  SELECT hop.start, hop.id FROM hop JOIN categories c ON c.id = hop.id
   WHERE c.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM categories l WHERE l.id = hop.start AND l.deleted_at IS NOT NULL)
)
UPDATE rules
   SET actions_json = replace(actions_json, '"' || final.loser || '"', '"' || final.winner || '"'),
       conditions_json = replace(conditions_json, '"' || final.loser || '"', '"' || final.winner || '"')
  FROM final
 WHERE instr(rules.actions_json, '"' || final.loser || '"') > 0
    OR instr(rules.conditions_json, '"' || final.loser || '"') > 0;
WITH RECURSIVE merged(loser, winner) AS (
  SELECT e.entity_id, json_extract(e.after_json, '$.id') FROM events e
   WHERE e.entity = 'category' AND e.action = 'merge' AND e.undone_by_event_id IS NULL
     AND json_extract(e.after_json, '$.id') IS NOT NULL
),
hop(start, id, depth) AS (
  SELECT loser, winner, 1 FROM merged
  UNION ALL
  SELECT hop.start, merged.winner, hop.depth + 1 FROM hop JOIN merged ON merged.loser = hop.id
   WHERE hop.depth < 20
),
final(loser, winner) AS (
  SELECT hop.start, hop.id FROM hop JOIN categories c ON c.id = hop.id
   WHERE c.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM categories l WHERE l.id = hop.start AND l.deleted_at IS NOT NULL)
)
UPDATE rules
   SET actions_json = replace(actions_json, '"' || final.loser || '"', '"' || final.winner || '"'),
       conditions_json = replace(conditions_json, '"' || final.loser || '"', '"' || final.winner || '"')
  FROM final
 WHERE instr(rules.actions_json, '"' || final.loser || '"') > 0
    OR instr(rules.conditions_json, '"' || final.loser || '"') > 0;
UPDATE rules SET enabled = 0
 WHERE enabled = 1
   AND EXISTS (SELECT 1 FROM categories c
                WHERE c.deleted_at IS NOT NULL AND instr(rules.actions_json, '"' || c.id || '"') > 0);
`,
  },
  {
    name: "0057-rule-amounts-in-paise",
    sql: `
--------------------------------------------------------------------------------
-- Rules on an amount, typed in rupees, compared in paise
--------------------------------------------------------------------------------
-- The /rules form stored "the amount is more than 5000" with the 5000 as the
-- text typed, and the evaluator compared it with paise: a 60-rupee chai is
-- 6000, and more than 5000. The form now stores paise, as a number. The
-- conditions it saved before are the text ones on an amount field; each one
-- that reads as a plain figure becomes that many rupees in paise. Anything
-- else there - a word, a pattern - is left as it is, and never matched a
-- number anyway.
UPDATE rules
   SET conditions_json = (
     SELECT json_group_array(
              CASE
                WHEN json_extract(c.value, '$.field') IN ('amount', 'absoluteAmount')
                 AND json_type(c.value, '$.value') = 'text'
                 AND trim(replace(json_extract(c.value, '$.value'), ',', '')) <> ''
                 AND trim(replace(json_extract(c.value, '$.value'), ',', '')) NOT GLOB '*[^0-9.]*'
                THEN json_set(c.value, '$.value',
                       CAST(round(CAST(trim(replace(json_extract(c.value, '$.value'), ',', '')) AS REAL) * 100) AS INTEGER))
                ELSE json(c.value)
              END)
       FROM json_each(rules.conditions_json) c)
 WHERE EXISTS (
   SELECT 1 FROM json_each(rules.conditions_json) c
    WHERE json_extract(c.value, '$.field') IN ('amount', 'absoluteAmount')
      AND json_type(c.value, '$.value') = 'text');
`,
  },
  {
    name: "0058-a-kept-instalment-is-stored",
    sql: `
--------------------------------------------------------------------------------
-- EXTRA-1 · "Reduce the tenure" kept the tenure whole months, not the instalment
--------------------------------------------------------------------------------
-- The projection derived the instalment from the outstanding over the months
-- left, and a tenure is a whole number of months: ₹1,00,000 at 12% over a year
-- is ₹8,884.88 a month, and ₹20,000 prepaid "keeping the instalment" left
-- ₹80,000 over ten months, which is ₹8,446.57 - while the notice said the
-- instalment was unchanged. The instalment a borrower chose to keep is now
-- stored, and the projection runs the loan down at it. A later rate change
-- that keeps the tenure moves the instalment again from the day it applies,
-- which is what emi_pinned_until holds while that day is still ahead.
ALTER TABLE loans ADD COLUMN emi_pinned INTEGER;
ALTER TABLE loans ADD COLUMN emi_pinned_until TEXT;

-- The loans that chose it before: open loans whose latest choice - a
-- prepayment, or a rate change - kept the instalment and moved the tenure. The
-- instalment kept is the last regular one recorded before that choice; with
-- none recorded, the loan's first instalment, priced as the projection priced
-- it (the principal it was added with, at its first rate, over its first
-- tenure). A later choice to move the instalment, or an undone one, pins
-- nothing. Flat-rate loans run to their own schedule and are left alone.
WITH choice AS (
  SELECT e.entity_id AS loan_id, e.seq, e.at,
         CASE WHEN e.action = 'rate-change'
              THEN COALESCE(e.summary, '') LIKE '%keeping the instalment%'
              ELSE COALESCE(json_extract(e.after_json, '$.note'), '') LIKE '%reducing the tenure%'
         END AS keeps
    FROM events e
   WHERE e.entity = 'loan' AND e.undone_by_event_id IS NULL
     AND (e.action = 'rate-change'
          OR (e.action = 'instalment' AND json_extract(e.after_json, '$.kind') = 'prepayment'))
),
latest AS (
  SELECT c.loan_id, c.at FROM choice c
   WHERE c.keeps = 1
     AND c.seq = (SELECT MAX(d.seq) FROM choice d WHERE d.loan_id = c.loan_id)
),
priced AS (
  SELECT l.id AS loan_id,
         CASE WHEN -a.opening_balance > 0 THEN -a.opening_balance
              ELSE l.disbursed_at_creation
                   + (SELECT COALESCE(SUM(d.amount), 0) FROM loan_disbursements d WHERE d.loan_id = l.id)
         END AS principal,
         (SELECT r.annual_rate_pct FROM loan_rates r WHERE r.loan_id = l.id
           ORDER BY r.effective_from LIMIT 1) / 1200.0 AS r,
         COALESCE(l.original_tenure_months, l.tenure_months) AS n
    FROM loans l JOIN accounts a ON a.id = l.account_id
)
UPDATE loans
   SET emi_pinned = COALESCE(
     (SELECT lp.amount FROM loan_payments lp
       WHERE lp.loan_id = loans.id AND lp.kind = 'instalment' AND lp.created_at <= latest.at
       ORDER BY lp.date DESC, lp.created_at DESC LIMIT 1),
     (SELECT CASE WHEN p.principal <= 0 OR p.n <= 0 THEN NULL
                  WHEN COALESCE(p.r, 0) = 0 THEN CAST(round(p.principal * 1.0 / p.n) AS INTEGER)
                  ELSE CAST(round(p.principal * p.r * pow(1 + p.r, p.n) / (pow(1 + p.r, p.n) - 1)) AS INTEGER)
             END
        FROM priced p WHERE p.loan_id = loans.id))
  FROM latest
 WHERE latest.loan_id = loans.id
   AND loans.closed_at IS NULL
   AND loans.interest_model <> 'flat';
`,
  },
  {
    name: "0059-80d-for-parents-is-its-own-deduction",
    sql: `
--------------------------------------------------------------------------------
-- EXTRA-6 · Section 80D has two ceilings, not one
--------------------------------------------------------------------------------
-- Premiums for parents are a deduction of their own, ₹25,000 or ₹50,000 for a
-- senior parent, on top of the one for yourself and family; and preventive
-- check-ups count up to ₹5,000 inside them. One figure against one ceiling
-- allowed ₹50,000 at most where the Act allows up to ₹1,00,000. A declaration
-- saved before holds its 80D figure as the self-and-family one, which is
-- what it was capped as; the parents' part is entered again.
ALTER TABLE tax_declarations ADD COLUMN s80d_parents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tax_declarations ADD COLUMN s80d_parents_senior INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tax_declarations ADD COLUMN s80d_checkup INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tax_declarations ADD COLUMN s80d_parents_checkup INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    name: "0060-statement-identity-customer-ids",
    sql: `
--------------------------------------------------------------------------------
-- IMPORT-SND-12 · Axis's account statement opens with the first four letters
-- of the name in capitals and the 9-digit customer ID; HDFC's SmartStatement
-- with the customer ID alone. Neither can be worked out from name, PAN, date
-- of birth or mobile, so the IDs are kept here, per bank, as JSON
-- {"axis":"…","hdfc":"…"} — under the same never-exported, never-logged rule
-- as every other column in this table (PR5.3).
--------------------------------------------------------------------------------
ALTER TABLE statement_identity ADD COLUMN customer_ids TEXT;
`,
  },
  {
    name: "0061-an-insurance-policy-register",
    sql: `
--------------------------------------------------------------------------------
-- INSURANCE-1 · The household's insurance policies
--------------------------------------------------------------------------------
-- Insurance was a starter envelope and two typed figures on the tax page. A
-- policy is a thing of its own: who insures it, what it covers, what it costs
-- and when, and which deduction its premium counts toward. Nothing here moves
-- money; a premium is paid like any bill, through the register.
--
-- The policy number is not kept, only its last four characters
-- (policy_last4). Four are enough to tell two policies from the same insurer
-- apart and to match a premium notice; the whole number, with a name and a
-- date of birth, is what an insurer asks for to change a nominee or start a
-- claim, and this database is not encrypted field by field (08 S9) and its
-- export travels.
--
-- holder_member_id and visibility are the accounts rule: null is the
-- household's, and a private policy is its holder's alone (docs/privacy.md).
--
-- category_id names the envelope the premium is usually paid from. It is not a
-- foreign key: an envelope deleted later leaves a policy that once named it,
-- which should not stop the envelope going.
--
-- Nothing is deleted outright. deleted_at keeps the row, so a deleted private
-- policy stays private in the activity log and an undo has it to restore.
CREATE TABLE insurance_policies (
  id               TEXT PRIMARY KEY,
  insurer          TEXT NOT NULL,
  kind             TEXT NOT NULL
                   CHECK (kind IN ('term-life','life','health','vehicle','home','other')),
  policy_last4     TEXT,
  sum_assured      INTEGER,
  premium          INTEGER NOT NULL CHECK (premium > 0),
  frequency        TEXT NOT NULL
                   CHECK (frequency IN ('monthly','quarterly','half-yearly','yearly','single')),
  next_due         TEXT,
  start_date       TEXT,
  end_date         TEXT,
  nominee          TEXT,
  covered          TEXT,
  tax_group        TEXT NOT NULL DEFAULT 'none'
                   CHECK (tax_group IN ('none','80c','80d-self','80d-parents')),
  senior           INTEGER NOT NULL DEFAULT 0,
  category_id      TEXT,
  holder_member_id TEXT REFERENCES members(id),
  visibility       TEXT NOT NULL DEFAULT 'household' CHECK (visibility IN ('household','private')),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','lapsed','ended')),
  closed_on        TEXT,
  note             TEXT,
  created_at       TEXT NOT NULL,
  created_by       TEXT,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
);
CREATE INDEX idx_insurance_policies_holder ON insurance_policies(holder_member_id);
`,
  },
  {
    name: "0062-an-imported-row-remembers-its-transfer-and-split",
    sql: `
--------------------------------------------------------------------------------
-- IMPORT-1 · What the app a household is leaving had already decided
--------------------------------------------------------------------------------
-- A YNAB or Actual Budget export says that a row was money moved to another of
-- the household's accounts, or split across several categories. The review
-- queue held one envelope per row and nothing else, so a transfer would have
-- waited there as an expense and a split as one line. Both are proposals, the
-- same as category_id: Review shows them, the person approves or changes them.
--
-- transfer_account_id: the Pathayam account on the other side.
-- splits_json: [{ "categoryId": id or null, "amount": paise, "memo": text or null }],
-- summing to the row's amount.
ALTER TABLE staged_transactions ADD COLUMN transfer_account_id TEXT REFERENCES accounts(id);
ALTER TABLE staged_transactions ADD COLUMN splits_json TEXT;
`,
  },
  {
    name: "0063-a-deposit-values-itself",
    sql: `
--------------------------------------------------------------------------------
-- DEPOSITS · A deposit's terms, so it is worth what they say
--------------------------------------------------------------------------------
-- A fixed or recurring deposit, a PPF or an EPF was worth its register or a
-- figure retyped by hand. With terms it is computed (src/deposits/accrual.ts)
-- on whatever day is asked about. One row per account; the account is a
-- tracking one. basis_date is the day the terms were last saved: a hand
-- valuation dated on or after the latest of it, the start date and (for the
-- kinds that read the register) the last contribution wins over the figure.
CREATE TABLE deposit_terms (
  account_id    TEXT PRIMARY KEY REFERENCES accounts(id),
  kind          TEXT NOT NULL CHECK (kind IN ('fd','rd','ppf','epf','other')),
  principal     INTEGER NOT NULL DEFAULT 0 CHECK (principal >= 0),
  instalment    INTEGER CHECK (instalment IS NULL OR instalment > 0),
  rate_bp       INTEGER NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  compounding   TEXT NOT NULL
                CHECK (compounding IN ('simple','monthly','quarterly','half-yearly','yearly')),
  start_date    TEXT NOT NULL,
  maturity_date TEXT,
  payout        TEXT NOT NULL DEFAULT 'cumulative' CHECK (payout IN ('cumulative','periodic')),
  basis_date    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES members(id),
  updated_at    TEXT NOT NULL
);
`,
  },
  {
    name: "0064-the-tax-estimate-uses-what-the-ledger-knows",
    sql: `
--------------------------------------------------------------------------------
-- TAX-1..3 · Home loan interest carried in, and tax already paid
--------------------------------------------------------------------------------
-- What a home loan is for, as section 24(b) sees it: a house the borrower
-- lives in, one that is let out, or neither (NULL, the default — a loan says
-- nothing about a house until somebody says so). Only a self-occupied house's
-- interest is carried into the estimate; a let-out one is shown and not
-- deducted, because the rent it is set against is not modelled.
ALTER TABLE loans ADD COLUMN property_use TEXT
  CHECK (property_use IS NULL OR property_use IN ('self-occupied', 'let-out'));

-- The person's own 24(b) figure, before the cap: NULL uses what the ledger
-- accrued. And TDS for the year, from Form 16 or 26AS, as one figure.
ALTER TABLE tax_declarations ADD COLUMN s24b_override INTEGER
  CHECK (s24b_override IS NULL OR s24b_override >= 0);
ALTER TABLE tax_declarations ADD COLUMN tds INTEGER NOT NULL DEFAULT 0 CHECK (tds >= 0);

-- Advance and self-assessment tax, a row a challan. Dated, because advance tax
-- is measured against the four instalment dates. A member's own, like the
-- declaration: gone with the member.
CREATE TABLE tax_payments (
  id         TEXT PRIMARY KEY,
  member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  fy         INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('advance', 'self-assessment')),
  date       TEXT NOT NULL,
  amount     INTEGER NOT NULL CHECK (amount > 0),
  note       TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX tax_payments_member_fy ON tax_payments (member_id, fy);
`,
  },
  {
    name: "0065-a-bond-says-whether-it-is-listed",
    sql: `
--------------------------------------------------------------------------------
-- BONDS-1 · Whether a bond is listed on an exchange
--------------------------------------------------------------------------------
-- A listed bond held over 12 months is long-term under s112, at 12.5% without
-- indexation. An unlisted bond or debenture is slab-rated under s50AA however
-- long it is held. Nothing recorded which a bond was, so every bond gain was
-- slab-rated. 1 is listed, 0 is not, NULL is not known — which is taxed as
-- unlisted, because that is the rate that cannot understate the tax.
ALTER TABLE instruments ADD COLUMN listed INTEGER CHECK (listed IS NULL OR listed IN (0, 1));
`,
  },
  {
    name: "0066-a-snapshot-keeps-every-part-of-net-worth",
    sql: `
--------------------------------------------------------------------------------
-- NW-1 · The rest of the net worth statement, on each snapshot
--------------------------------------------------------------------------------
-- A snapshot kept cash, investments, other assets, credit cards and loans, but
-- not the statement's other two liability groups — money owed to family and
-- other liabilities — so the change between two snapshots could not say how
-- much of it was those, and its parts did not add up to it. Named after the
-- statement's groups, like the columns beside them. NULL on a row written
-- before this: what it was then is not known, and is not guessed.
ALTER TABLE net_worth_snapshots ADD COLUMN owed_to_family INTEGER;
ALTER TABLE net_worth_snapshots ADD COLUMN other_liabilities INTEGER;
`,
  },
  {
    name: "0067-a-password-link-for-a-member-with-none",
    sql: `
--------------------------------------------------------------------------------
-- A first password for somebody added to a household that has only passwords
--------------------------------------------------------------------------------
-- Inviting a member to a household with no Google or OIDC sign-in said they
-- "can now sign in", and they could not: they had no password, setting one
-- needs a session, and the one door that sets a password without a session
-- (/auth/first-run) closes as soon as the household has anybody in it.
-- Removing a member clears their password, so adding them back was the same.
--
-- A row is a one-time link another member (or the server's command line) made
-- for them. Only the SHA-256 of the link's token is kept, as for sessions and
-- API tokens: a copy of this file does not hand over a working link.
--
-- created_by_member_id is NULL for a link made with "npm run password-link"
-- on the server, which may be made for somebody whose private records stop
-- any other member making one (src/auth/setup-links.ts says why). used_at is
-- set when the link sets a password; a link made later for the same member
-- deletes the earlier unused ones, so at most one ever works.
--
-- expires_at is an IST timestamp from nowIST, compared as a string like every
-- other one here: the same shape on both sides or the comparison means nothing.
CREATE TABLE password_setup_links (
  token_hash           TEXT PRIMARY KEY,
  member_id            TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  created_by_member_id TEXT REFERENCES members(id),
  created_at           TEXT NOT NULL,
  expires_at           TEXT NOT NULL,
  used_at              TEXT
);
CREATE INDEX idx_password_setup_links_member ON password_setup_links(member_id);
`,
  },
  {
    name: "0068-the-employer-s-nps-contribution",
    sql: `
--------------------------------------------------------------------------------
-- ENG-7 · Section 80CCD(2), the employer's NPS contribution
--------------------------------------------------------------------------------
-- The one Chapter VI-A deduction the new regime keeps. It went in "other
-- deductions", which the new regime ignores, so an NPS employee was shown more
-- new-regime tax than they pay. Its own figure, before the cap; the cap is a
-- share of hra_basic, raised under the old regime for a government employer.
ALTER TABLE tax_declarations ADD COLUMN s80ccd2 INTEGER NOT NULL DEFAULT 0 CHECK (s80ccd2 >= 0);
ALTER TABLE tax_declarations ADD COLUMN s80ccd2_government INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    name: "0069-more-of-a-card-s-number",
    sql: `
--------------------------------------------------------------------------------
-- IMP-18 · Up to the last eight digits of a card account's number
--------------------------------------------------------------------------------
-- HSBC locks a card statement with the card's last six, and accounts.last4
-- holds four, because SMS alerts and every screen use four. A card account may
-- now record five to eight trailing digits; accounts.last4 stays their last
-- four, and the longer run is kept here.
--
-- A table of its own rather than a column on accounts: accounts is exported,
-- read whole into the event log on every edit, and returned by the API. These
-- digits are statement-password ingredients like statement_identity's, under
-- the same rules: never exported (F15), never logged (R37), never shown whole.
CREATE TABLE card_number_digits (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  digits     TEXT NOT NULL
             CHECK (length(digits) BETWEEN 5 AND 8 AND digits NOT GLOB '*[^0-9]*'),
  updated_at TEXT NOT NULL
);
`,
  },
  {
    name: "0070-an-ai-client-asks-before-it-reads",
    sql: `
--------------------------------------------------------------------------------
-- OAUTH · An AI app connects by asking, and gets a read-only token
--------------------------------------------------------------------------------
-- claude.ai, ChatGPT and other MCP clients connect to /mcp by URL. They find
-- this server's OAuth endpoints from its metadata, register themselves (RFC
-- 7591), send the member here to approve, and trade the approval for tokens.
-- src/auth/oauth.ts is the whole of it; docs/security.md says why each rule is
-- the shape it is.
--
-- A client is whoever registered: its name and redirect URIs are its own
-- claim, which is why the consent page leads with the redirect host. Clients
-- nobody approved within a day are pruned, and there is a cap on how many
-- exist, because registering needs no account.
CREATE TABLE oauth_clients (
  client_id     TEXT PRIMARY KEY,
  client_name   TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,              -- a JSON array of strings
  source        TEXT NOT NULL CHECK (source IN ('dcr')),
  created_at    TEXT NOT NULL,
  last_used_at  TEXT
);

-- A connection: one member's approval of one client. Revoking it ends every
-- token it ever issued. Scope is 'read' and nothing else — an AI app is never
-- handed write access by this route, whatever it asks for. redact carries the
-- consent page's masking choice to every access token the connection issues,
-- refreshed ones included.
CREATE TABLE oauth_grants (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL REFERENCES oauth_clients(client_id),
  member_id    TEXT NOT NULL REFERENCES members(id),
  scope        TEXT NOT NULL CHECK (scope = 'read'),
  resource     TEXT NOT NULL,
  redact       INTEGER NOT NULL DEFAULT 1 CHECK (redact IN (0, 1)),
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX idx_oauth_grants_member ON oauth_grants(member_id);

-- An authorization code, by its SHA-256 only. Ten minutes, once. used_at is
-- kept rather than the row deleted so a second use is recognised as a replay
-- — which revokes the connection — instead of looking like a wrong code.
CREATE TABLE oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  grant_id       TEXT NOT NULL REFERENCES oauth_grants(id),
  client_id      TEXT NOT NULL REFERENCES oauth_clients(client_id),
  member_id      TEXT NOT NULL REFERENCES members(id),
  redirect_uri   TEXT NOT NULL,
  code_challenge TEXT NOT NULL,             -- PKCE, S256 only
  scope          TEXT NOT NULL CHECK (scope = 'read'),
  resource       TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  used_at        TEXT
);

-- Refresh tokens rotate: each is good for one refresh and is replaced in the
-- same response. used_at marks a rotated one, so presenting it again is
-- recognised as theft and revokes the whole connection (OAuth 2.1 §4.3.1).
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id   TEXT NOT NULL REFERENCES oauth_grants(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_oauth_refresh_grant ON oauth_refresh_tokens(grant_id);

-- The access token an AI app holds IS an API token: bgt_, hashed, read-only,
-- an hour long. So the deny-list, the rate limit, revocation, member removal
-- and last-used all apply to it without a line of new code. These say which
-- connection minted it, and so which to end when it is revoked by hand.
-- expires_at on such a row is an IST timestamp, not a date: an hour does not
-- fit in a date.
ALTER TABLE api_tokens ADD COLUMN oauth_client_id TEXT REFERENCES oauth_clients(client_id);
ALTER TABLE api_tokens ADD COLUMN oauth_grant_id TEXT REFERENCES oauth_grants(id);
CREATE INDEX idx_api_tokens_grant ON api_tokens(oauth_grant_id);

-- AI-3 · Whether what this token reads has account numbers, UPI IDs, phone
-- numbers and PAN masked (the MCP route applies it). Off for a token minted by
-- hand, which has always seen what its member sees.
ALTER TABLE api_tokens ADD COLUMN redact INTEGER NOT NULL DEFAULT 0 CHECK (redact IN (0, 1));
`,
  },
  {
    name: "0071-an-ai-connection-leaves-a-trail-of-what-it-read",
    sql: `
--------------------------------------------------------------------------------
-- What each AI connection asked for (src/ai/access-log.ts)
--------------------------------------------------------------------------------
-- One row per MCP tool call: the connection (an API token), the member it acts
-- as, the tool and its arguments. The answer is never kept — it is the
-- household's finances, and a second copy of them would sit in a table nobody
-- thinks of as sensitive. Not in events: a read changes nothing, and the event
-- log is the budget's history (R37). Pruned to 90 days and 2000 rows a member.
--
-- at is an IST timestamp from nowIST, compared as a string like every other.
--
-- token_id is deliberately not a foreign key, and the name is copied: an AI
-- app's access token lasts an hour and is deleted a day after it expires
-- (pruneOAuth), while what it read is kept for 90 days.
CREATE TABLE ai_access_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  token_id  TEXT NOT NULL,
  token_name TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id),
  tool      TEXT NOT NULL,
  arguments TEXT NOT NULL,
  ok        INTEGER NOT NULL CHECK (ok IN (0,1)),
  bytes     INTEGER NOT NULL,
  at        TEXT NOT NULL
);
CREATE INDEX idx_ai_access_log_member ON ai_access_log(member_id, id);

-- A token minted on Connect an AI (/tokens/ai) rather than for a script: that
-- page lists it with the AI apps; the API tokens page lists it as well.
ALTER TABLE api_tokens ADD COLUMN for_ai INTEGER NOT NULL DEFAULT 0 CHECK (for_ai IN (0, 1));
`,
  },
  {
    name: "0072-an-ai-may-change-what-it-was-allowed-to",
    sql: `
--------------------------------------------------------------------------------
-- AIW · Changes an AI connection makes (src/ai/writes.ts, docs/ai.md)
--------------------------------------------------------------------------------
-- A new event source, 'ai', so a change an AI made is told apart from one made
-- in the app or by a script: Activity filters on it and "undo this AI's
-- changes today" finds them. SQLite cannot alter a CHECK in place, so the log
-- is rebuilt, rows and sequence numbers exactly as they were. Nothing points
-- at events with a foreign key, so foreign_keys can stay on.
CREATE TABLE events_new (
  seq                INTEGER PRIMARY KEY AUTOINCREMENT,
  id                 TEXT NOT NULL UNIQUE,
  at                 TEXT NOT NULL,
  actor_member_id    TEXT REFERENCES members(id),
  real_member_id     TEXT REFERENCES members(id),
  source             TEXT NOT NULL
                     CHECK (source IN ('ui','import','rule','schedule','api','job','system','ai')),
  source_detail      TEXT,
  entity             TEXT NOT NULL,
  entity_id          TEXT,
  action             TEXT NOT NULL,
  before_json        TEXT,
  after_json         TEXT,
  summary            TEXT,
  idempotency_key    TEXT,
  undo_of_event_id   TEXT,
  undone_by_event_id TEXT
);
INSERT INTO events_new
  SELECT seq, id, at, actor_member_id, real_member_id, source, source_detail,
         entity, entity_id, action, before_json, after_json, summary,
         idempotency_key, undo_of_event_id, undone_by_event_id
    FROM events;
-- AUTOINCREMENT's high-water mark, which can sit above MAX(seq) when the last
-- rows were removed; carried over so no sequence number is ever handed out twice.
UPDATE sqlite_sequence
   SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0))
 WHERE name = 'events_new';
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'events_new', seq FROM sqlite_sequence
   WHERE name = 'events'
     AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'events_new');
DROP TABLE events;
ALTER TABLE events_new RENAME TO events;
CREATE INDEX idx_events_entity ON events(entity, entity_id, seq);
CREATE INDEX idx_events_at     ON events(at);
CREATE INDEX idx_events_actor  ON events(actor_member_id, seq);
-- "Everything this AI did today" is one idempotency key (ai:<connection>:<day>).
CREATE INDEX idx_events_idempotency ON events(idempotency_key);

-- A change an AI asked for and a member has not yet decided on. In AI_WRITE
-- standard mode, adding a transaction, assigning money and recording a
-- transfer land here instead of in the budget, and wait in Review.
--
-- connection_id is the OAuth grant for an app that signed in, or the API token
-- for one made on Connect an AI: an app's access token is replaced every hour,
-- and the connection is what the member recognises and approves. Not a foreign
-- key for the same reason as ai_access_log.token_id; the name is copied.
-- arguments is the tool's JSON as the model sent it; summary is the app's own
-- sentence for it, and why is the model's, shown beside the buttons.
CREATE TABLE ai_suggestions (
  id              TEXT PRIMARY KEY,
  member_id       TEXT NOT NULL REFERENCES members(id),
  connection_id   TEXT NOT NULL,
  token_id        TEXT NOT NULL,
  token_name      TEXT NOT NULL,
  tool            TEXT NOT NULL,
  arguments       TEXT NOT NULL,
  summary         TEXT NOT NULL,
  why             TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected')),
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  decided_by      TEXT REFERENCES members(id),
  result_event_id TEXT
);
CREATE INDEX idx_ai_suggestions_member ON ai_suggestions(member_id, status);
CREATE INDEX idx_ai_suggestions_connection ON ai_suggestions(connection_id, status);

-- Which connection a call came through (see above), and whether it was a write
-- that went through, so the daily cap counts writes rather than questions.
ALTER TABLE ai_access_log ADD COLUMN connection_id TEXT;
ALTER TABLE ai_access_log ADD COLUMN wrote INTEGER NOT NULL DEFAULT 0 CHECK (wrote IN (0, 1));
CREATE INDEX idx_ai_access_log_connection ON ai_access_log(connection_id, at);

-- An AI app's connection the member allowed to make changes (the budget:write
-- scope, ticked on the consent page). A column rather than a second value of
-- scope, whose CHECK says 'read' and stays true: what the app reads is the same.
ALTER TABLE oauth_grants ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0 CHECK (can_write IN (0, 1));
`,
  },
  {
    name: "0073-gmail-with-your-own-google-keys",
    sql: `
--------------------------------------------------------------------------------
-- GMAIL-BYO · A Google Cloud OAuth client the household brings, so Gmail can be
-- connected on a deployment that has no Google client of its own for it.
--------------------------------------------------------------------------------

-- owner is a member's id (their own keys) or 'household' (one set every member
-- without their own may use). client_secret is sealed with SECRETS_KEY
-- (src/gmail/secrets.ts), never plain, and the table is never exported.
-- set_by is not a foreign key on purpose: 'household' rows outlive the member
-- who typed them.
CREATE TABLE gmail_clients (
  owner         TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  set_by        TEXT NOT NULL,
  set_at        TEXT NOT NULL
);

-- A refresh token only renews under the client that issued it, so the
-- connection remembers which one that was. Null is the deployment's own
-- (GOOGLE_CLIENT_ID), which is every connection made before this.
ALTER TABLE gmail_connections ADD COLUMN client_id TEXT;
`,
  },
  {
    name: "0074-a-forwarding-address-for-bank-mail",
    sql: `
--------------------------------------------------------------------------------
-- FWD · A forwarding address: bank mail a member forwards in, read on arrival
-- (src/forwarding/, docs/forwarding.md)
--------------------------------------------------------------------------------

-- One address per member, as one Gmail connection is per member: forwarded
-- mail comes from somebody's mailbox, and routes among the accounts that
-- member can see. token is the random part of the address; it is the only
-- thing that lets mail in, so rotating it is replacing the row.
CREATE TABLE forwarding_addresses (
  member_id        TEXT PRIMARY KEY REFERENCES members(id),
  token            TEXT NOT NULL UNIQUE,
  created_at       TEXT NOT NULL,
  last_received_at TEXT
);

-- What arrived and what became of it, without the message: sender, subject
-- and an outcome, so a member can see that the filter works and why a message
-- imported nothing. confirmation is the code in Gmail's "confirm forwarding"
-- message, the one thing Gmail needs typed back before it forwards anything.
-- Kept 90 days, like everything forwarded (website/pricing.html).
CREATE TABLE forwarded_mail (
  id           TEXT PRIMARY KEY,
  member_id    TEXT NOT NULL REFERENCES members(id),
  received_at  TEXT NOT NULL,
  sender       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  signed       INTEGER NOT NULL CHECK (signed IN (0, 1)),
  outcome      TEXT NOT NULL
               CHECK (outcome IN ('read','nothing','not-a-bank','unsigned','confirmation','held')),
  detail       TEXT,
  confirmation TEXT
);
CREATE INDEX idx_forwarded_mail_member ON forwarded_mail(member_id, received_at);

-- A statement no password opened. A Gmail fetch can read it again next time;
-- a forwarded message arrives once, so its PDF waits here, sealed with
-- SECRETS_KEY, until the missing detail is entered. Deleted when it opens,
-- when the member deletes it, or at 90 days, whichever is first.
CREATE TABLE forwarded_statements (
  id          TEXT PRIMARY KEY,
  member_id   TEXT NOT NULL REFERENCES members(id),
  received_at TEXT NOT NULL,
  sender      TEXT NOT NULL,
  filename    TEXT NOT NULL,
  sealed      TEXT NOT NULL
);
CREATE INDEX idx_forwarded_statements_member ON forwarded_statements(member_id);
`,
  },
  {
    name: "0075-a-disbursement-knows-the-money-it-paid-in",
    sql: `
--------------------------------------------------------------------------------
-- ENG-22 · Borrowed money is not income. A disbursement paid into a budget
-- account (or a card, for an EMI conversion) names the transaction it wrote
-- there, so income figures can leave it out by link, never by its wording.
--------------------------------------------------------------------------------
ALTER TABLE loan_disbursements ADD COLUMN transaction_id TEXT REFERENCES transactions(id);

-- Since WEALTH-21 the disbursement's event carries both legs; the one on the
-- destination account is the money that arrived. Draws recorded before that
-- carry no legs and stay unlinked.
UPDATE loan_disbursements
   SET transaction_id = (
     SELECT t.id
       FROM events e,
            json_each(CASE WHEN json_valid(e.after_json) THEN e.after_json ELSE '{}' END,
                      '$.transactionIds') j
       JOIN transactions t ON t.id = j.value
      WHERE e.entity = 'loan' AND e.action = 'disburse'
        AND e.entity_id = loan_disbursements.loan_id
        AND json_extract(CASE WHEN json_valid(e.after_json) THEN e.after_json ELSE '{}' END, '$.id')
            = loan_disbursements.id
        AND t.account_id = loan_disbursements.destination_account_id
      LIMIT 1)
 WHERE destination = 'budget-account' AND destination_account_id IS NOT NULL;
CREATE INDEX idx_disbursements_tx ON loan_disbursements(transaction_id);

-- ENG-23 · A hand-valued asset sold into a budget account names the money it
-- brought in, so income figures can leave it out too. Sales recorded before
-- this kept only a memo, so they stay unlinked.
ALTER TABLE asset_valuations ADD COLUMN proceeds_transaction_id TEXT REFERENCES transactions(id);
`,
  },
  {
    name: "0076-a-payee-knows-whether-it-began-in-private",
    sql: `
--------------------------------------------------------------------------------
-- Decision 6 (P-1) · A payee first seen on a row some member cannot see is that
-- member's merchant, not a household name. 1 = its first row was hidden from
-- somebody; 0 = its first row was one everyone can see (or it predates this);
-- NULL = created and not yet placed on any row.
--
-- Such a payee, once nothing uses it any more (its only row renamed, purged or
-- taken back by undo), is deleted rather than left "used nowhere" and so listed
-- to every member. Payees from before this stay 0: nothing recorded where they
-- began.
--------------------------------------------------------------------------------
ALTER TABLE payees ADD COLUMN hidden_origin INTEGER DEFAULT 0;
`,
  },
  {
    name: "0077-the-tax-page-reads-the-annual-information-statement",
    sql: `
--------------------------------------------------------------------------------
-- TAX-AIS · What the department's Annual Information Statement says, read from
-- the member's own AIS PDF (src/import/ais.ts). Figures only: the file is not
-- kept, and neither is the PAN, the name, the address or any account number
-- in it. Per member and per financial year, like tax_declarations, and gone
-- with the member. A re-import replaces the member's year whole.
--------------------------------------------------------------------------------
CREATE TABLE ais_imports (
  member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  fy          INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  -- 1 when the PAN in the file was checked against the member's saved PAN;
  -- 0 when no PAN was saved to check it against.
  pan_checked INTEGER NOT NULL CHECK (pan_checked IN (0, 1)),
  -- [{"part":"Payment of taxes","lines":3}]: counts of what was not read,
  -- never the text, which can be an address or an account number.
  not_read    TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (member_id, fy)
);

CREATE TABLE ais_lines (
  id          TEXT PRIMARY KEY,
  member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  fy          INTEGER NOT NULL,
  section     TEXT NOT NULL CHECK (section IN ('tds', 'sft', 'other')),
  category    TEXT NOT NULL CHECK (category IN
                ('salary', 'interest-savings', 'interest-deposit', 'interest-other',
                 'dividend', 'securities-sale', 'unread')),
  code        TEXT,
  label       TEXT NOT NULL,
  source      TEXT NOT NULL,
  amount      INTEGER NOT NULL CHECK (amount >= 0),
  tds         INTEGER NOT NULL DEFAULT 0 CHECK (tds >= 0),
  FOREIGN KEY (member_id, fy) REFERENCES ais_imports(member_id, fy) ON DELETE CASCADE
);
CREATE INDEX idx_ais_lines_member_fy ON ais_lines (member_id, fy);
`,
  },
  {
    name: "0078-instalments-and-lots-are-found-by-their-transaction",
    sql: `
--------------------------------------------------------------------------------
-- td-12-01 P-B · What a transaction spent asks whether it was a card EMI
-- instalment (loan_payments) or an investment purchase (lots), and neither
-- table could be searched by the transaction: each question read every
-- instalment or every lot. Indexes only; no row changes.
--------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_loan_payments_transaction ON loan_payments (transaction_id);
CREATE INDEX IF NOT EXISTS idx_lots_transaction ON lots (transaction_id);
`,
  },
  {
    name: "0079-a-budget-has-a-currency",
    sql: `
--------------------------------------------------------------------------------
-- FX · Every figure in a budget — envelopes, Ready to Assign, targets, its
-- reports — is in one currency, the budget's. The rupee unless a household
-- with FEATURE_MULTI_CURRENCY chose otherwise when the budget was opened, so
-- every existing budget is what it always was.
--------------------------------------------------------------------------------
ALTER TABLE budgets ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR';
`,
  },
  {
    name: "0080-a-foreign-account-keeps-the-bank-s-figure",
    sql: `
--------------------------------------------------------------------------------
-- FX · An account in another currency than its budget's.
--
-- amount stays the budget's money, in the budget's currency, because that is
-- what the engine adds up and the identity is stated in (01 §1). Beside it, a
-- transaction in such an account keeps the figure the bank shows and the rate
-- that turned one into the other, frozen at its date (R33): rates move, the
-- budget does not. All three are NULL on every other transaction.
--   native_amount  · signed minor units of the account's own currency
--   fx_rate        · budget-currency units per one unit of the account's
--   fx_rate_source · 'market' (fx_rates for the date), 'manual' (typed), or
--                    'implied' (both sides of a transfer typed)
-- The account's opening balance is kept both ways for the same reason.
--------------------------------------------------------------------------------
ALTER TABLE transactions ADD COLUMN native_amount INTEGER;
ALTER TABLE transactions ADD COLUMN fx_rate REAL;
ALTER TABLE transactions ADD COLUMN fx_rate_source TEXT
  CHECK (fx_rate_source IS NULL OR fx_rate_source IN ('market','manual','implied'));
ALTER TABLE accounts ADD COLUMN opening_balance_native INTEGER;
ALTER TABLE accounts ADD COLUMN opening_fx_rate REAL;
`,
  },
  {
    name: "0081-a-gold-bond-knows-how-it-was-bought",
    sql: `
--------------------------------------------------------------------------------
-- BUDGET26-1 · Whether a holding is a Sovereign Gold Bond, and how it was
-- bought. From 1 April 2026 a bond's redemption is exempt only for an
-- individual who held it "from the date of original issue till maturity"
-- (s70(1)(x), Income-tax Act 2025, as the Union Budget 2026 amended it). A
-- bond bought on the exchange, or redeemed early, is taxed as a listed
-- security. 'issue' = subscribed at issue from the RBI; 'exchange' = bought on
-- the exchange; NULL = not an SGB, or not recorded, which is taxed as before
-- and so can never understate the tax. On the holding, not the instrument:
-- one series can be bought at issue in one account and on NSE in another.
--------------------------------------------------------------------------------
ALTER TABLE holdings ADD COLUMN sgb_origin TEXT
  CHECK (sgb_origin IS NULL OR sgb_origin IN ('issue', 'exchange'));
`,
  },
  {
    name: "0082-an-nps-account-holds-several-schemes",
    sql: `
--------------------------------------------------------------------------------
-- CAS-NPS · An NPS account read from a depository CAS (src/import/cas.ts), and
-- the NPS Multiple Scheme Framework (PFRDA, from 01-10-2025): one PRAN can hold
-- several schemes, in Tier I and in Tier II. The account itself is a
-- 'retirement' tracking account like any other, valued by a dated valuation, so
-- net worth and every other screen keep reading it the way they always did.
-- These two tables say what is inside it.
--
-- nps_accounts: which retirement account is an NPS account. Only the PRAN's
-- last four digits are kept, the way a card is known by its last four: enough
-- to recognise the next statement, not enough to be an identifier. sector is
-- what the exit rules turn on (src/domain/nps.ts): a government employee's
-- NPS still exits 60/40, everybody else's 80/20.
--
-- nps_scheme_balances: what each scheme held on a statement's "as on" date.
-- A snapshot, not a ledger: the CAS gives units and NAV, not what they cost,
-- so nothing here is a lot and nothing pretends to know a gain. units are in
-- ten-thousandths, because NPS prints four places.
--------------------------------------------------------------------------------
CREATE TABLE nps_accounts (
  account_id  TEXT PRIMARY KEY REFERENCES accounts(id),
  pran_last4  TEXT CHECK (pran_last4 IS NULL OR length(pran_last4) = 4),
  cra         TEXT,
  sector      TEXT NOT NULL DEFAULT 'non-government'
              CHECK (sector IN ('non-government', 'government')),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_nps_accounts_pran ON nps_accounts (pran_last4);

CREATE TABLE nps_scheme_balances (
  id           TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL REFERENCES accounts(id),
  as_of        TEXT NOT NULL,
  tier         TEXT NOT NULL CHECK (tier IN ('I', 'II')),
  scheme       TEXT NOT NULL,
  pfm          TEXT,
  scheme_class TEXT CHECK (scheme_class IS NULL OR scheme_class IN ('E', 'C', 'G', 'A')),
  units        INTEGER NOT NULL CHECK (units >= 0),
  nav          INTEGER NOT NULL CHECK (nav >= 0),
  value        INTEGER NOT NULL CHECK (value >= 0),
  created_at   TEXT NOT NULL,
  created_by   TEXT
);
CREATE UNIQUE INDEX idx_nps_scheme_balances ON nps_scheme_balances (account_id, as_of, tier, scheme);
`,
  },
  {
    name: "0083-a-provident-fund-can-follow-the-government-rate",
    sql: `
--------------------------------------------------------------------------------
-- RATES-1 · A PPF's rate is reset every quarter and an EPF's every year, but a
-- deposit's terms carried one rate for its whole life, so changing it re-priced
-- every past day too. rate_source says where the rate comes from: 'own' is the
-- one rate_bp for the deposit's whole life, exactly as before (every existing
-- row); 'government' is a PPF or EPF that earns, month by month, the rate in
-- src/deposits/government-rates.ts. For those, rate_bp keeps the rate in force
-- when the terms were saved, for the description only. The CHECK on kind is in
-- the domain (checkTerms), where the refusal is a sentence.
--------------------------------------------------------------------------------
ALTER TABLE deposit_terms ADD COLUMN rate_source TEXT NOT NULL DEFAULT 'own'
  CHECK (rate_source IN ('own', 'government'));
`,
  },
  {
    name: "0084-a-card-billing-cycle-can-change-and-keep-its-history",
    sql: `
--------------------------------------------------------------------------------
-- CARDS-REG-1 · A card's billing cycle can move, and the cycles before the move
-- stay as they were.
--
-- RBI's card Directions (2025, para 29) give every cardholder the option to
-- change a credit card's billing cycle at least once. accounts.statement_day
-- holds one day, and the register labels every charge with the cycle it bills
-- in from that one day, so changing it relabelled years of history: a charge
-- on 25-03 that was on the 18-04 statement read as billing on 05-04.
--
-- Each change is a row: from which date statements fall on the new day, and
-- the day they fell on before it. accounts.statement_day stays the current
-- day, so nothing that only looks forward changes; whatever labels the past
-- reads the day that applied then. A statement already recorded keeps its own
-- dates in card_statements and is untouched either way.
--------------------------------------------------------------------------------
CREATE TABLE card_cycle_changes (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts(id),
  -- Statements dated on or after this day fall on new_day.
  effective_from TEXT NOT NULL,
  old_day        INTEGER NOT NULL CHECK (old_day BETWEEN 1 AND 31),
  new_day        INTEGER NOT NULL CHECK (new_day BETWEEN 1 AND 31),
  created_at     TEXT NOT NULL,
  created_by     TEXT REFERENCES members(id)
);
CREATE INDEX idx_card_cycle_changes ON card_cycle_changes(account_id, effective_from);
`,
  },
  {
    name: "0085-a-hosted-household-records-consent-erasure-and-sign-ins",
    sql: `
--------------------------------------------------------------------------------
-- DPDP · What a hosted instance owes the people whose data it holds, under the
-- Digital Personal Data Protection Rules, 2025 (G.S.R. 846(E), 13-11-2025;
-- Rules 3, 6 and 8 in force from 13-05-2027). Used only where HOSTED is on
-- (src/privacy/settings.ts); a self-hosted install creates the tables and
-- never writes to them.
--
-- privacy_consents · Each consent a member gave, and when they took it back.
-- 'notice' is the privacy notice, by version, so a new version asks again;
-- 'gmail' and 'ai' are the two purposes that send data somewhere else. ref
-- names the connection (an oauth grant or an api token) for 'ai'. Rows are
-- never updated except to set withdrawn_at, so the history is the evidence.
--
-- erasure_requests · A member's or the whole household's request to be
-- erased, which waits 48 hours so it can be cancelled, then runs. member_id
-- and requested_by are not foreign keys on purpose: the request is the record
-- that the erasure happened and has to outlive the member it erased.
--
-- security_log · Sign-ins, consent changes, exports, erasures and AI
-- connections, for the operator. Kept a year at least (Rule 6(1)(e) and
-- 8(3)), then pruned. No amounts, no names, no form bodies: an event kind, a
-- member id, a short detail and the client address the request came from.
--------------------------------------------------------------------------------
CREATE TABLE privacy_consents (
  id           TEXT PRIMARY KEY,
  member_id    TEXT NOT NULL REFERENCES members(id),
  purpose      TEXT NOT NULL CHECK (purpose IN ('notice', 'gmail', 'ai')),
  version      TEXT NOT NULL,
  ref          TEXT,
  given_at     TEXT NOT NULL,
  withdrawn_at TEXT
);
CREATE INDEX idx_privacy_consents_member ON privacy_consents (member_id, purpose);

CREATE TABLE erasure_requests (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL CHECK (scope IN ('member', 'household')),
  member_id     TEXT,
  requested_by  TEXT NOT NULL,
  requested_at  TEXT NOT NULL,
  due_at        TEXT NOT NULL,
  -- 15 §6A · What happens to a balance between them and the household, chosen
  -- by them when they asked; null when nothing was outstanding.
  resolution    TEXT CHECK (resolution IN ('release', 'family-loan', 'call-it-even')),
  cancelled_at  TEXT,
  cancelled_by  TEXT,
  completed_at  TEXT,
  -- Why a due request did not run (a balance needing a new decision), shown
  -- to the member until they choose again or cancel.
  held_reason   TEXT,
  CHECK ((scope = 'member') = (member_id IS NOT NULL))
);

CREATE TABLE security_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,
  member_id  TEXT,
  detail     TEXT,
  ip_hint    TEXT
);
CREATE INDEX idx_security_log_at ON security_log (at);
`,
  },
  {
    name: "0086-a-family-handbook-and-view-only-members",
    sql: `
--------------------------------------------------------------------------------
-- FAMILY-1 · Who inherits each thing, and where its papers are
--
-- Families who lose the person who kept the money cannot find it, and an
-- account with no nominee, or an outdated one, is the most common reason the
-- money is hard to claim. Insurance already kept a nominee; accounts (which a
-- deposit, a loan and a demat or fund folio all are) and holdings did not.
--
-- nominee: the name(s) as registered with the institution, free text, because
-- a nominee is rarely a member and is often two people with shares.
-- papers_kept: where the passbook, bond, policy document or locker key is.
-- contact: the branch, relationship manager or claims line to call.
-- A holding's own nominee is for a folio nominated differently from the
-- demat or fund account it sits in; empty, the account's applies.
-- None of these is a secret the way a policy number is: they are what the
-- family handbook (src/domain/handbook.ts) prints for the people left behind.
--
-- FAMILY-2 · A view-only member
--
-- A parent or a grown child who wants to see the family's net worth and
-- holdings, and the handbook, without budgeting with the household. role
-- 'viewer' signs in like anyone else (password link, Google, OIDC) and can
-- read only those screens; every change is refused in src/app.ts before any
-- handler runs. Every existing member stays 'member'. A viewer counts towards
-- MAX_MEMBERS: it is one more person who can sign in and read the household's
-- figures.
--------------------------------------------------------------------------------
ALTER TABLE members ADD COLUMN role TEXT NOT NULL DEFAULT 'member'
  CHECK (role IN ('member', 'viewer'));

ALTER TABLE accounts ADD COLUMN nominee TEXT;
ALTER TABLE accounts ADD COLUMN papers_kept TEXT;
ALTER TABLE accounts ADD COLUMN contact TEXT;

ALTER TABLE holdings ADD COLUMN nominee TEXT;
ALTER TABLE holdings ADD COLUMN papers_kept TEXT;

ALTER TABLE insurance_policies ADD COLUMN papers_kept TEXT;
ALTER TABLE insurance_policies ADD COLUMN contact TEXT;
`,
  },
  {
    name: "0087-capital-losses-carry-forward-a-filing-date-and-form-121",
    sql: `
--------------------------------------------------------------------------------
-- LOSSES-1, TAX-5, FORM121-1 · Three things the tax estimate needs to know
-- that nothing stored could tell it.
--
-- tax_loss_carry_forward · A capital loss brought into tax year fy from the
-- year it arose (origin_fy), as the person's last return carried it
-- (Schedule CFL), short- and long-term. The Act carries a capital loss for
-- eight tax years (s111 of the Income-tax Act, 2025; old s74). The app also
-- works these out from its own earlier years; a row here is the person's
-- figure for that origin year and replaces the app's. One member's, never
-- shown to another, like tax_declarations.
--
-- tax_declarations.filing_date · The day the return was, or will be, filed:
-- interest for filing late (s423; old 234A) runs from the day after the due
-- date to this day, and interest on a shortfall of advance tax (s424; old
-- 234B) runs to it. Null is not known, and nothing is charged for it.
--
-- deposit_terms.form121_fy · The tax year a Form 121 (s393(6); it replaced
-- 15G and 15H from tax year 2026-27) was given to the bank for this deposit,
-- so the deposit's projected TDS that year is nil. Form 121 is per payer and
-- per year, so a later year asks again.
--------------------------------------------------------------------------------
CREATE TABLE tax_loss_carry_forward (
  member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  fy         INTEGER NOT NULL,
  origin_fy  INTEGER NOT NULL,
  stcl       INTEGER NOT NULL DEFAULT 0 CHECK (stcl >= 0),
  ltcl       INTEGER NOT NULL DEFAULT 0 CHECK (ltcl >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (member_id, fy, origin_fy),
  CHECK (origin_fy < fy)
);

ALTER TABLE tax_declarations ADD COLUMN filing_date TEXT;

ALTER TABLE deposit_terms ADD COLUMN form121_fy INTEGER;
`,
  },
  {
    name: "0088-employee-share-grants-vests-and-sbi-tt-rates",
    sql: `
--------------------------------------------------------------------------------
-- RSU-1 · Shares from an employer: RSUs, ESOPs and ESPP purchases.
--
-- A grant is a promise of units on a schedule; nothing is owned until a unit
-- vests (or, for an option, is exercised). So the grant is its own row, not a
-- holding: its unvested units are shown and never counted in net worth. Each
-- vest is a row too, with the fair market value the employer used and the
-- rupee rate, because the perquisite taxed as salary and the cost of
-- acquisition for capital gains are both that FMV (incometaxindia.gov.in,
-- "Taxation of Employee Stock Option Plan (ESOP)", read 04-12-2026). A vest
-- writes an ordinary lot into the holding at that FMV, so the portfolio,
-- gains and net worth need nothing new; lot_id and cover_event_id point at
-- what it wrote. account_id is repeated on the vest so privacy (a private
-- broker account) hides the row without a join.
--
-- tt_buying_rates · SBI's telegraphic transfer buying rate, which Income-tax
-- Rules 2026 r.206/r.207 (and r.115/r.26 before them) use to turn foreign
-- income into rupees. fx_rates holds the ECB reference rate the daily job
-- fetches; SBI does not publish a free feed, so these are entered by hand and
-- kept apart, one per currency and date.
--
-- foreign_income_choices · Per member and tax year, whether the tax estimate
-- adds the perquisite (usually already in Form 16, so off by default) and
-- foreign dividends (on by default).
--------------------------------------------------------------------------------
CREATE TABLE equity_grants (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  instrument_id   TEXT NOT NULL REFERENCES instruments(id),
  kind            TEXT NOT NULL CHECK (kind IN ('rsu', 'esop', 'espp')),
  employer        TEXT NOT NULL,
  grant_date      TEXT NOT NULL,
  -- Milliunits, like lots.
  units           INTEGER NOT NULL CHECK (units > 0),
  -- Micro-units of the instrument's currency per unit; 0 for an RSU.
  exercise_price  INTEGER NOT NULL DEFAULT 0 CHECK (exercise_price >= 0),
  vest_start      TEXT NOT NULL,
  cliff_months    INTEGER NOT NULL DEFAULT 0 CHECK (cliff_months >= 0),
  every_months    INTEGER NOT NULL CHECK (every_months > 0),
  total_months    INTEGER NOT NULL CHECK (total_months > 0),
  note            TEXT,
  cancelled_at    TEXT,
  created_at      TEXT NOT NULL,
  created_by      TEXT REFERENCES members(id)
);
CREATE INDEX idx_equity_grants_account ON equity_grants(account_id);

CREATE TABLE equity_vests (
  id              TEXT PRIMARY KEY,
  grant_id        TEXT NOT NULL REFERENCES equity_grants(id),
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  vest_date       TEXT NOT NULL,
  units           INTEGER NOT NULL CHECK (units > 0),
  -- Micro-units of the instrument's currency per unit.
  fmv             INTEGER NOT NULL CHECK (fmv > 0),
  -- Rupees for one unit of the currency, and the date it was for.
  rate            REAL NOT NULL CHECK (rate > 0),
  rate_date       TEXT NOT NULL,
  rate_source     TEXT NOT NULL,
  -- Paise: (FMV less exercise price) x units x rate.
  perquisite      INTEGER NOT NULL,
  -- Sell-to-cover: units sold on the day for the tax withheld.
  cover_units     INTEGER NOT NULL DEFAULT 0 CHECK (cover_units >= 0),
  cover_price     INTEGER,
  lot_id          TEXT REFERENCES lots(id),
  -- The sale the sell-to-cover wrote, consuming this vest's units only.
  cover_event_id  TEXT REFERENCES holding_events(id),
  created_at      TEXT NOT NULL,
  created_by      TEXT REFERENCES members(id)
);
CREATE INDEX idx_equity_vests_grant ON equity_vests(grant_id, vest_date);

CREATE TABLE tt_buying_rates (
  currency    TEXT NOT NULL,
  as_of       TEXT NOT NULL,
  rate        REAL NOT NULL CHECK (rate > 0),
  source      TEXT NOT NULL DEFAULT 'manual',
  created_at  TEXT NOT NULL,
  PRIMARY KEY (currency, as_of)
);

CREATE TABLE foreign_income_choices (
  member_id       TEXT NOT NULL REFERENCES members(id),
  fy              INTEGER NOT NULL,
  add_perquisite  INTEGER NOT NULL DEFAULT 0,
  add_dividends   INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (member_id, fy)
);
`,
  },
  {
    name: "0089-epf-member-ids-account-residence-and-days-in-india",
    sql: `
--------------------------------------------------------------------------------
-- EPF-2 · One EPF across employers. A job change opens a new member ID under
-- the same UAN, and an old one is easy to forget until it is transferred. Each
-- row is one member ID (employer period) on an EPF account: when it ran,
-- whether its balance has been moved on, and the passbook's employee, employer
-- and pension (EPS) figures as of a date, when somebody has them. Two UANs on
-- one person's EPF accounts is shown as needing a merger; nothing is merged.
--
-- epf_accounts · Two facts the tax note on PF interest needs: whether the
-- account's register holds only the member's own contributions (employee share
-- and VPF), and whether the employer contributes at all (the threshold is
-- ₹2,50,000 a year, or ₹5,00,000 where no employer contributes: Income-tax Act,
-- 2025, Schedule II, Sl. No. 4; Rule 277 of the 2026 Rules; read 04-12-2026).
--
-- NRI-1 · account_residence_tags · An Indian bank account or deposit held
-- under FEMA as NRE, NRO or FCNR(B). No row is an ordinary resident account.
-- A separate table rather than a column on accounts so that an account's own
-- form and its history stay as they were.
--
-- NRI-2 · member_residency and member_stays · Days in India, per member, from
-- the dates they arrived and left, for the residence test in section 6. These
-- are the member's own: like the tax declaration, they are never shown to
-- another member and write nothing to the household's activity log.
-- before_log says where they lived before the first stay entered ('india' or
-- 'abroad'), so the four- and seven-year look-backs have something to count.
--------------------------------------------------------------------------------
CREATE TABLE epf_member_ids (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  uan             TEXT,
  member_id       TEXT NOT NULL,
  employer        TEXT,
  joined_on       TEXT,
  left_on         TEXT,
  transferred     INTEGER NOT NULL DEFAULT 0 CHECK (transferred IN (0, 1)),
  employee_share  INTEGER CHECK (employee_share IS NULL OR employee_share >= 0),
  employer_share  INTEGER CHECK (employer_share IS NULL OR employer_share >= 0),
  pension_share   INTEGER CHECK (pension_share IS NULL OR pension_share >= 0),
  shares_as_of    TEXT,
  created_at      TEXT NOT NULL,
  created_by      TEXT REFERENCES members(id)
);
CREATE INDEX idx_epf_member_ids_account ON epf_member_ids (account_id);

CREATE TABLE epf_accounts (
  account_id               TEXT PRIMARY KEY REFERENCES accounts(id),
  register_own_share       INTEGER NOT NULL DEFAULT 0 CHECK (register_own_share IN (0, 1)),
  no_employer_contribution INTEGER NOT NULL DEFAULT 0 CHECK (no_employer_contribution IN (0, 1)),
  updated_at               TEXT NOT NULL
);

CREATE TABLE account_residence_tags (
  account_id  TEXT PRIMARY KEY REFERENCES accounts(id),
  tag         TEXT NOT NULL CHECK (tag IN ('nre', 'nro', 'fcnr')),
  updated_at  TEXT NOT NULL
);

CREATE TABLE member_residency (
  member_id          TEXT PRIMARY KEY REFERENCES members(id),
  citizen_or_pio     INTEGER NOT NULL DEFAULT 1 CHECK (citizen_or_pio IN (0, 1)),
  citizen            INTEGER NOT NULL DEFAULT 1 CHECK (citizen IN (0, 1)),
  employment_abroad  INTEGER NOT NULL DEFAULT 0 CHECK (employment_abroad IN (0, 1)),
  visiting           INTEGER NOT NULL DEFAULT 0 CHECK (visiting IN (0, 1)),
  income_over_15l    INTEGER NOT NULL DEFAULT 0 CHECK (income_over_15l IN (0, 1)),
  taxed_elsewhere    INTEGER NOT NULL DEFAULT 1 CHECK (taxed_elsewhere IN (0, 1)),
  fema_outside_india INTEGER NOT NULL DEFAULT 0 CHECK (fema_outside_india IN (0, 1)),
  before_log         TEXT NOT NULL DEFAULT 'india' CHECK (before_log IN ('india', 'abroad')),
  updated_at         TEXT NOT NULL
);

CREATE TABLE member_stays (
  id          TEXT PRIMARY KEY,
  member_id   TEXT NOT NULL REFERENCES members(id),
  arrived_on  TEXT NOT NULL,
  left_on     TEXT,
  created_at  TEXT NOT NULL,
  CHECK (left_on IS NULL OR left_on >= arrived_on)
);
CREATE INDEX idx_member_stays_member ON member_stays (member_id, arrived_on);
`,
  },
  {
    name: "0090-a-forecast-can-keep-named-what-if-scenarios",
    sql: `
--------------------------------------------------------------------------------
-- FORECAST-1 · Saved what-if scenarios for the cash-flow forecast.
--
-- The forecast itself is computed on every look from what the app already
-- holds (schedules, loans, cards, deposits, policies, advance tax) and stores
-- nothing. A scenario is the one thing that has to persist: a name and a list
-- of changes laid over that baseline ("salary up from April", "prepay the car
-- loan in June", "a new loan for the car"). It never writes to the ledger;
-- changes_json is read by src/domain/forecast.ts and nothing else.
--
-- member_id is whoever made it. 'private' (the default) is theirs alone; a
-- 'household' scenario is shown to every member and may not name anything
-- that is private to somebody (the domain refuses it). Soft-deleted so an
-- undo can put it back.
--------------------------------------------------------------------------------
CREATE TABLE forecast_scenarios (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  member_id    TEXT NOT NULL REFERENCES members(id),
  visibility   TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'household')),
  changes_json TEXT NOT NULL DEFAULT '[]',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX idx_forecast_scenarios_member ON forecast_scenarios (member_id);
`,
  },
  {
    name: "0091-gold-jewellery-chits-domestic-help-and-gifts",
    sql: `
--------------------------------------------------------------------------------
-- LEDGERS-1 · Four small registers Indian households keep by hand.
--
-- gold_rates · The 24-carat rate per gram, in paise, that jewellery is valued
-- at. Nothing in the app fetches an Indian gold rate (prices come from AMFI
-- and Alpha Vantage, and SafeGold's only from its statements), so a member
-- types it, or the latest SafeGold statement rate stands in, and the screen
-- says which. One row per day; the newest on or before a date is that date's.
--
-- jewellery · A piece of gold jewellery. Its value, sale and gains are the
-- portfolio's: each piece is its own instrument (a commodity counted as gold,
-- one unit a gram of the piece's net weight) held in a commodity account, so
-- net worth, allocation, the sale form and the capital gains statement treat
-- it as they treat any gold. This row is what the portfolio has no columns
-- for: karat, gross weight, where it is kept and the loan it is pledged
-- against. Weights are milligrams. The account carries the owner and privacy.
--
-- chits, chit_months · A chit fund membership and what each month's auction
-- returned as a dividend and what was paid. The position counts in net worth.
--
-- helpers, helper_entries · Pay for domestic help: a pay rate that can change,
-- advances and their recovery, bonuses and leave deductions.
--
-- gifts · Gifts given and received at weddings and functions.
--
-- The last three carry their own holder and visibility, as insurance_policies
-- does, and member-scope.ts hides a private one from everybody else.
--------------------------------------------------------------------------------
CREATE TABLE gold_rates (
  as_of        TEXT PRIMARY KEY,
  rate_24k     INTEGER NOT NULL CHECK (rate_24k > 0),
  created_at   TEXT NOT NULL,
  created_by   TEXT REFERENCES members(id)
);

CREATE TABLE jewellery (
  id              TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  holding_id      TEXT NOT NULL REFERENCES holdings(id),
  instrument_id   TEXT NOT NULL REFERENCES instruments(id),
  name            TEXT NOT NULL,
  karat           INTEGER NOT NULL CHECK (karat IN (24, 22, 18, 14)),
  gross_mg        INTEGER NOT NULL CHECK (gross_mg > 0),
  net_mg          INTEGER NOT NULL CHECK (net_mg > 0 AND net_mg <= gross_mg),
  kept            TEXT NOT NULL CHECK (kept IN ('home', 'locker', 'pledged')),
  pledged_loan_id TEXT REFERENCES loans(id),
  making_charges  INTEGER NOT NULL DEFAULT 0 CHECK (making_charges >= 0),
  purchase_transaction_id TEXT REFERENCES transactions(id),
  note            TEXT,
  sold_on         TEXT,
  created_at      TEXT NOT NULL,
  created_by      TEXT REFERENCES members(id),
  deleted_at      TEXT
);
CREATE INDEX idx_jewellery_account ON jewellery(account_id);

CREATE TABLE chits (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  foreman          TEXT,
  chit_value       INTEGER NOT NULL CHECK (chit_value > 0),
  members_count    INTEGER NOT NULL CHECK (members_count >= 2),
  months           INTEGER NOT NULL CHECK (months >= 2),
  instalment       INTEGER NOT NULL CHECK (instalment > 0),
  -- The month of the first instalment.
  start_month      TEXT NOT NULL,
  -- The foreman's commission, in basis points of the chit value.
  commission_bp    INTEGER NOT NULL DEFAULT 0 CHECK (commission_bp >= 0 AND commission_bp <= 10000),
  won_month        INTEGER CHECK (won_month IS NULL OR won_month >= 1),
  bid_discount     INTEGER CHECK (bid_discount IS NULL OR bid_discount >= 0),
  prize_received   INTEGER CHECK (prize_received IS NULL OR prize_received >= 0),
  prize_date       TEXT,
  holder_member_id TEXT REFERENCES members(id),
  visibility       TEXT NOT NULL DEFAULT 'household' CHECK (visibility IN ('household', 'private')),
  note             TEXT,
  created_at       TEXT NOT NULL,
  created_by       TEXT REFERENCES members(id),
  deleted_at       TEXT
);

CREATE TABLE chit_months (
  chit_id     TEXT NOT NULL REFERENCES chits(id),
  month_no    INTEGER NOT NULL CHECK (month_no >= 1),
  dividend    INTEGER NOT NULL DEFAULT 0 CHECK (dividend >= 0),
  paid        INTEGER CHECK (paid IS NULL OR paid >= 0),
  paid_on     TEXT,
  PRIMARY KEY (chit_id, month_no)
);

CREATE TABLE helpers (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  role             TEXT,
  payee_id         TEXT REFERENCES payees(id),
  -- The day of the month pay falls due.
  pay_day          INTEGER NOT NULL DEFAULT 1 CHECK (pay_day BETWEEN 1 AND 31),
  started_on       TEXT NOT NULL,
  ended_on         TEXT,
  holder_member_id TEXT REFERENCES members(id),
  visibility       TEXT NOT NULL DEFAULT 'household' CHECK (visibility IN ('household', 'private')),
  note             TEXT,
  created_at       TEXT NOT NULL,
  created_by       TEXT REFERENCES members(id),
  deleted_at       TEXT
);

-- 'rate' is the monthly pay from its date on; the rest are amounts on a day.
CREATE TABLE helper_entries (
  id             TEXT PRIMARY KEY,
  helper_id      TEXT NOT NULL REFERENCES helpers(id),
  date           TEXT NOT NULL,
  kind           TEXT NOT NULL
                 CHECK (kind IN ('rate', 'paid', 'advance', 'recovery', 'bonus', 'deduction')),
  amount         INTEGER NOT NULL CHECK (amount >= 0),
  note           TEXT,
  transaction_id TEXT REFERENCES transactions(id),
  created_at     TEXT NOT NULL,
  created_by     TEXT REFERENCES members(id)
);
CREATE INDEX idx_helper_entries ON helper_entries(helper_id, date);

CREATE TABLE gifts (
  id               TEXT PRIMARY KEY,
  direction        TEXT NOT NULL CHECK (direction IN ('given', 'received')),
  person           TEXT NOT NULL,
  family           TEXT,
  occasion         TEXT,
  date             TEXT NOT NULL,
  amount           INTEGER CHECK (amount IS NULL OR amount > 0),
  item             TEXT,
  transaction_id   TEXT REFERENCES transactions(id),
  holder_member_id TEXT REFERENCES members(id),
  visibility       TEXT NOT NULL DEFAULT 'household' CHECK (visibility IN ('household', 'private')),
  note             TEXT,
  created_at       TEXT NOT NULL,
  created_by       TEXT REFERENCES members(id),
  deleted_at       TEXT,
  CHECK (amount IS NOT NULL OR item IS NOT NULL)
);
CREATE INDEX idx_gifts_person ON gifts(family, person);
`,
  },
  {
    name: "0092-an-import-is-previewed-before-anything-is-written",
    sql: `
--------------------------------------------------------------------------------
-- REVIEW-3 · An uploaded statement is read, counted and shown before any of
-- it is written.
--
-- Importing a CSV or PDF used to stage its rows at once, and two things went
-- further than Review: an auto-approve rule posted its rows straight into the
-- ledger, and a row matched by the bank's reference marked a ledger row
-- cleared. Nobody saw the counts until afterwards.
--
-- A preview holds the rows exactly as read (payload_json: the records, the
-- unreadable rows, and what to do on confirmation, such as a column mapping
-- to remember), for the member who uploaded the file and nobody else. Its
-- counts are worked out by running the import and rolling it back, so they
-- are what confirming will do. Confirming imports it and deletes the row;
-- discarding deletes it; one left alone is deleted after a day. It is not
-- household data: not exported, not counted by backup, and erased with its
-- member.
--------------------------------------------------------------------------------
CREATE TABLE import_previews (
  id           TEXT PRIMARY KEY,
  member_id    TEXT NOT NULL REFERENCES members(id),
  account_id   TEXT NOT NULL REFERENCES accounts(id),
  source       TEXT NOT NULL CHECK (source IN ('csv', 'pdf')),
  adapter      TEXT NOT NULL,
  file_name    TEXT,
  row_count    INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_import_previews_member ON import_previews (member_id, created_at);
`,
  },
  {
    name: "0093-an-nps-scheme-keeps-its-identity-when-renamed",
    sql: `
--------------------------------------------------------------------------------
-- CASJAN-2 · PFRDA renamed NPS schemes from 01-12-2026: "<pension fund> NPS
-- <name>", "Tier II" at the end for Tier II, and the A to E category codes out
-- of the name (Circular PFRDA/2026/47/REG-PF/10 of 28-08-2026, amended by
-- PFRDA/2026/52/REG-PF/12 of 02-11-2026; read 03-12-2026 as reproduced on
-- staffnews.in). nps_scheme_balances kept a scheme only by its printed name,
-- so a statement after the change read every scheme as a different one.
--
-- scheme_key is the scheme's identity across statements: the scheme ID the
-- statement prints, when it prints one; else the key of the scheme it
-- continues from the statement before (the same name, or the one scheme in
-- that tier renamed); else one made from its first name. Rows recorded before
-- this have none, and the next import gives the scheme one.
--------------------------------------------------------------------------------
ALTER TABLE nps_scheme_balances ADD COLUMN scheme_key TEXT;
CREATE INDEX idx_nps_scheme_balances_key ON nps_scheme_balances (account_id, scheme_key);
`,
  },
  {
    name: "0094-the-tax-year-a-member-left-india-for-a-job",
    sql: `
--------------------------------------------------------------------------------
-- TD6-P5b · Section 6(3) of the Income-tax Act, 2025 (Explanation 1(a) to s6
-- of the 1961 Act) lifts the 60-day test for a citizen who "leaves India in
-- any tax year" for employment outside India or as crew of an Indian ship:
-- that year only (incometaxindia.gov.in/w/section-6-1, read 06-12-2026).
-- employment_abroad alone was applied to every year. left_for_job_fy is the
-- tax year (its first calendar year) they left; null where not given, and
-- then no year has the exception. Rows saved before this have none.
--------------------------------------------------------------------------------
ALTER TABLE member_residency ADD COLUMN left_for_job_fy INTEGER
  CHECK (left_for_job_fy IS NULL OR left_for_job_fy BETWEEN 1900 AND 2999);
`,
  },
  {
    name: "0095-the-highest-price-on-31-january-2018",
    sql: `
--------------------------------------------------------------------------------
-- WEALTH-40 · s112A grandfathering (s55(2)(ac), inserted by the Finance Act
-- 2018) takes the fair market value of a listed share on 31-01-2018 as "the
-- highest price of the capital asset quoted on such exchange on the said
-- date"; when it was not traded that day, the highest price on the trading
-- day before; for a unit not listed, its NAV on that date. The price history
-- holds one price a day, usually the close, so a close stood in for the high.
-- gf_price is that highest price (or NAV) in millionths of the instrument's
-- currency per unit, as quoted that day, before any later split or bonus;
-- gf_price_date is the day it was quoted (31-01-2018, or the trading day
-- before when there was no trade). Null until somebody enters it.
--------------------------------------------------------------------------------
ALTER TABLE instruments ADD COLUMN gf_price INTEGER CHECK (gf_price IS NULL OR gf_price > 0);
ALTER TABLE instruments ADD COLUMN gf_price_date TEXT
  CHECK (gf_price_date IS NULL OR gf_price_date <= '2018-01-31');
`,
  },
  {
    name: "0096-deposit-interest-on-the-tax-page",
    sql: `
--------------------------------------------------------------------------------
-- TAX-40 · The tax page leaves out the FD/RD interest it projects for the TDS
-- table. It is now a line of income from other sources, worked out from the
-- deposits' terms; deposit_interest is the member's own figure for it, and
-- null uses the projection. Rows saved before this have none.
--------------------------------------------------------------------------------
ALTER TABLE tax_declarations ADD COLUMN deposit_interest INTEGER
  CHECK (deposit_interest IS NULL OR deposit_interest >= 0);
`,
  },
  {
    name: "0097-business-trust-units",
    rebuildsTable: true,
    sql: `
--------------------------------------------------------------------------------
-- TAX-65 · A unit of a business trust (a REIT or an InvIT) is taxed with listed
-- equity: s111A and s112A of the 1961 Act, s196 and s198 of the 2025 Act, each
-- naming "a unit of a business trust" sold with securities transaction tax.
-- With no kind of its own a REIT went in as an ETF or "other" and down the s112
-- path. instruments.kind gains 'business-trust'. SQLite cannot alter a CHECK
-- in place, so the table is rebuilt (as 0026 did accounts), every column kept
-- in order, with foreign keys off around it (holdings, prices, price_fetches,
-- equity_grants and jewellery point here). It has no triggers; its one index
-- is made again.
--------------------------------------------------------------------------------
CREATE TABLE instruments_new (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL
                CHECK (kind IN ('mutual-fund','equity','etf','bond','commodity','other','business-trust')),
  symbol        TEXT,
  isin          TEXT,
  currency      TEXT NOT NULL DEFAULT 'INR',
  provider      TEXT NOT NULL DEFAULT 'manual'
                CHECK (provider IN ('mfapi','alphavantage','manual')),
  manual_only   INTEGER NOT NULL DEFAULT 0,
  refresh       TEXT NOT NULL DEFAULT 'daily'
                CHECK (refresh IN ('daily','weekly','never')),
  created_at    TEXT NOT NULL,
  asset_class   TEXT,
  region        TEXT,
  listed        INTEGER CHECK (listed IS NULL OR listed IN (0, 1)),
  gf_price      INTEGER CHECK (gf_price IS NULL OR gf_price > 0),
  gf_price_date TEXT CHECK (gf_price_date IS NULL OR gf_price_date <= '2018-01-31')
);

INSERT INTO instruments_new
  SELECT id, name, kind, symbol, isin, currency, provider, manual_only, refresh, created_at,
         asset_class, region, listed, gf_price, gf_price_date
    FROM instruments;

DROP TABLE instruments;
ALTER TABLE instruments_new RENAME TO instruments;

CREATE INDEX idx_instruments_isin ON instruments(isin);
`,
  },
  {
    name: "0098-who-holds-a-deposit",
    sql: `
--------------------------------------------------------------------------------
-- DEC-W30-2 · Who a fixed or recurring deposit is with: a bank, co-operative
-- bank or post office ('bank'), or a company such as an NBFC or a housing
-- finance company ('company'). 80TTB (s153 of the 2025 Act) covers interest on
-- deposits with the first three only, and a company deducts tax once the
-- year's interest passes 10,000 rupees, not 50,000 or 1,00,000. Every deposit
-- saved before this is taken to be with a bank, as the estimate took it.
--------------------------------------------------------------------------------
ALTER TABLE deposit_terms ADD COLUMN payer_type TEXT NOT NULL DEFAULT 'bank'
  CHECK (payer_type IN ('bank', 'company'));
`,
  },
];
