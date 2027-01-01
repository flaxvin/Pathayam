# Data model

103 tables. Money columns are integer minor units of their currency (paise for rupees,
cents for dollars, whole yen); dates are `YYYY-MM-DD`; months are
`YYYY-MM`; timestamps are IST strings.

## Household and people

| Table | Key columns | Notes |
|---|---|---|
| `household` | `id`, `name`, `base_currency`, `overspend_model`, `auto_assign_on_rollover`, `first_day_of_week`, `fiscal_year_start_month`, `card_due_warning_days`, `setup_completed_at` | Single row, `id = 1`. |
| `members` | `id`, `email`, `name`, `google_sub`, `theme`, `allowed`, `removed_at`, `role` | `removed_at` marks departure; rows are never deleted. `role` (0086) is `member` or `viewer`: a viewer reads net worth, investments and the family handbook and changes nothing (privacy.md). |
| `budgets` | `id`, `kind`, `member_id`, `name`, `currency` | `kind` is `household` or `personal`. A personal budget names its member. `currency` (0079, default `INR`) is the currency every envelope, assignment and Ready to Assign in the budget is in. |
| `sessions` | `id`, `member_id`, `expires_at`, `revoked_at`, `impersonating_member_id`, `impersonation_writes`, `impersonation_expires_at` | Token stored as a SHA-256 hash in `id`. |
| `api_tokens` | `id`, `member_id`, `name`, `token_hash`, `scope`, `expires_at`, `revoked_at`, `last_used_at` | `scope` is `read` or `read-write`. |
| `password_setup_links` | `token_hash`, `member_id`, `created_by_member_id`, `created_at`, `expires_at`, `used_at` | One-time links that set a member's first password (0067). Only the SHA-256 of the token is kept; `created_by_member_id` is NULL for a link made with `npm run password-link`. Not exported. |
| `auth_attempts` | `source`, `at`, `outcome`, `detail` | Drives sign-in rate limiting. |
| `statement_identity` | `member_id`, `name`, `pan`, `dob`, `mobile`, `customer_ids` | Used only to derive statement passwords. Excluded from every export. `customer_ids` (0060) is JSON: the Axis and HDFC customer IDs, and the HSBC card's last six digits (`{"axis":…,"hdfc":…,"hsbcCardLast6":…}`). |
| `gmail_connections` | `member_id`, `email`, `refresh_token`, `scope`, `last_history_id`, `client_id` | Excluded from every export. `refresh_token` sealed with `SECRETS_KEY` when set; `client_id` is the OAuth client that issued it (null: the deployment's own). |
| `gmail_clients` | `owner` (a member id or `household`), `client_id`, `client_secret` (sealed), `set_by`, `set_at` | A Google OAuth client the household brings. Excluded from every export. |
| `member_passwords` | `member_id`, `hash`, `must_change`, `updated_at`, `failed_count`, `locked_until` | A member's scrypt password hash (0038), and the failed attempts and lockout behind sign-in rate limiting. Never exported. |
| `member_residency`, `member_stays` | `member_id`, `citizen`, `citizen_or_pio`, `employment_abroad`, `left_for_job_fy`, `visiting`, `income_over_15l`, `taxed_elsewhere`, `fema_outside_india`, `before_log`; `id`, `member_id`, `arrived_on`, `left_on` | NRI-2 · A member's answers to the residence tests and their stays in India (0089; `left_for_job_fy`, the only tax year s6(3) lifts the 60-day test, 0094), read by *Days in India* and the tax estimate. The member's own: in their export only, erased with them. |
| `oauth_clients`, `oauth_grants`, `oauth_codes`, `oauth_refresh_tokens` | `client_id`, `client_name`, `redirect_uris`; `id`, `client_id`, `member_id`, `scope`, `resource`, `redact`, `revoked_at`; `code_hash`, `code_challenge`, `expires_at`, `used_at`; `token_hash`, `grant_id`, `expires_at`, `revoked_at` | An AI app's sign-in (0070): the registered app, a member's approval of it (with whether answers are masked), one-use PKCE codes and rotating refresh tokens, each stored as a hash. Not exported. |
| `ai_access_log` | `id`, `token_id`, `token_name`, `member_id`, `tool`, `arguments`, `ok`, `bytes`, `at` | Each MCP call (0071): kept 90 days, at most 2,000 a member; answers are never kept (ai.md). |
| `ai_suggestions` | `id`, `member_id`, `connection_id`, `tool`, `arguments`, `summary`, `why`, `status`, `created_at`, `decided_at`, `decided_by`, `result_event_id` | A change an AI proposed under `AI_WRITE=standard` (0072), waiting in Review until approved or rejected. |
| `privacy_consents` | `id`, `member_id`, `purpose`, `version`, `ref`, `given_at`, `withdrawn_at` | DPDP · The privacy notice accepted and each consent given or withdrawn, on a hosted instance (0085). |
| `erasure_requests` | `id`, `scope`, `member_id`, `requested_by`, `requested_at`, `due_at`, `resolution`, `cancelled_at`, `cancelled_by`, `completed_at`, `held_reason` | DPDP · An erasure of one member or the household (0085), run 48 hours after it is asked for unless cancelled. A view-only member may ask only for their own. |
| `security_log` | `id`, `at`, `kind`, `member_id`, `detail`, `ip_hint` | DPDP · Sign-ins, failed attempts and lockouts, consents, exports and CSV downloads, erasures and AI connections (0085), kept a year. Never what anyone reads, and not exported. |
| `forwarding_addresses` | `member_id` (PK), `token` (unique), `created_at`, `last_received_at` | A member's forwarding address (forwarding.md). Excluded from every export. |
| `forwarded_mail` | `id`, `member_id`, `received_at`, `sender`, `subject`, `signed`, `outcome`, `detail`, `confirmation` | One line per forwarded message, never its body. Purged at 90 days; excluded from every export. |
| `forwarded_statements` | `id`, `member_id`, `received_at`, `sender`, `filename`, `sealed` | A locked statement waiting for a password, sealed with `SECRETS_KEY`. Purged at 90 days; excluded from every export. |

## Accounts and money

| Table | Key columns | Notes |
|---|---|---|
| `accounts` | `id`, `name`, `nickname`, `kind`, `subtype`, `institution`, `last4`, `currency`, `opening_balance`, `opening_date`, `statement_day`, `due_day`, `credit_limit`, `closed_at`, `holder_member_id`, `budget_id`, `visibility`, `opening_balance_native`, `opening_fx_rate` | `kind` ∈ `budget`, `credit`, `tracking`. `visibility` ∈ `shared`, `private`. `opening_balance` is in the budget's currency; when `currency` differs from it, `opening_balance_native` and `opening_fx_rate` (0080) keep the bank's figure and the rate it was converted at. `nominee`, `papers_kept` and `contact` (0086) are free text for the family handbook; `holdings` carries `nominee` and `papers_kept` and `insurance_policies` `papers_kept` and `contact` too. |
| `card_number_digits` | `account_id`, `digits`, `updated_at` | Up to the last eight digits of a card's number (0069), for statements locked with them. Excluded from every export. |
| `card_cycle_changes` | `id`, `account_id`, `effective_from`, `old_day`, `new_day` | A billing cycle the bank moved (0084), applying from its date. |
| `account_residence_tags` | `account_id`, `tag`, `updated_at` | NRI-1 · `nre`, `nro` or `fcnr` on a savings, current or deposit account (0089). |
| `cards` | `id`, `account_id`, `label`, `last4`, `is_primary`, `holder_member_id`, `closed_at` | Physical cards on one credit account, including add-ons. |
| `card_statements` | `id`, `account_id`, `statement_date`, `due_date`, `amount`, `minimum_due` | |
| `transactions` | `id`, `account_id`, `card_id`, `date`, `amount`, `payee_id`, `category_id`, `is_split`, `memo`, `cleared`, `owner_member_id`, `transfer_pair_id`, `reimbursable`, `source`, `import_batch_id`, `source_id`, `raw_*`, `deleted_at`, `native_amount`, `fx_rate`, `fx_rate_source` | Negative is outflow. Deletion is soft. `amount` is in the budget's currency. In an account in another currency (0080), `native_amount` is the bank's figure, `fx_rate` the budget units per account unit fixed on the date, and `fx_rate_source` ∈ `market`, `manual`, `implied`; all three are NULL otherwise. |
| `transaction_splits` | `id`, `transaction_id`, `category_id`, `amount`, `memo`, `sort` | Must sum to the transaction amount. |
| `transaction_tags`, `tags` | `tag_id`, `name`, `budget_amount`, `starts_on`, `ends_on` | Tags may carry their own budget over a period. |
| `payees`, `payee_aliases` | `id`, `name`, `default_account_id`, `merged_into_id`, `hidden_origin`; `payee_id`, `raw` | Merging sets `merged_into_id`. `hidden_origin` (0076) is 1 when the first row a payee landed on was private: such a payee is listed to nobody while nothing names it, and is deleted with its aliases once a rename, purge, erase or undo leaves it unused. |
| `attachments` | `id`, `transaction_id`, `filename`, `mime`, `size`, `sha256`, `bytes` | Blob storage. Images and PDF only, 10 MB cap. |
| `reconciliations` | `id`, `account_id`, `as_of`, `bank_balance`, `app_balance`, `adjustment_transaction_id`, `broken_at`, `broken_reason` | A checkpoint breaks when a transaction before `as_of` changes. |

A unique index on `transactions(account_id, source, source_id)` where
`source_id` is not null makes re-importing a file idempotent per account.

## Budgeting

| Table | Key columns | Notes |
|---|---|---|
| `category_groups` | `id`, `name`, `kind`, `sort`, `hidden_at`, `budget_id` | `kind` distinguishes normal groups from app-managed ones. |
| `categories` | `id`, `group_id`, `name`, `sort`, `hidden_at`, `deleted_at`, `payment_account_id`, `budget_id`, `commits_to_budget_id` | `payment_account_id` marks a credit-card payment envelope. `commits_to_budget_id` marks a commitment envelope. |
| `assignments` | `month`, `category_id`, `amount` | Primary key `(month, category_id)`. Absolute, not deltas. |
| `schedule_splits` | `id`, `schedule_id`, `category_id`, `amount`, `memo`, `sort` | The lines of a schedule that splits (0040); the first takes what the others leave. |
| `targets` | `category_id`, `type`, `amount`, `target_date`, `period`, `schedule_id` | `type` ∈ `monthly`, `refill`, `by-date`, `debt-payoff`, `spending`. |
| `held_for_next_month` | `month`, `amount`, `budget_id` | Money withheld from a month's Ready to Assign. |
| `goals`, `goal_categories` | `id`, `name`, `target_amount`, `target_date`, `completed_at`, `budget_id` | A goal owns one or more envelopes. |
| `month_closes` | `month`, `budget_id`, `closed_at`, `closed_by`, `note`, `income`, `spending`, `assigned`, `commitments` | Per budget, not per household. |
| `even_calls` | `id`, `month`, `envelope_id`, `giving_budget_id`, `giving_category_id`, `amount` | Settling a lopsided month between budgets. |
| `month_rollups`, `month_rollup_state` | `month`, `fact`, `category_id`, `account_id`, `kind`, `amount`; `month`, `built_at` | Aggregate cache, invalidated by trigger. |

## Import

| Table | Key columns | Notes |
|---|---|---|
| `import_batches` | `id`, `source`, `adapter`, `account_id`, `file_name`, `rows_read`, `created_count`, `duplicate_count`, `auto_approved_count`, `error_count`, `errors_json`, `undone_at` | A batch can be undone as a unit. |
| `staged_transactions` | `id`, `batch_id`, `account_id`, `row_number`, `date`, `amount`, `raw_*`, `source_id`, `proposed_payee`, `category_id`, `applied_rules_json`, `duplicate_of_id`, `duplicate_tier`, `duplicate_reason`, `transfer_account_id`, `splits_json`, `status`, `transaction_id` | `status` ∈ `pending`, `approved`, `merged`, `rejected`. `transfer_account_id` and `splits_json` (0062) are what a YNAB or Actual Budget export proposed: the account on the other side of a transfer, and split lines `[{categoryId, amount, memo}]` summing to `amount`. |
| `import_previews` | `id`, `member_id`, `account_id`, `source`, `adapter`, `file_name`, `row_count`, `payload_json`, `created_at` | REVIEW-3 (0092). An uploaded CSV or PDF read and not yet imported: the parsed records, unreadable rows and what to do on confirmation (a column mapping to remember, a note). The uploader's only; deleted on confirm or discard, after 24 hours, with its member, and with an account whose creation is undone. Not exported or counted by backup. |
| `import_profiles` | `id`, `name`, `account_id`, `header_signature`, `mapping_json`, `last_used_at` | Column mapping recognised by header signature. |
| `rules` | `id`, `name`, `stage`, `conditions_json`, `actions_json`, `enabled`, `proposed`, `dismissed_at`, `times_applied`, `because`, `strength` | `proposed = 1` is a suggestion awaiting confirmation. |
| `rule_applications` | `transaction_id`, `rule_id`, `at` | |
| `review_dismissals` | `kind`, `ref`, `at`, `member_id` | Permanent suppression of one suggestion. |

## Loans

| Table | Key columns | Notes |
|---|---|---|
| `loans` | `id`, `account_id`, `lender`, `loan_type`, `sanctioned`, `sanction_date`, `interest_model`, `benchmark`, `tenure_months`, `original_tenure_months`, `first_instalment_date`, `instalment_day`, `repayment_account_id`, `payment_category_id`, `moratorium_months`, `card_id`, `converted_from_transaction_id`, `property_use`, `closed_at` | `property_use` (0064) is `self-occupied`, `let-out` or null: whether the loan's interest goes into its holder's tax estimate under 24(b). |
| `loan_rates` | `id`, `loan_id`, `effective_from`, `annual_rate_pct` | Rate history; the schedule is recomputed from it. |
| `loan_payments` | `id`, `loan_id`, `date`, `amount`, `principal`, `interest`, `estimated`, `kind`, `transaction_id`, `loan_transaction_id` | `kind` distinguishes instalments from prepayments. `transaction_id` is the payment from the paying account; `loan_transaction_id` is the credit it wrote on the loan's own account (the principal only). A zero-amount `charge` with a negative principal raises the outstanding: a re-anchor (no loan-account leg) or a capitalised moratorium's interest added at the first EMI (with one). Indexed on `transaction_id` (0078). |
| `loan_disbursements` | `id`, `loan_id`, `date`, `amount`, `destination`, `destination_account_id`, `transaction_id` | For tranche-drawn loans. `transaction_id` is the money it paid in, which income figures leave out. |
| `loan_statements` | `id`, `loan_id`, `as_of`, `lender_outstanding`, `interest_paid_ytd`, `instalments_remaining`, `app_outstanding`, `resolved` | Records drift between the lender's figure and the app's. |
| `family_loans` | `id`, `account_id`, `counterparty`, `direction`, `agreed_total`, `written_off_at`, `write_off_transaction_id`, `closed_at` | Balance is derived from transactions, not stored. |
| `insurance_policies` | `id`, `insurer`, `kind`, `policy_last4`, `sum_assured`, `premium`, `frequency`, `next_due`, `start_date`, `end_date`, `nominee`, `covered`, `tax_group`, `senior`, `category_id`, `holder_member_id`, `visibility`, `status`, `closed_on`, `deleted_at` | Only the last four characters of a policy number are stored. `holder_member_id`/`visibility` follow the accounts rule. `category_id` is not a foreign key. Deleted rows are kept (`deleted_at`) so a private policy's events stay private. |

## Tax

| Table | Key columns | Notes |
|---|---|---|
| `tax_declarations` | `member_id`, `fy`, `gross`, `s80c`, `s80d`, `s80d_senior`, `s80d_parents`, `s80d_parents_senior`, `s80d_checkup`, `s80d_parents_checkup`, `other`, `hra_*`, `s24b_override`, `tds` | One per member per financial year. `s24b_override` and `tds` were added in 0064. `s24b_override` null uses the interest accrued on the member's self-occupied home loans; `tds` is the year's total from Form 16 or 26AS. `filing_date` (0087) is the day the return was or will be filed, for 234A and 234B. `deposit_interest` (0096, TAX-40) is the member's own figure for FD/RD interest in the year; NULL uses the interest projected from the deposits' terms. |
| `tax_payments` | `id`, `member_id`, `fy`, `kind`, `date`, `amount`, `note` | Advance (`advance`) or self-assessment (`self-assessment`) tax paid, one row a challan (0064). A member's own; no event is written, as for a declaration. |
| `tax_loss_carry_forward` | `member_id`, `fy`, `origin_fy`, `stcl`, `ltcl`, `updated_at` | LOSSES-1 · A capital loss brought into `fy` from `origin_fy`, as the member entered it from their return (0087); it replaces the app's own figure for that year. |
| `foreign_income_choices` | `member_id`, `fy`, `add_perquisite`, `add_dividends` | RSU-1 · Whether the year's perquisite and foreign dividends are added to the estimate (0088). |
| `ais_imports`, `ais_lines` | `member_id`, `fy`, `imported_at`, `pan_checked`, `not_read`; `id`, `member_id`, `fy`, `section`, `category`, `code`, `label`, `source`, `amount`, `tds` | TAX-AIS (0077). A member's own Annual Information Statement for a year, as figures: one import per member and year, replaced whole by a re-import, and its lines (`category` one of salary, interest-savings, interest-deposit, interest-other, dividend, securities-sale, unread). `not_read` holds counts by part, never text. The file, PAN, name and account numbers are not kept. |

## Assets

| Table | Key columns | Notes |
|---|---|---|
| `instruments` | `id`, `name`, `kind`, `symbol`, `isin`, `currency`, `provider`, `manual_only`, `asset_class`, `region`, `listed` | `kind` ∈ `mutual-fund`, `equity`, `etf`, `bond`, `commodity`, `other`, `business-trust` (0097, TAX-65: a REIT or InvIT unit, taxed under 111A/112A; the table was rebuilt to widen the CHECK). `listed` (0065) is a bond's or share's listing on an exchange: 1, 0, or NULL when unknown, which is taxed as unlisted for a bond and as listed for a share. `gf_price` and `gf_price_date` (0095, WEALTH-40) are the highest price quoted on 31-01-2018 (or on the trading day before, when it did not trade that day; a fund unit's NAV that day), in millionths per unit as quoted then, for s112A grandfathering; NULL until entered. |
| `holdings` | `id`, `account_id`, `instrument_id`, `closed_at` | One instrument in one account. |
| `lots` | `id`, `holding_id`, `trade_date`, `units`, `price`, `fees`, `cost`, `fx_rate`, `transaction_id`, `closed_at` | FIFO lots. Indexed on `transaction_id` (0078). |
| `holding_events` | `id`, `holding_id`, `date`, `kind`, `units`, `price`, `amount`, `realised_gain`, `ratio`, `detail_json` | Purchases, sales, dividends, splits, mergers, returns of capital. |
| `prices`, `price_fetches` | `instrument_id`, `as_of`, `price`, `source`; fetch outcomes | |
| `fx_rates` | `base`, `quote`, `as_of`, `rate`, `source` | |
| `asset_valuations` | `id`, `account_id`, `as_of`, `value`, `note`, `proceeds_transaction_id` | Hand-valued accounts. Dated history, not a mutable number. A sale's row names the money it brought in, which income figures leave out. |
| `deposit_terms` | `account_id`, `kind`, `principal`, `instalment`, `rate_bp`, `compounding`, `start_date`, `maturity_date`, `payout`, `basis_date`, `rate_source` | One row per deposit account (0063). `kind` ∈ `fd`, `rd`, `ppf`, `epf`, `other`; `rate_bp` is the annual rate in basis points; `basis_date` is the day the terms were last saved; `rate_source` (0083) is `own` or `government` (a PPF or EPF following `src/deposits/government-rates.ts`, when `rate_bp` is the rate on the day saved). `form121_fy` (0087) is the tax year a Form 121 was given for, which makes that year's projected TDS nil. `payer_type` (0098) is `bank` (a bank, co-operative bank or post office; the default, and what every earlier row became) or `company` (an NBFC or housing finance company): a company's interest takes no 80TTA/80TTB and its TDS line is ₹10,000. The account's value is computed from it, not stored. |
| `equity_grants`, `equity_vests` | `id`, `account_id`, `instrument_id`, `kind`, `employer`, `grant_date`, `units`, `exercise_price`, `vest_start`, `cliff_months`, `every_months`, `total_months`, `cancelled_at`; `id`, `grant_id`, `vest_date`, `units`, `fmv`, `rate`, `rate_source`, `perquisite`, `cover_units`, `cover_price`, `lot_id`, `cover_event_id` | RSU-1 · RSU, ESOP and ESPP grants and their vests (0088). A vest records the perquisite in rupees, the lot it made and the sale of the units sold to cover. |
| `tt_buying_rates` | `currency`, `as_of`, `rate`, `source` | SBI's telegraphic transfer buying rates, entered by hand (0088), kept apart from `fx_rates`. |
| `jewellery`, `gold_rates` | `id`, `account_id`, `holding_id`, `instrument_id`, `name`, `karat`, `gross_mg`, `net_mg`, `kept`, `pledged_loan_id`, `making_charges`, `purchase_transaction_id`, `sold_on`; `as_of`, `rate_24k` | LEDGERS-1 · A piece of gold jewellery on its own instrument and holding, weights in milligrams (0091); and the 24-carat rate a gram as typed. |
| `epf_accounts`, `epf_member_ids` | `account_id`, `register_own_share`, `no_employer_contribution`; `id`, `account_id`, `uan`, `member_id`, `employer`, `joined_on`, `left_on`, `transferred`, `employee_share`, `employer_share`, `pension_share`, `shares_as_of` | EPF-2 · An EPF's tax settings and its member IDs across employers (0089). A record beside the computed value, not part of it. |
| `forecast_scenarios` | `id`, `name`, `member_id`, `visibility`, `changes_json`, `created_at`, `updated_at`, `deleted_at` | A saved what-if for the cash-flow forecast (0090). `changes_json` is the list of changes, read only by `src/domain/forecast.ts`; nothing in it is ever posted. `visibility` is `private` (its maker's) or `household`. Soft-deleted so an undo can restore it. |
| `nps_accounts` | `account_id`, `pran_last4`, `cra`, `sector` | Which retirement account is an NPS account (0082). Only the PRAN's last four digits are kept. `sector` ∈ `non-government`, `government`, which the FIRE exit rules turn on. |
| `nps_scheme_balances` | `id`, `account_id`, `as_of`, `tier`, `scheme`, `pfm`, `scheme_class`, `units`, `nav`, `value` | What each NPS scheme held on a CAS's "as on" date (0082): several schemes, in Tier I and Tier II, under one PRAN. A snapshot, not lots; `units` in ten-thousandths. The account's value is the matching `asset_valuations` row. `scheme_key` (0093) keeps a scheme the same across PFRDA's renaming: its scheme ID when the statement prints one, else its name. |
| `net_worth_snapshots` | `as_of`, `cash`, `investments`, `other_assets`, `credit_cards`, `loans`, `owed_to_family`, `other_liabilities`, `net_worth`, `worst_price_date` | One column per statement group. `owed_to_family` and `other_liabilities` (0066) are NULL on rows written before them; a change starting from such a row shows what they hide as one balancing "Other" line. |

## Ledgers

| Table | Key columns | Notes |
|---|---|---|
| `chits`, `chit_months` | `id`, `name`, `foreman`, `chit_value`, `members_count`, `months`, `instalment`, `start_month`, `commission_bp`, `won_month`, `bid_discount`, `prize_received`, `prize_date`, `holder_member_id`, `visibility`; `chit_id`, `month_no`, `dividend`, `paid`, `paid_on` | LEDGERS-1 · A chit fund and each month's dividend and payment (0091). |
| `helpers`, `helper_entries` | `id`, `name`, `role`, `payee_id`, `pay_day`, `started_on`, `ended_on`, `holder_member_id`, `visibility`; `id`, `helper_id`, `date`, `kind`, `amount`, `transaction_id` | Domestic help and their ledger: `kind` is `rate` (a pay from its date, so a raise is a new row), `paid`, `advance`, `recovery`, `bonus` or `deduction` (0091). |
| `gifts` | `id`, `direction`, `person`, `family`, `occasion`, `date`, `amount`, `item`, `transaction_id`, `holder_member_id`, `visibility` | The gift register (0091). |

## Scheduling and operations

| Table | Key columns | Notes |
|---|---|---|
| `schedules` | `id`, `name`, `account_id`, `payee_id`, `category_id`, `amount`, `amount_is_estimate`, `recurrence`, `next_due`, `short_month_policy`, `recurrence_ordinal`, `recurrence_weekday`, `auto_post`, `is_subscription`, `detected`, `confidence`, `enabled` | Outgoing schedules require a category. `recurrence_ordinal` (1–4, or −1 for last) and `recurrence_weekday` (0 = Sunday) apply to `monthly-nth-weekday` and are null for every other recurrence. |
| `events` | `seq`, `id`, `at`, `actor_member_id`, `real_member_id`, `source`, `entity`, `entity_id`, `action`, `before_json`, `after_json`, `summary`, `idempotency_key`, `undo_of_event_id`, `undone_by_event_id` | Append-only. |
| `idempotency_keys` | `key`, `member_id`, `request_hash`, `status`, `status_code`, `response_json` | |
| `job_runs` | `id`, `job`, `started_at`, `finished_at`, `status`, `detail` | Backup and verification runs. |
| `request_failures` | `id`, `at`, `method`, `path`, `status`, `message`, `stack` | Surfaced on the health page. |
| `digest_mutes` | `member_id`, `kind`, `muted_at` | |
| `settings_kv` | `key`, `value` | Miscellaneous per-deployment state. |
