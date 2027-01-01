/**
 * `04` §2 · The pipeline.
 *
 * Every source terminates here, which is what makes the phasing in `05` safe:
 * adding email or SMS parsing later changes nothing downstream, because they
 * produce the same raw records and land in the same review queue.
 *
 *   normalise → dedupe → rules → auto-approve gate → ledger or review queue
 *
 * I2 is the rule that shapes it: nothing enters the ledger from an automated
 * source without either human confirmation or an explicit auto-approve rule
 * the human created.
 */

import { isUpiLiteNarration, upiLiteWallet } from "./upi-lite.ts";
import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute, type SqlParam } from "../db/db.ts";
import { appendEvent, historyFor, registerUndoHandler, type Actor } from "../core/events.ts";
import { nowIST, addDays, type IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { epfAccountFor, isEpfoCredit } from "./epfo.ts";
import { createTransaction, createTransfer, resolvePayee, livePayeeId, type TransactionSource } from "../domain/transactions.ts";
import { breakCheckpoints, checkpointsAffectedBy } from "../domain/reconciliation.ts";
import { hiddenAccountSql, hiddenCategorySql } from "../domain/member-scope.ts";
import { fileable } from "./learning.ts";
import {
  findDuplicate, isAlertSource, isStatementSource, STRONG_WINDOW_DAYS, type Candidate, type DuplicateMatch,
} from "./dedupe.ts";
import {
  applyRules, extractNarrationFields, mayAutoApprove,
  PatternBudget, type Rule, type RuleSubject,
} from "./rules.ts";
import type { RawRecord, ParseError, ProposedSplit } from "./csv.ts";
import { createHash } from "node:crypto";
import { exponentOf, divideHalfEven, isCurrency } from "../core/currency.ts";
import { Missing, Refusal } from "../core/refusal.ts";

/**
 * The identity of an imported row, for the exact-match tier in `04` §4.
 *
 * Derived from the row's *content*, deliberately: the file name is metadata
 * about where the row came from (IL1 records it on the batch), not part of what
 * the row is. Keying on it meant renaming a download — `statement.csv` to
 * `hdfc-august.csv` — defeated I5 and queued the whole month a second time.
 *
 * `occurrence` is what keeps D2 working. Two genuinely separate identical
 * transactions (two people, same shop, same amount, same day) are two rows in
 * the file, so they take occurrences 0 and 1 and both survive. Re-importing
 * that same file produces the same two occurrences, and both are skipped.
 */
function sourceIdFor(
  adapter: string, record: RawRecord, occurrence: number,
): string {
  const digest = createHash("sha256")
    .update(`${record.date}\0${record.amount}\0${record.narration}\0${record.reference ?? ""}`)
    .update(record.sourceKey === undefined ? "" : `\0${record.sourceKey}`)
    .digest("hex")
    .slice(0, 16);
  return `${adapter}:${digest}:${occurrence}`;
}

export interface ImportBatch {
  id: string;
  source: string;
  adapter: string;
  account_id: string | null;
  file_name: string | null;
  created_at: string;
  rows_read: number;
  created_count: number;
  duplicate_count: number;
  auto_approved_count: number;
  error_count: number;
  undone_at: string | null;
}

export interface StagedRow {
  id: string;
  batch_id: string;
  account_id: string;
  card_id: string | null;
  date: IsoDate;
  amount: Paise;
  raw_narration: string | null;
  raw_payee: string | null;
  raw_amount: string | null;
  raw_date: string | null;
  source_id: string | null;
  proposed_payee: string | null;
  payee_id: string | null;
  category_id: string | null;
  memo: string | null;
  duplicate_of_id: string | null;
  duplicate_tier: string | null;
  duplicate_reason: string | null;
  status: string;
  transaction_id: string | null;
  applied_rules_json: string | null;
  /** IMPORT-1 · The other account, when the source said this was a transfer. */
  transfer_account_id: string | null;
  /** IMPORT-1 · The source's split, as `ProposedSplit[]` JSON. */
  splits_json: string | null;
}

export interface IngestOptions {
  accountId: string;
  source: "csv" | "pdf" | "email" | "sms" | "api";
  adapter: string;
  fileName?: string | null;
  records: RawRecord[];
  errors?: ParseError[];
  rowsRead?: number;
  /**
   * IMPORT-2 · The most rows this import may stage: `importRowLimit(config)`.
   * Left out, the self-hosted limit still applies, so no importer is unlimited.
   */
  maxRows?: number;
  /**
   * Decision 12 · A pattern budget shared with other ingests of the same run
   * (every account of one mail fetch). A fresh one per call when absent.
   */
  patternBudget?: PatternBudget;
  /**
   * td 03-12 · The minor-unit exponent the records' amounts are in (the
   * reader's `ParseResult.decimals`). 2, hundredths, when absent: every
   * alert and rupee statement. A reader told the account's currency gives
   * its units, so "12.345" from a KWD statement arrives as 12345 fils.
   */
  decimals?: number;
}

/**
 * IMPORT-2 · The most rows one import may bring in.
 *
 * Nothing limited a file but the 12 MB body cap. A 98,120-row CSV held the
 * request thread for about 9 s while it was staged, and Review then rendered
 * all of it: a 257 MB page, for every member, and on the demo for every
 * visitor. 20,000 is years of a busy account's statements; the demo, shared by
 * everybody who visits, gets a tenth of that.
 */
export const IMPORT_ROW_LIMIT = 20_000;
export const DEMO_IMPORT_ROW_LIMIT = 2_000;

export function importRowLimit(config: { demoMode: boolean }): number {
  return config.demoMode ? DEMO_IMPORT_ROW_LIMIT : IMPORT_ROW_LIMIT;
}

/** IMPORT-2 · A file with more rows than one import may take. Nothing was written. */
export class ImportTooLarge extends Refusal {}

/**
 * IMPORT-2 · Refuse a file over the limit, before anything is staged. Rows that
 * could not be read count too: they are kept with the batch and listed.
 */
export function checkImportSize(rows: number, limit: number = IMPORT_ROW_LIMIT): void {
  if (rows <= limit) return;
  const n = (v: number) => v.toLocaleString("en-IN");
  throw new ImportTooLarge(
    `That file has ${n(rows)} rows, and one import takes at most ${n(limit)} rows. ` +
    `Nothing was imported. Split the file by date range (for example, a few months ` +
    `at a time) and import each part.`,
  );
}

export interface IngestResult {
  batch: ImportBatch;
  staged: number;
  autoApproved: number;
  duplicates: number;
  skipped: number;
  errors: number;
  /**
   * Decision 12 · Rows on which a slow "matches a pattern" rule was left out
   * to keep the import moving (rules.ts PatternBudget). They are staged as
   * if that rule were not there.
   */
  rulesCutShort: number;
  /**
   * REVIEW-3 · What became of each record, in the order given: what the
   * import preview counts and lists before anything is written.
   */
  outcomes: RowOutcome[];
}

/**
 * REVIEW-3 · One record's fate in an import.
 *
 * - `already`: this exact row was imported before (I5), or dismissed.
 * - `ignored`: a rule says to ignore rows like it.
 * - `matched`: the bank's reference ties it to a transaction already in the
 *   ledger, which it marks cleared (D4's upgrade).
 * - `merge`: waits in Review, offered as the same money as a ledger row.
 * - `duplicate`: waits in Review beside a possible twin.
 * - `auto`: filed by an auto-approve rule straight into the ledger.
 * - `new`: waits in Review for a decision.
 */
export type RowOutcome = "already" | "ignored" | "matched" | "merge" | "duplicate" | "auto" | "new";

/**
 * FX-8 · Most readers give hundredths, as every rupee statement is written.
 * An account in a currency with other minor units (yen has none, the Kuwaiti
 * dinar three) takes its rows in its own: rounded half to even once, here, so
 * the review queue, the dedupe and the ledger all see the same figure.
 *
 * td 03-12 · A reader that was told the account's currency (CSV, PDF, a
 * budgeting app's export) already gives its units, and says so in `from`:
 * a KWD statement's "-12.345" used to be refused as three decimals.
 */
function inAccountMinorUnits(db: DB, accountId: string, records: RawRecord[], from = 2): RawRecord[] {
  const account = queryOne<{ currency: string }>(db, `SELECT currency FROM accounts WHERE id = ?`, accountId);
  const exponent = account && isCurrency(account.currency) ? exponentOf(account.currency) : 2;
  if (exponent === from) return records;
  const scale = (amount: number) => exponent > from
    ? amount * 10 ** (exponent - from)
    : Number(divideHalfEven(BigInt(amount), 10n ** BigInt(from - exponent)));
  return records.map((record) => ({
    ...record,
    amount: scale(record.amount),
    proposed: record.proposed && {
      ...record.proposed,
      splits: record.proposed.splits?.map((line) => ({ ...line, amount: scale(line.amount) })) ?? null,
    },
  }));
}

/**
 * Run raw records through the pipeline into a batch.
 *
 * Re-running the same file is idempotent (I5): each row carries a stable
 * source id, and an exact match is skipped rather than staged again.
 */
export function ingest(db: DB, actor: Actor, opts: IngestOptions): IngestResult {
  checkImportSize(opts.records.length + (opts.errors?.length ?? 0), opts.maxRows);
  return transact(db, () => {
    const batchId = newId();
    const rows = inAccountMinorUnits(db, opts.accountId, opts.records, opts.decimals ?? 2);

    execute(
      db,
      `INSERT INTO import_batches
         (id,source,adapter,account_id,file_name,member_id,created_at,rows_read,error_count,errors_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      batchId, opts.source, opts.adapter, opts.accountId, opts.fileName ?? null,
      actor.memberId, nowIST(), opts.rowsRead ?? rows.length,
      opts.errors?.length ?? 0,
      opts.errors?.length ? JSON.stringify(opts.errors) : null,
    );

    const rules = loadRules(db);

    // How many times each identical row has been seen in this file, so the
    // second one gets its own identity rather than colliding with the first.
    const occurrences = new Map<string, number>();
    const sourceIds = rows.map((record) => {
      const base = sourceIdFor(opts.adapter, record, 0);
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      return sourceIdFor(opts.adapter, record, occurrence);
    });

    const existing = loadCandidates(db, opts.accountId, rows, sourceIds);
    const pending = loadPendingCandidates(db, opts.accountId);

    // I5 requires zero new transactions *and* zero new review items. A row
    // still waiting in the queue is not in the ledger, so the exact-match tier
    // cannot see it — without this, re-importing a file whose rows have not
    // been approved yet queues every one of them a second time.
    //
    // A dismissed row is a decision too. Only pending rows used to count, so a
    // row dismissed from Review came back on the next import of the same file,
    // and a dismissed alert on every Gmail fetch in its 14-day window, "Won't
    // import" meaning nothing. A batch that was undone gives its rows back:
    // importing that file again is how the undo is meant to be followed up.
    const stagedSourceIds = new Set(
      queryAll<{ source_id: string }>(
        db,
        `SELECT s.source_id FROM staged_transactions s
           LEFT JOIN import_batches b ON b.id = s.batch_id
          WHERE s.account_id = ? AND s.source_id IS NOT NULL
            AND (s.status = 'pending' OR (s.status IN ('rejected', 'merged') AND b.undone_at IS NULL))`,
        opts.accountId,
      ).map((r) => r.source_id),
    );

    /** Weekly 09-12 · Envelopes a rule may file this import's rows to, as they are asked about. */
    const accountBudget = queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM accounts WHERE id = ?`, opts.accountId,
    )?.budget_id ?? null;
    const hiddenEnvelope = hiddenCategorySql("c.id", actor.memberId ?? null);
    const fileableTo = new Map<string, boolean>();
    const mayFileTo = (categoryId: string): boolean => {
      let ok = fileableTo.get(categoryId);
      if (ok === undefined) {
        ok = !queryOne(db, `SELECT 1 AS x FROM categories c WHERE c.id = ? AND ${hiddenEnvelope.sql}`,
          categoryId, ...hiddenEnvelope.params)
          && fileable(db, { accountId: opts.accountId, budgetId: accountBudget }, categoryId);
        fileableTo.set(categoryId, ok);
      }
      return ok;
    };

    /** RATES-4 · Looked up once, the first time a row is from EPFO. */
    let epfAccount: { id: string | null } | undefined;

    // Decision 12 · One time budget for every pattern in this file.
    const patternBudget = opts.patternBudget ?? new PatternBudget();
    const cutBefore = patternBudget.cutShort;
    let staged = 0;
    let autoApproved = 0;
    let duplicates = 0;
    let skipped = 0;
    const outcomes: RowOutcome[] = [];
    /** td 06-12 · Ledger and queued rows an earlier line of this file was matched to. */
    const claimed = new Set<string>();

    for (const [i, record] of rows.entries()) {
      const sourceId = sourceIds[i]!;

      if (stagedSourceIds.has(sourceId)) {
        skipped++;
        outcomes.push("already");
        continue;
      }

      const extracted = extractNarrationFields(record.narration);
      const cardId = record.cardId ?? resolveCard(db, opts.accountId, record.narration);
      // IMPORT-1 · A budgeting app names its payee outright; a bank narration
      // has to have one dug out of it.
      const proposed = record.proposed;
      const importedPayee = proposed ? proposed.payee : extracted.merchant;

      const subject: RuleSubject = {
        narration: record.narration,
        importedPayee,
        payee: importedPayee,
        accountId: opts.accountId,
        amount: record.amount,
        date: record.date,
        memo: proposed?.memo ?? null,
        tags: [],
        categoryId: proposed?.categoryId ?? null,
        cleared: opts.source === "csv" || opts.source === "pdf", // D5
        source: opts.source,
        // The card is known by now (an alert names it, a narration's XX4321
        // was just resolved); a rule on "the card's last four digits" reads
        // it here. It was always null, so such a rule never fired.
        cardLast4: cardId ? cardLast4Of(db, cardId) : null,
        ...extracted,
        merchant: proposed ? importedPayee : extracted.merchant,
      };

      const outcome = applyRules(subject, rules, patternBudget);
      /*
       * Weekly 09-12 · Rules are the household's, and one names an envelope
       * of whoever wrote it. Applied to another member's import it filed (or,
       * auto-approved, posted) their spending into an envelope of a personal
       * budget they cannot see, with nothing linking the two budgets: Ravi's
       * Swiggy in Priya's "Surprise gift". As "Apply to existing" already
       * does (MONEY-CORE-10 / 27), such an envelope is not used, and the row
       * waits in Review for an envelope of the importer's own choosing.
       */
      const ruleCategory = outcome.subject.categoryId;
      if (ruleCategory && ruleCategory !== (proposed?.categoryId ?? null)
        && !mayFileTo(ruleCategory)) {
        outcome.subject.categoryId = null;
      }
      if (outcome.ignored) {
        skipped++;
        outcomes.push("ignored");
        continue;
      }

      const incoming = {
        accountId: opts.accountId,
        date: record.date,
        amount: record.amount,
        payee: outcome.subject.payee,
        reference: record.reference ?? extracted.reference,
        source: opts.source,
        sourceId,
        narration: record.narration,
      };
      // Ledger rows first, so a transaction wins a tie with a queued row.
      let duplicate = findDuplicate(incoming, [...existing, ...pending]);
      /*
       * td 06-12 · An alert or entry an earlier line of this file was already
       * matched to is not offered again. Two ₹450 Swiggy lines both pointed at
       * the first alert (the fuzzy tiers take the first that fits), so the
       * second alert was never offered and one line could only be refused
       * (IMPORT-2's guard in mergeStaged). The line is matched among what is
       * left: the second alert, or nothing, and then it stands as new. The
       * exact tier is the same row imported before and is left alone.
       */
      if (duplicate && duplicate.tier !== "exact" && claimed.has(duplicate.existing.id)) {
        duplicate = findDuplicate(incoming, [...existing, ...pending].filter((c) => !claimed.has(c.id)));
      }
      if (duplicate && duplicate.tier !== "exact" && !duplicate.existing.thisFile) {
        claimed.add(duplicate.existing.id);
      }

      // IMP-5 · A row of this same file, auto-approved a moment ago, is D2's
      // other real transaction, never the same event arriving twice: it is
      // offered as a possible twin, not folded into it. A shared biller or
      // mandate number made the strong tier "upgrade" it, and the second
      // premium of the day was gone without a row in Review.
      if (duplicate && duplicate.action !== "ask" && duplicate.existing.thisFile) {
        duplicate = {
          ...duplicate, action: "ask", suggested: "keep-both",
          reason: `${duplicate.reason} Both rows are in this file.`,
        };
      }

      if (duplicate?.action === "skip") {
        skipped++;
        outcomes.push("already");
        continue;
      }

      if (duplicate?.action === "upgrade") {
        // A strong match on a row still in the queue is the same event too —
        // the alert waiting for approval when its statement line arrives. The
        // queued row stands for both; there is no transaction to upgrade yet,
        // and approving it marks it cleared like any import.
        if (!duplicate.existing.staged) {
          upgradeExisting(db, actor, batchId, duplicate, record, extracted.reference);
          duplicate.existing.met?.push({ source: opts.source, date: record.date });
        }
        duplicates++;
        outcomes.push(duplicate.existing.staged ? "duplicate" : "matched");
        continue;
      }

      if (duplicate) duplicates++;

      // A payee is resolved only when a rule named one; a first-time merchant
      // string is a *proposal*, never an auto-created payee (`04` §3.6).
      const namedByRule = outcome.appliedRuleIds.length > 0 && outcome.subject.payee !== importedPayee;
      const payeeId = namedByRule && outcome.subject.payee
        // Decision 6 · For this row: where it began is settled when it posts.
        ? resolvePayee(db, actor, outcome.subject.payee, record.narration, { forRow: true }).id
        : findExistingPayee(db, outcome.subject.payee);

      /*
       * IMPORT-1 · A transfer or a split the source proposed is never filed on
       * its own: an auto-approve rule names one envelope, and approving such a
       * row would post the transfer as spending, or the split as one line.
       */
      // RATES-4 · Money from EPFO is a transfer out of the household's EPF,
      // proposed for Review (never auto-approved), when there is exactly one.
      // CARDS-REG-3 · A UPI Lite top-up is a move to the Lite wallet, not spending.
      const transferAccountId = proposed?.transferAccountId
        ?? (isEpfoCredit(record.narration, record.amount)
          ? (epfAccount ??= { id: epfAccountFor(db, actor.memberId ?? null, opts.accountId) }).id
          : null)
        ?? (isUpiLiteNarration(record.narration) ? upiLiteWallet(db, opts.accountId, actor.memberId) : null);
      const splits = proposed?.splits?.length ? proposed.splits : null;
      const canAutoApprove = transferAccountId === null && splits === null && mayAutoApprove(outcome, {
        payeeExists: payeeId !== null,
        duplicateSuspected: duplicate !== null,
      });

      const stagedId = newId();
      execute(
        db,
        `INSERT INTO staged_transactions
           (id,batch_id,account_id,card_id,row_number,date,amount,raw_narration,raw_payee,raw_amount,
            raw_date,source_id,reference,payee_id,proposed_payee,category_id,memo,tags_json,
            applied_rules_json,duplicate_of_id,duplicate_tier,duplicate_reason,
            transfer_account_id,splits_json,status,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`,
        stagedId, batchId, opts.accountId, cardId, record.rowNumber, record.date, record.amount,
        // An adapter with no source text for a field (an alert dated from the
        // message's own received date) leaves it empty; stored, that is NULL,
        // not an empty string posing as what the bank wrote.
        record.raw.narration, importedPayee, record.raw.amount || null, record.raw.date || null,
        sourceId, record.reference ?? extracted.reference,
        payeeId, outcome.subject.payee, outcome.subject.categoryId, outcome.subject.memo,
        outcome.subject.tags.length ? JSON.stringify(outcome.subject.tags) : null,
        outcome.appliedRuleIds.length ? JSON.stringify(outcome.appliedRuleIds) : null,
        // A pair with a queued row has no transaction to merge into: the tier
        // and reason are kept so Review says why, and approving or dismissing
        // the row is the choice.
        duplicate && !duplicate.existing.staged ? duplicate.existing.id : null,
        duplicate?.tier ?? null,
        duplicate
          ? duplicate.existing.staged
            ? `${duplicate.reason} The other one is still waiting in this queue.`
            : duplicate.reason
          : null,
        transferAccountId,
        splits ? JSON.stringify(splits) : null,
        nowIST(),
      );
      staged++;
      stagedSourceIds.add(sourceId);

      outcomes.push(
        canAutoApprove ? "auto"
          : duplicate && !duplicate.existing.staged && duplicate.suggested === "merge" ? "merge"
          : duplicate ? "duplicate"
          : "new",
      );
      if (canAutoApprove) {
        const transactionId = approveStaged(db, actor, stagedId, { autoApproved: true });
        autoApproved++;
        // Keep the in-memory candidate list current so two identical rows in
        // one file still see each other. As the transaction, not the review
        // item: a later row matched to the staged id was staged with it as
        // `duplicate_of_id` — a foreign key into transactions, so the whole
        // import failed — or "upgraded" a row that is not in the ledger and
        // dropped without a trace.
        existing.push({
          id: transactionId, accountId: opts.accountId, date: record.date, amount: record.amount,
          payee: outcome.subject.payee, reference: record.reference ?? extracted.reference,
          source: opts.source, sourceId, thisFile: true,
        });
      }
    }

    execute(
      db,
      `UPDATE import_batches SET created_count = ?, duplicate_count = ?, auto_approved_count = ? WHERE id = ?`,
      staged, duplicates, autoApproved, batchId,
    );

    const batch = queryOne<ImportBatch>(db, `SELECT * FROM import_batches WHERE id = ?`, batchId)!;
    const rulesCutShort = patternBudget.cutShort - cutBefore;

    appendEvent(db, actor, {
      entity: "import-batch",
      entityId: batchId,
      action: "create",
      after: { staged, autoApproved, duplicates, skipped, ...(rulesCutShort ? { rulesCutShort } : {}) },
      summary:
        `Imported ${opts.fileName ?? "a file"}: ${staged} rows to review` +
        (duplicates ? `, ${duplicates} possible duplicates` : "") +
        (skipped ? `, ${skipped} already present` : "") +
        (rulesCutShort ? `, a slow rule pattern left out on ${rulesCutShort} rows` : ""),
    });

    return {
      batch, staged, autoApproved, duplicates, skipped, errors: opts.errors?.length ?? 0, rulesCutShort, outcomes,
    };
  });
}

/** R6.e: an alert naming an add-on's last four resolves to that card. */
function resolveCard(db: DB, accountId: string, narration: string): string | null {
  const match = /\b(?:xx|XX|\*+|ending\s+)(\d{4})\b/.exec(narration) ?? /\b(\d{4})\b/.exec(narration);
  if (!match) return null;
  // Weekly 09-12 · Among this account's cards. The household's first card
  // with these digits was looked up and then compared with the account, so
  // a card on another account sharing them left the row on no card at all,
  // and an add-on's spending posted as the primary holder's.
  return queryOne<{ id: string }>(
    db,
    `SELECT id FROM cards WHERE account_id = ? AND last4 = ? AND closed_at IS NULL ORDER BY created_at LIMIT 1`,
    accountId, match[1]!,
  )?.id ?? null;
}

function cardLast4Of(db: DB, cardId: string): string | null {
  return queryOne<{ last4: string | null }>(db, `SELECT last4 FROM cards WHERE id = ?`, cardId)?.last4 ?? null;
}

function findExistingPayee(db: DB, name: string | null): string | null {
  if (!name) return null;
  const id = queryOne<{ id: string }>(db, `SELECT id FROM payees WHERE name = ? COLLATE NOCASE`, name)?.id;
  // A merged-away payee keeps its row (and its name) so undo can bring it
  // back; an import finding it by name files to the payee it became.
  return id ? livePayeeId(db, id) : null;
}

/**
 * D4 · A statement arriving after an alert **upgrades** the existing record
 * with richer fields rather than duplicating it. Logged, not queued.
 */
function upgradeExisting(
  db: DB, actor: Actor, batchId: string, duplicate: DuplicateMatch, record: RawRecord,
  reference: string | null,
): void {
  const before = queryOne<Record<string, unknown>>(
    db, `SELECT * FROM transactions WHERE id = ?`, duplicate.existing.id,
  );
  // D5: marking cleared via statement import is how `cleared` gets set at scale.
  execute(
    db,
    `UPDATE transactions
        SET cleared = 1,
            raw_narration = COALESCE(raw_narration, ?),
            raw_amount = COALESCE(raw_amount, ?),
            raw_date = COALESCE(raw_date, ?),
            memo = COALESCE(memo, ?)
      WHERE id = ?`,
    record.raw.narration, record.raw.amount || null, record.raw.date || null,
    reference ? `Ref ${reference}` : null, duplicate.existing.id,
  );
  appendEvent(db, actor, {
    entity: "transaction", entityId: duplicate.existing.id, action: "upgrade",
    before,
    // D9b · The batch is named so undoing it can find, and reverse, this upgrade.
    // It is not a column of the row (the row keeps its own import_batch_id).
    after: {
      ...queryOne<Record<string, unknown>>(db, `SELECT * FROM transactions WHERE id = ?`, duplicate.existing.id),
      upgraded_by_batch_id: batchId,
      // 01-01-2027 · The day the joined row was dated, so a later row of the
      // same kind dated another day is asked about (see `metRows`).
      upgraded_by_date: record.date,
    },
    summary: `Matched to a statement row and marked cleared — ${duplicate.reason}`,
  });
}

/**
 * The ledger rows an import can match: those dated near its own rows, and any
 * carrying one of its source ids.
 *
 * IMPORTS-SCHEDULES-7 · This was the account's 2,000 most recent transactions.
 * Once a busy account passed that, re-importing an older statement found none
 * of its rows — the exact tier (I5) staged every one of them again, and the
 * fuzzy tiers were as blind. No tier looks further than STRONG_WINDOW_DAYS
 * (the manual tier's 5 days is the same), so the file's own date range, that
 * much wider, is everything any tier can use; the source ids are looked up on
 * their own because an approved row's date may since have been edited.
 */
function loadCandidates(
  db: DB, accountId: string, rows: RawRecord[], sourceIds: string[],
): Candidate[] {
  if (rows.length === 0) return [];
  const dates = rows.map((r) => r.date).sort();
  const from = addDays(dates[0]!, -STRONG_WINDOW_DAYS);
  const to = addDays(dates[dates.length - 1]!, STRONG_WINDOW_DAYS);
  // UI-8 · The account on a transfer leg's other side, named only when the
  // whole household can see it.
  const peer = `
    LEFT JOIN transactions pt ON t.transfer_pair_id IS NOT NULL
      AND pt.transfer_pair_id = t.transfer_pair_id AND pt.id <> t.id
    LEFT JOIN accounts pa ON pa.id = pt.account_id`;
  const peerColumns = `pa.id AS peer_id,
            CASE WHEN pa.visibility = 'private' THEN NULL ELSE COALESCE(pa.nickname, pa.name) END AS peer_name,
            pa.subtype AS peer_subtype`;
  const met = metRows(db, accountId, addDays(from, -STRONG_WINDOW_DAYS), addDays(to, STRONG_WINDOW_DAYS));
  return queryAll<{
    id: string; date: string; amount: number; payee: string | null;
    memo: string | null; source: string; source_id: string | null; raw_narration: string | null;
    peer_id: string | null; peer_name: string | null; peer_subtype: string | null;
  }>(
    db,
    // FX · A statement line is in the account's own currency, so it is
    // matched against each row's bank figure (native_amount, NULL unless the
    // account is in another currency than its budget's).
    `SELECT t.id, t.date, COALESCE(t.native_amount, t.amount) AS amount, p.name AS payee, t.memo, t.source, t.source_id, t.raw_narration,
            ${peerColumns}
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id ${peer}
      WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.date BETWEEN ? AND ?
     UNION
     SELECT t.id, t.date, COALESCE(t.native_amount, t.amount) AS amount, p.name AS payee, t.memo, t.source, t.source_id, t.raw_narration,
            ${peerColumns}
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id ${peer}
      WHERE t.account_id = ? AND t.deleted_at IS NULL
        AND t.source_id IN (SELECT value FROM json_each(?))
      ORDER BY 2 DESC`,
    accountId, from, to, accountId, JSON.stringify(sourceIds),
  ).map((r) => ({
    transferPeer: r.peer_id ? { name: r.peer_name, cash: r.peer_subtype === "cash" } : null,
    id: r.id,
    accountId,
    date: r.date,
    amount: r.amount,
    payee: r.payee ?? r.raw_narration,
    reference: extractReference(r.memo, r.raw_narration),
    source: r.source,
    sourceId: r.source_id,
    met: [{ source: r.source, date: r.date }, ...(met.get(r.id) ?? [])],
  }));
}

/**
 * 01-01-2027 · The imported rows each ledger row of an account already stands
 * for, beyond itself: the staged rows approved as it or merged into it in
 * Review, and the rows that upgraded it in place (D4), from imports still
 * standing. The strong dedupe tier joins a row to a ledger row unasked only
 * while no row of its kind, dated another day, is among them.
 *
 * An upgrade recorded before this kept no date for the row that made it; it
 * is listed with none, which reads as "another day".
 */
function metRows(
  db: DB, accountId: string, from: IsoDate, to: IsoDate,
): Map<string, { source: string; date: IsoDate | null }[]> {
  const out = new Map<string, { source: string; date: IsoDate | null }[]>();
  const add = (id: string, source: string, date: IsoDate | null) =>
    out.set(id, [...(out.get(id) ?? []), { source, date }]);
  for (const r of queryAll<{ id: string; source: string; date: string }>(
    db,
    `SELECT s.transaction_id AS id, b.source, s.date
       FROM staged_transactions s JOIN import_batches b ON b.id = s.batch_id
      WHERE s.account_id = ? AND s.status IN ('approved', 'merged') AND s.transaction_id IS NOT NULL
        AND s.date BETWEEN ? AND ? AND b.undone_at IS NULL`,
    accountId, from, to,
  )) add(r.id, r.source, r.date);
  for (const r of queryAll<{ id: string; source: string; date: string | null }>(
    db,
    // From the account's rows in the window, so the events index is used.
    `SELECT t.id, b.source, json_extract(e.after_json, '$.upgraded_by_date') AS date
       FROM transactions t
       JOIN events e ON e.entity = 'transaction' AND e.entity_id = t.id
       JOIN import_batches b ON b.id = json_extract(e.after_json, '$.upgraded_by_batch_id')
      WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.date BETWEEN ? AND ?
        AND e.action = 'upgrade' AND e.undone_by_event_id IS NULL AND b.undone_at IS NULL`,
    accountId, from, to,
  )) add(r.id, r.source, r.date);
  return out;
}

/**
 * `04` §4 · Rows already pending in the account, from earlier imports.
 *
 * Only the exact tier used to look at the queue. An alert still awaiting
 * approval when the month's statement arrived was invisible to every other
 * tier, so the statement's line for the same ₹450 staged beside it unflagged
 * and approving the queue put the order in the ledger twice. The current
 * batch's own rows are not here — two identical lines in one file are D2's
 * two real transactions, not a duplicate.
 */
function loadPendingCandidates(db: DB, accountId: string): Candidate[] {
  return queryAll<{
    id: string; date: string; amount: number; proposed_payee: string | null;
    raw_narration: string | null; reference: string | null; source: string; source_id: string | null;
  }>(
    db,
    `SELECT s.id, s.date, s.amount, s.proposed_payee, s.raw_narration, s.reference,
            b.source, s.source_id
       FROM staged_transactions s JOIN import_batches b ON b.id = s.batch_id
      WHERE s.account_id = ? AND s.status = 'pending'`,
    accountId,
  ).map((r) => ({
    id: r.id,
    accountId,
    date: r.date,
    amount: r.amount,
    payee: r.proposed_payee ?? r.raw_narration,
    reference: r.reference ?? (r.raw_narration ? extractNarrationFields(r.raw_narration).reference : null),
    source: r.source,
    sourceId: r.source_id,
    staged: true,
  }));
}

function extractReference(memo: string | null, narration: string | null): string | null {
  const fromMemo = memo ? /Ref (\d{6,})/.exec(memo) : null;
  if (fromMemo) return fromMemo[1]!;
  return narration ? extractNarrationFields(narration).reference : null;
}

export function loadRules(db: DB): Rule[] {
  return queryAll<{
    id: string; name: string; stage: string; conditions_json: string;
    actions_json: string; enabled: number;
  }>(db, `SELECT * FROM rules WHERE enabled = 1 AND proposed = 0`).map((r) => {
    const conditions = JSON.parse(r.conditions_json) as { match?: "all" | "any"; conditions?: unknown[] } | unknown[];
    const isWrapped = !Array.isArray(conditions);
    return {
      id: r.id,
      name: r.name,
      stage: r.stage as Rule["stage"],
      match: isWrapped ? (conditions.match ?? "all") : "all",
      conditions: (isWrapped ? conditions.conditions ?? [] : conditions) as Rule["conditions"],
      actions: JSON.parse(r.actions_json) as Rule["actions"],
      enabled: r.enabled === 1,
    };
  });
}

// ---------------------------------------------------------------------------
// The review queue (S4)
// ---------------------------------------------------------------------------

/** IMPORT-3 · How many imported rows Review shows at a time. */
export const REVIEW_PAGE_SIZE = 200;

/**
 * REVIEW-1 · The review queue's batch filters. Each is optional; the amounts
 * are compared without their sign (₹500 to ₹2,000 finds both directions,
 * which `direction` narrows).
 */
export interface StagedFilter {
  accountId?: string | null;
  source?: "csv" | "pdf" | "email" | "sms" | "api" | null;
  /** Matched anywhere in the proposed payee or the bank's words, ignoring case. */
  payee?: string | null;
  minAmount?: Paise | null;
  maxAmount?: Paise | null;
  direction?: "out" | "in" | null;
  from?: IsoDate | null;
  to?: IsoDate | null;
}

function filterSql(f: StagedFilter | undefined): { sql: string; params: SqlParam[] } {
  if (!f) return { sql: "", params: [] };
  const parts: string[] = [];
  const params: SqlParam[] = [];
  if (f.accountId) { parts.push("s.account_id = ?"); params.push(f.accountId); }
  if (f.source) {
    parts.push("s.batch_id IN (SELECT id FROM import_batches WHERE source = ?)");
    params.push(f.source);
  }
  if (f.payee && f.payee.trim() !== "") {
    const like = `%${f.payee.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push(`(lower(COALESCE(s.proposed_payee, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(s.raw_narration, '')) LIKE ? ESCAPE '\\')`);
    params.push(like, like);
  }
  if (f.minAmount != null) { parts.push("abs(s.amount) >= ?"); params.push(f.minAmount); }
  if (f.maxAmount != null) { parts.push("abs(s.amount) <= ?"); params.push(f.maxAmount); }
  if (f.direction === "out") parts.push("s.amount < 0");
  if (f.direction === "in") parts.push("s.amount >= 0");
  if (f.from) { parts.push("s.date >= ?"); params.push(f.from); }
  if (f.to) { parts.push("s.date <= ?"); params.push(f.to); }
  return { sql: parts.map((p) => `AND ${p}`).join(" "), params };
}

/** 15 · The pending rows this viewer may see, as SQL. */
function stagedScope(
  opts: { batchId?: string; viewerMemberId?: string | null; filter?: StagedFilter },
): { sql: string; params: SqlParam[] } {
  /*
   * 15 · A statement line is as private as the account it came from. The queue
   * listed every member's pending rows to everybody — raw narration, amount and
   * all — before any of them reached the ledger the other guards protect.
   * Undefined is the whole household, for the simulation and nothing else.
   */
  const hidden = opts.viewerMemberId === undefined
    ? null : hiddenAccountSql("a", opts.viewerMemberId);
  const filter = filterSql(opts.filter);
  return {
    sql: `FROM staged_transactions s JOIN accounts a ON a.id = s.account_id
      WHERE s.status = 'pending' ${opts.batchId ? "AND s.batch_id = ?" : ""}
        ${hidden ? `AND NOT ${hidden.sql}` : ""} ${filter.sql}`,
    params: [...(opts.batchId ? [opts.batchId] : []), ...(hidden?.params ?? []), ...filter.params],
  };
}

export function listStaged(
  db: DB,
  opts: {
    batchId?: string; viewerMemberId?: string | null;
    /** IMPORT-3 · One page of the queue; left out, all of it. */
    limit?: number; offset?: number;
    /** REVIEW-1 · The review queue's batch filters. */
    filter?: StagedFilter;
  } = {},
): StagedRow[] {
  const scope = stagedScope(opts);
  const page = opts.limit !== undefined;
  // The id breaks ties, so a page boundary between rows of one date is stable.
  return queryAll<StagedRow>(
    db,
    `SELECT s.* ${scope.sql}
      ORDER BY s.duplicate_tier IS NULL, s.date DESC, s.id
      ${page ? "LIMIT ? OFFSET ?" : ""}`,
    ...scope.params,
    ...(page ? [opts.limit!, opts.offset ?? 0] : []),
  );
}

/** IMPORT-3 · How many rows are waiting, without loading them. */
export function countStaged(
  db: DB, opts: { batchId?: string; viewerMemberId?: string | null; filter?: StagedFilter } = {},
): { total: number; duplicates: number } {
  const scope = stagedScope(opts);
  const row = queryOne<{ total: number; duplicates: number | null }>(
    db,
    `SELECT COUNT(*) AS total, SUM(s.duplicate_of_id IS NOT NULL) AS duplicates ${scope.sql}`,
    ...scope.params,
  );
  return { total: row?.total ?? 0, duplicates: row?.duplicates ?? 0 };
}

/** B99 · Thrown when an expense would enter the ledger with no envelope. */
export class StagedNeedsCategory extends Refusal {}

export function approveStaged(
  db: DB, actor: Actor, stagedId: string,
  patch: {
    categoryId?: string | null; payeeName?: string | null; memo?: string | null; autoApproved?: boolean;
    /**
     * IMPORT-1 · Whether the person approving may file into this envelope. A
     * split's lines were matched against the envelopes of whoever imported
     * it; one this person cannot see is treated as a line with none.
     */
    mayUseCategory?: (categoryId: string) => boolean;
  } = {},
): string {
  return transact(db, () => {
    const row = queryOne<StagedRow>(db, `SELECT * FROM staged_transactions WHERE id = ?`, stagedId);
    if (!row) throw new Missing("That review item no longer exists.");
    if (row.status !== "pending") throw new Refusal("That review item has already been dealt with.");

    /*
     * IMPORT-1 · A split the source proposed. The envelope chosen in Review,
     * if any, fills the lines that came without one; a line that still has
     * none and is money out is refused, for the same reason B99 refuses a
     * whole row below.
     */
    const proposedSplits = row.splits_json ? JSON.parse(row.splits_json) as ProposedSplit[] : null;
    const filler = patch.categoryId ?? row.category_id ?? null;
    const splits = proposedSplits?.map((line) => ({
      amount: line.amount,
      memo: line.memo,
      categoryId: line.categoryId && (patch.mayUseCategory?.(line.categoryId) ?? true)
        ? line.categoryId : filler,
    })) ?? null;
    if (splits?.some((line) => line.amount < 0 && !line.categoryId)) {
      throw new StagedNeedsCategory(
        "Part of this split has no envelope yet. Choose one and it fills every part that came without one — " +
        "you can change the parts afterwards on the transaction.",
      );
    }

    /*
     * B99 · An expense names the envelope it came out of.
     *
     * This is the chokepoint into the ledger — manual approval and auto-approval
     * both come through here — so the rule lives here rather than on a form.
     * Money *in* is exempt: its job is to arrive in Ready to Assign and wait to
     * be given one, which is the whole model, and forcing a category on income
     * would be asking the household to answer a question the app has already
     * answered correctly.
     *
     * The queue itself stays the place an unfiled row waits. Refusing at import
     * would only mean losing the row.
     */
    const categoryId = patch.categoryId ?? row.category_id ?? null;
    if (row.amount < 0 && !categoryId && !splits) {
      throw new StagedNeedsCategory(
        "Choose an envelope for this one before adding it — money out has to come from somewhere. Money in doesn't need one.",
      );
    }

    /*
     * The row's own source, not always 'csv'.
     *
     * Every approval used to write source 'csv', whatever the batch was. The
     * exact-match tier then never recognised a PDF or email row it had already
     * posted, and the unique index on (account_id, source, source_id) turned
     * the second approval into a 500 instead.
     */
    const source = queryOne<{ source: TransactionSource }>(
      db, `SELECT source FROM import_batches WHERE id = ?`, row.batch_id,
    )?.source ?? "csv";

    if (row.source_id) {
      /*
       * This exact row is already in the ledger. The dedupe tier normally
       * catches it at import, but it can still arrive here — ledger rows
       * written as 'csv' by older approvals — and the database answer was a
       * UNIQUE-constraint 500. It is the same record: resolve the review item
       * onto the transaction that already holds it.
       */
      const live = queryOne<{ id: string }>(
        db,
        `SELECT id FROM transactions
          WHERE account_id = ? AND source_id = ? AND deleted_at IS NULL`,
        row.account_id, row.source_id,
      );
      if (live) {
        execute(
          db,
          `UPDATE staged_transactions SET status = 'merged', resolved_at = ?, resolved_by = ?, transaction_id = ?
            WHERE id = ?`,
          nowIST(), actor.memberId, live.id, stagedId,
        );
        appendEvent(db, actor, {
          entity: "staged-transaction", entityId: stagedId, action: "merge",
          summary: "An imported row was already in the ledger, so it was matched rather than added twice",
        });
        return live.id;
      }

      /*
       * A deleted transaction still holds this identity — typically an import
       * that was undone and is now being re-imported. The unique index covers
       * deleted rows too (loadCandidates rightly does not), so import → approve
       * → undo → re-import → approve was a 500. The deleted row gives the
       * identity up, keeping it recognisable with a suffix; a partial index
       * `WHERE deleted_at IS NULL` would make this unnecessary.
       */
      retireDeletedTwin(db, row.account_id, source, row.source_id);
    }

    const payeeName = patch.payeeName ?? row.proposed_payee;
    // Staged before a payee merge, the row still names the merged-away one.
    const payeeId = (row.payee_id ? livePayeeId(db, row.payee_id) : null)
      ?? (payeeName ? resolvePayee(db, actor, payeeName, row.raw_narration ?? undefined, { forRow: true }).id : null);

    const transaction = createTransaction(db, actor, {
      accountId: row.account_id,
      cardId: row.card_id,
      amount: row.amount,
      date: row.date,
      payeeId,
      categoryId: splits ? null : patch.categoryId !== undefined ? patch.categoryId : row.category_id,
      splits: splits ?? undefined,
      memo: patch.memo ?? row.memo,
      cleared: true,
      source,
      // I5 depends on this reaching the ledger: the exact-match tier compares
      // against transactions, not staged rows, so without it re-importing the
      // same file would queue every row again. The unique index on
      // (source, source_id) enforces the same thing at the database.
      sourceId: row.source_id,
      importBatchId: row.batch_id,
      // P4 / I1: every raw field the staged row kept. raw_date was staged and
      // then dropped here, so every approved import had raw_date NULL.
      raw: {
        narration: row.raw_narration ?? undefined,
        payee: row.raw_payee ?? undefined,
        amount: row.raw_amount ?? undefined,
        date: row.raw_date ?? undefined,
      },
    });

    if (patch.autoApproved) {
      execute(db, `UPDATE transactions SET auto_approved_at = ? WHERE id = ?`, nowIST(), transaction.id);
    }
    breakCheckpointsBehind(db, actor, row.account_id, row.date, "an imported transaction dated on or before it was added");

    // R-E4: record which rules touched it, for the details pane.
    for (const ruleId of JSON.parse(row.applied_rules_json ?? "[]") as string[]) {
      execute(
        db,
        `INSERT OR IGNORE INTO rule_applications (transaction_id, rule_id, at) VALUES (?,?,?)`,
        transaction.id, ruleId, nowIST(),
      );
      execute(db, `UPDATE rules SET times_applied = times_applied + 1 WHERE id = ?`, ruleId);
    }

    execute(
      db,
      `UPDATE staged_transactions SET status = 'approved', resolved_at = ?, resolved_by = ?, transaction_id = ?
        WHERE id = ?`,
      nowIST(), actor.memberId, transaction.id, stagedId,
    );

    return transaction.id;
  });
}

/**
 * IMPORTS-SCHEDULES-32 · An imported row that is money moved between the
 * household's own accounts — a card bill paid from the bank, savings swept to
 * a deposit — recorded as the transfer it is.
 *
 * Review offered only spending envelopes for money out and "new money" for
 * money in, and the card's payment envelope was refused as a target. So the
 * bank's "CARD BILL PAYMENT −5,000" was filed as ₹5,000 of groceries and the
 * card's "PAYMENT RECEIVED +5,000" as ₹5,000 of phantom income in Ready to
 * Assign. This posts the pair (createTransfer, as the transfer form does), the
 * imported side carrying the row's source identity and raw fields. When the
 * other account's own statement row is also waiting in Review — the opposite
 * amount, within three days — it becomes the other leg, rather than staying
 * behind to be approved as a second, unpaired movement.
 */
export function approveStagedAsTransfer(
  db: DB, actor: Actor, stagedId: string, otherAccountId: string,
): { transactionId: string; pairedWith: string | null } {
  return transact(db, () => {
    const row = pendingStaged(db, stagedId);
    if (otherAccountId === row.account_id) {
      throw new Refusal("That is the account this row came from. Pick the other side of the transfer.");
    }
    if (row.amount === 0) throw new Refusal("A transfer of nothing is not a transfer.");
    // FX · One statement line is one of the two figures; the other bank's is
    // needed too, and only the transfer form takes both.
    const here = queryOne<{ currency: string }>(db, `SELECT currency FROM accounts WHERE id = ?`, row.account_id);
    const there = queryOne<{ currency: string }>(db, `SELECT currency FROM accounts WHERE id = ?`, otherAccountId);
    if (here && there && here.currency !== there.currency) {
      throw new Refusal(
        `The two accounts keep different currencies (${here.currency} and ${there.currency}), so this ` +
        "line is only one of the two amounts. Record it with Transfer, giving both, and reject this row.",
      );
    }

    const counterpart = queryOne<StagedRow>(
      db,
      `SELECT * FROM staged_transactions
        WHERE account_id = ? AND status = 'pending' AND amount = ?
          AND abs(julianday(date) - julianday(?)) <= 3
        ORDER BY abs(julianday(date) - julianday(?)), created_at LIMIT 1`,
      otherAccountId, -row.amount, row.date, row.date,
    );

    const outgoing = row.amount < 0;
    const [out, back] = createTransfer(db, actor, {
      fromAccountId: outgoing ? row.account_id : otherAccountId,
      toAccountId: outgoing ? otherAccountId : row.account_id,
      amount: Math.abs(row.amount) as Paise,
      date: row.date,
      cleared: true,
    });
    const mine = outgoing ? out : back;
    const theirs = outgoing ? back : out;

    stampImportedLeg(db, actor, mine.id, row);
    if (counterpart) stampImportedLeg(db, actor, theirs.id, counterpart);
    // Only a leg the other statement vouches for is cleared there.
    else execute(db, `UPDATE transactions SET cleared = 0 WHERE id = ?`, theirs.id);

    return { transactionId: mine.id, pairedWith: counterpart?.id ?? null };
  });
}

/**
 * A deleted transaction gives up an imported identity a new one is taking,
 * keeping it recognisable with a `~deleted:<id>` suffix.
 */
function retireDeletedTwin(db: DB, accountId: string, source: string, sourceId: string): void {
  execute(
    db,
    `UPDATE transactions SET source_id = source_id || '~deleted:' || id
      WHERE account_id = ? AND source = ? AND source_id = ? AND deleted_at IS NOT NULL`,
    accountId, source, sourceId,
  );
}

/** One leg of a transfer, marked as the ledger copy of an imported row. */
function stampImportedLeg(db: DB, actor: Actor, transactionId: string, row: StagedRow): void {
  const source = queryOne<{ source: TransactionSource }>(
    db, `SELECT source FROM import_batches WHERE id = ?`, row.batch_id,
  )?.source ?? "csv";
  // As approveStaged does: a deleted transaction holding this identity gives
  // it up, or restoring it would collide with this leg on the unique index.
  if (row.source_id) retireDeletedTwin(db, row.account_id, source, row.source_id);
  // The leg is dated as its own statement dates it: a card credits a payment
  // a day or two after the bank sends it.
  execute(
    db,
    `UPDATE transactions
        SET date = ?, card_id = COALESCE(?, card_id), source = ?, source_id = ?, import_batch_id = ?,
            raw_narration = ?, raw_payee = ?, raw_amount = ?, raw_date = ?, cleared = 1
      WHERE id = ?`,
    row.date, row.card_id, source, row.source_id, row.batch_id,
    row.raw_narration, row.raw_payee, row.raw_amount, row.raw_date, transactionId,
  );
  breakCheckpointsBehind(db, actor, row.account_id, row.date, "an imported transfer dated on or before it was added");
  execute(
    db,
    `UPDATE staged_transactions SET status = 'approved', resolved_at = ?, resolved_by = ?, transaction_id = ?
      WHERE id = ?`,
    nowIST(), actor.memberId, transactionId, row.id,
  );
}

/**
 * The review item, still waiting for a decision.
 *
 * Reject and merge used to act on whatever id they were given. Rejecting a row
 * already approved flipped it to 'rejected' while its transaction stayed in
 * the ledger; merging one already approved kept both transactions — ₹450
 * twice — and said "Merged"; and a made-up id was "Dismissed." successfully.
 */
function pendingStaged(db: DB, stagedId: string): StagedRow {
  const row = queryOne<StagedRow>(db, `SELECT * FROM staged_transactions WHERE id = ?`, stagedId);
  if (!row) throw new Missing("That review item no longer exists.");
  if (row.status !== "pending") throw new Refusal("That review item has already been dealt with.");
  return row;
}

export function rejectStaged(db: DB, actor: Actor, stagedId: string, reason = "dismissed"): void {
  transact(db, () => {
    pendingStaged(db, stagedId);
    execute(
      db,
      `UPDATE staged_transactions SET status = 'rejected', resolved_at = ?, resolved_by = ? WHERE id = ?`,
      nowIST(), actor.memberId, stagedId,
    );
    appendEvent(db, actor, {
      entity: "staged-transaction", entityId: stagedId, action: "reject",
      summary: `Dismissed an imported row (${reason})`,
    });
  });
}

/**
 * D3 · Merging preserves both raw records and is reversible. The manual
 * entry's category is kept; the import's payee and reference are added.
 */
export function mergeStaged(db: DB, actor: Actor, stagedId: string): void {
  transact(db, () => {
    const row = pendingStaged(db, stagedId);
    if (!row.duplicate_of_id) throw new Refusal("That row has nothing to merge with.");
    const target = queryOne<{ id: string }>(
      db, `SELECT id FROM transactions WHERE id = ? AND deleted_at IS NULL`, row.duplicate_of_id,
    );
    if (!target) {
      throw new Refusal("The transaction this row matched has since been deleted, so there is nothing to merge into.");
    }
    /*
     * td 06-12 · Two lines of one file are two real transactions (D2). Both
     * were offered against the same alert or entry (the fuzzy tiers take the
     * first that fits), and merging the second folded it into the first:
     * one ₹450 in the ledger for two on the statement, and no row left in
     * Review to say so.
     */
    const sibling = queryOne<{ id: string }>(
      db,
      `SELECT id FROM staged_transactions
        WHERE batch_id = ? AND id <> ? AND status = 'merged' AND transaction_id = ?`,
      row.batch_id, stagedId, row.duplicate_of_id,
    );
    if (sibling) {
      throw new Refusal(
        "Another line of the same file was already merged into that transaction, and two lines of one " +
        "statement are two payments. Approve this one as its own transaction instead.",
      );
    }

    const before = queryOne<Record<string, unknown>>(
      db, `SELECT * FROM transactions WHERE id = ?`, row.duplicate_of_id,
    );
    // Merging clears it, and a cleared transaction is in the reconciled balance.
    if (before!.cleared !== 1) {
      breakCheckpointsBehind(db, actor, before!.account_id as string, before!.date as IsoDate,
        "a transaction dated on or before it was cleared by merging an imported row into it");
    }

    /*
     * REVIEW-2 · A bank alert met by its statement line. The alert was the
     * first to arrive and is the one the household filed: its envelope, split,
     * notes and payee stay. The statement is the bank's record of what
     * happened, so its date, its description and its card are what the
     * transaction now carries. The alert's own words are not lost: they stay
     * on the alert's review row and in this merge's `before`, which is what
     * undoing it puts back.
     */
    const batchSource = queryOne<{ source: string }>(
      db, `SELECT source FROM import_batches WHERE id = ?`, row.batch_id,
    )?.source ?? "csv";
    const alertStatement = isAlertSource(before!.source as string) && isStatementSource(batchSource);
    if (alertStatement) {
      if (row.date !== before!.date) {
        breakCheckpointsBehind(db, actor, before!.account_id as string, row.date,
          "a transaction was re-dated to its statement line by a merge");
      }
      execute(
        db,
        `UPDATE transactions
            SET cleared = 1,
                date = ?,
                card_id = COALESCE(?, card_id),
                payee_id = COALESCE(payee_id, ?),
                raw_narration = COALESCE(?, raw_narration),
                raw_payee = COALESCE(?, raw_payee),
                raw_amount = COALESCE(?, raw_amount),
                raw_date = COALESCE(?, raw_date),
                updated_at = ?
          WHERE id = ?`,
        row.date, row.card_id,
        row.payee_id ? livePayeeId(db, row.payee_id) : null,
        row.raw_narration, row.raw_payee, row.raw_amount, row.raw_date, nowIST(), row.duplicate_of_id,
      );
    } else {
      execute(
        db,
        `UPDATE transactions
            SET cleared = 1,
                payee_id = COALESCE(payee_id, ?),
                raw_narration = COALESCE(raw_narration, ?),
                raw_amount = COALESCE(raw_amount, ?),
                raw_date = COALESCE(raw_date, ?)
          WHERE id = ?`,
        row.payee_id ? livePayeeId(db, row.payee_id) : null,
        row.raw_narration, row.raw_amount, row.raw_date, row.duplicate_of_id,
      );
    }

    execute(
      db,
      `UPDATE staged_transactions SET status = 'merged', resolved_at = ?, resolved_by = ?, transaction_id = ?
        WHERE id = ?`,
      nowIST(), actor.memberId, row.duplicate_of_id, stagedId,
    );

    appendEvent(db, actor, {
      entity: "transaction", entityId: row.duplicate_of_id, action: "merge",
      before,
      // IMP-12 · The staged row is named so undoing its batch reverses this
      // merge and no other. It is not a column of the row.
      after: {
        ...queryOne<Record<string, unknown>>(db, `SELECT * FROM transactions WHERE id = ?`, row.duplicate_of_id),
        merged_staged_id: stagedId,
        ...(alertStatement ? { alert_statement: true } : {}),
      },
      summary: alertStatement
        ? `Merged a statement line into the bank alert already recorded, keeping its envelope`
        : `Merged an imported row into the transaction you had already entered`,
    });
  });
}

// ---------------------------------------------------------------------------
// IL2 · Batch undo
// ---------------------------------------------------------------------------

/**
 * R7.c · An import that changes reconciled history marks the checkpoint broken.
 *
 * Undoing a batch deleted its transactions with a raw UPDATE, and approving a
 * row posted one straight into the ledger, both dated wherever the bank dated
 * them — behind a checkpoint as often as not. The cleared balance at 31 Aug
 * moved from ₹8,800 to ₹10,000 while the checkpoint went on asserting ₹8,800,
 * unbroken, so Review never said so. A single delete has always broken it.
 * The routes ask first (R7.b); this is what holds for every other way in —
 * auto-approval, undo from the activity log.
 */
function breakCheckpointsBehind(
  db: DB, actor: Actor, accountId: string, date: IsoDate, reason: string,
): void {
  breakCheckpoints(db, actor, checkpointsAffectedBy(db, accountId, date), reason);
}

/**
 * The accounts and dates undoing a batch would remove transactions from — what
 * the route names in its R7.b confirmation before anything is removed.
 */
export function batchUndoDates(db: DB, batchId: string): Map<string, IsoDate[]> {
  const out = new Map<string, IsoDate[]>();
  for (const t of queryAll<{ id: string; account_id: string; date: IsoDate }>(
    db,
    `SELECT id, account_id, date FROM transactions
      WHERE import_batch_id = ? AND deleted_at IS NULL AND updated_at = created_at`,
    batchId,
  )) {
    if (vouchedByAnotherBatch(db, t.id, batchId)) continue;
    out.set(t.account_id, [...(out.get(t.account_id) ?? []), t.date]);
  }
  return out;
}

/**
 * IMP-7 · Whether another import still standing upgraded this transaction
 * (D4): a statement row that matched an alert's transaction by reference and
 * vouched for it in place, creating nothing of its own. Undoing the alert's
 * batch must not take that statement's line out of the ledger with it.
 */
function vouchedByAnotherBatch(db: DB, transactionId: string, batchId: string): boolean {
  return queryOne(
    db,
    `SELECT 1 AS one FROM events e
       JOIN import_batches b ON b.id = json_extract(e.after_json, '$.upgraded_by_batch_id')
      WHERE e.entity = 'transaction' AND e.entity_id = ? AND e.action = 'upgrade'
        AND e.undone_by_event_id IS NULL AND b.undone_at IS NULL AND b.id <> ?
      LIMIT 1`,
    transactionId, batchId,
  ) != null;
}

export interface UndoBatchResult {
  removed: number;
  /** Records the batch created that have since been edited, and so were left. */
  keptBecauseEdited: string[];
  /** Records the batch created that a later statement, still imported, vouched for (IMP-7). */
  keptBecauseOnStatement: string[];
}

export function undoBatch(db: DB, actor: Actor, batchId: string): UndoBatchResult {
  return transact(db, () => {
    // A made-up batch id "removed 0 transactions" and stamped nothing, and an
    // undone batch could be undone again — both reported as success.
    const batch = queryOne<{ undone_at: string | null }>(
      db, `SELECT undone_at FROM import_batches WHERE id = ?`, batchId,
    );
    if (!batch) throw new Missing("That import no longer exists.");
    if (batch.undone_at) throw new Refusal("That import has already been undone.");

    const created = queryAll<{
      id: string; account_id: string; date: IsoDate; created_at: string; updated_at: string;
    }>(
      db,
      `SELECT id, account_id, date, created_at, updated_at FROM transactions
        WHERE import_batch_id = ? AND deleted_at IS NULL`,
      batchId,
    );

    const keptBecauseEdited: string[] = [];
    const keptBecauseOnStatement: string[] = [];
    let removed = 0;

    for (const t of created) {
      // IL2: an edited record is listed and left alone with an explanation.
      if (t.updated_at !== t.created_at) {
        keptBecauseEdited.push(t.id);
        continue;
      }
      // IMP-7 · So is one a later statement, still imported, vouched for.
      if (vouchedByAnotherBatch(db, t.id, batchId)) {
        keptBecauseOnStatement.push(t.id);
        continue;
      }
      execute(db, `UPDATE transactions SET deleted_at = ? WHERE id = ?`, nowIST(), t.id);
      removed++;
      breakCheckpointsBehind(db, actor, t.account_id, t.date, "an imported transaction dated on or before it was removed by undoing the import");

      /*
       * Half of a transfer approved from Review. Leaving the other leg would
       * be money arriving from nowhere, so it goes too — and if that leg was
       * another import's row, the row goes back to Review to be decided again.
       */
      const partner = queryOne<{ id: string; account_id: string; date: IsoDate }>(
        db,
        `SELECT p.id, p.account_id, p.date FROM transactions t
           JOIN transactions p ON p.transfer_pair_id = t.transfer_pair_id AND p.id <> t.id
          WHERE t.id = ? AND t.transfer_pair_id IS NOT NULL AND p.deleted_at IS NULL`,
        t.id,
      );
      if (partner) {
        execute(db, `UPDATE transactions SET deleted_at = ? WHERE id = ?`, nowIST(), partner.id);
        breakCheckpointsBehind(db, actor, partner.account_id, partner.date, "the other half of an imported transfer was removed by undoing the import");
        execute(
          db,
          `UPDATE staged_transactions SET status = 'pending', resolved_at = NULL, resolved_by = NULL, transaction_id = NULL
            WHERE transaction_id = ? AND batch_id <> ?`,
          partner.id, batchId,
        );
      }
    }

    /*
     * A row merged into a transaction already in the ledger created nothing,
     * but it cleared that transaction and wrote the bank's narration onto it.
     * Undoing the import left both, so the undone statement went on vouching
     * for it. The merge is reversed as its own undo would reverse it — the
     * columns it set, from its event — unless the transaction changed since,
     * in which case it is left and listed like any edited record (IL2).
     */
    for (const row of queryAll<{ id: string; transaction_id: string }>(
      db,
      `SELECT id, transaction_id FROM staged_transactions
        WHERE batch_id = ? AND status = 'merged' AND transaction_id IS NOT NULL`,
      batchId,
    )) {
      const history = historyFor(db, "transaction", row.transaction_id);
      const last = history[history.length - 1];
      const before = last?.before as Record<string, unknown> | undefined;
      // IMP-12 · This row's merge, not a later import's merge into the same
      // transaction (an event from before the row was named is taken as it).
      const mergedRow = (last?.after as { merged_staged_id?: string } | undefined)?.merged_staged_id;
      const ours = mergedRow === undefined || mergedRow === row.id;
      if (!last || last.action !== "merge" || last.undoneByEventId || !before || !ours) {
        keptBecauseEdited.push(row.transaction_id);
        continue;
      }
      execute(
        db,
        `UPDATE transactions SET cleared = ?, payee_id = ?, raw_narration = ?, raw_amount = ?, raw_date = ?
          WHERE id = ?`,
        before.cleared as number, (before.payee_id as string | null) ?? null,
        (before.raw_narration as string | null) ?? null, (before.raw_amount as string | null) ?? null,
        (before.raw_date as string | null) ?? null, row.transaction_id,
      );
      /*
       * Weekly 09-12 · A statement line merged into its alert (REVIEW-2) also
       * re-dated it, set its card and replaced its payee text. Undoing the
       * merge from Activity put those back; undoing the whole import did not,
       * so the alert stayed on the statement's date, in another month's
       * envelope when the two straddled a month end.
       */
      if ((last.after as { alert_statement?: boolean }).alert_statement) {
        execute(
          db,
          `UPDATE transactions SET date = ?, card_id = ?, raw_payee = ? WHERE id = ?`,
          before.date as string, (before.card_id as string | null) ?? null,
          (before.raw_payee as string | null) ?? null, row.transaction_id,
        );
        if (before.date !== (last.after as { date?: string }).date) {
          breakCheckpointsBehind(db, actor, before.account_id as string, (last.after as { date: IsoDate }).date,
            "a transaction was moved back to its own date by undoing the statement merged into it");
        }
      }
      if (before.cleared !== 1) {
        breakCheckpointsBehind(db, actor, before.account_id as string, before.date as IsoDate,
          "a transaction dated on or before it was un-cleared by undoing the import merged into it");
      }
      execute(
        db,
        `UPDATE staged_transactions SET status = 'rejected', resolved_at = ?, transaction_id = NULL WHERE id = ?`,
        nowIST(), row.id,
      );
    }

    /*
     * D9b · A statement row that matched an alert's transaction by reference
     * upgraded it in place (D4) — cleared it, and filled its memo and raw
     * fields — and created nothing, so the loops above never saw it: the
     * undone statement went on vouching for the transaction. The upgrade's
     * event names the batch; its before-state is put back, unless the
     * transaction changed since, when it is left and listed (IL2), as an
     * edited merge is.
     */
    for (const upgrade of queryAll<{ entity_id: string; seq: number }>(
      db,
      `SELECT entity_id, seq FROM events
        WHERE entity = 'transaction' AND action = 'upgrade' AND undone_by_event_id IS NULL
          AND json_extract(after_json, '$.upgraded_by_batch_id') = ?
        ORDER BY seq`,
      batchId,
    )) {
      const history = historyFor(db, "transaction", upgrade.entity_id);
      const last = history[history.length - 1];
      const before = last?.before as Record<string, unknown> | undefined;
      const after = last?.after as Record<string, unknown> | undefined;
      const current = queryOne<Record<string, unknown>>(
        db, `SELECT * FROM transactions WHERE id = ?`, upgrade.entity_id,
      );
      const UPGRADED = ["cleared", "memo", "raw_narration", "raw_amount", "raw_date"] as const;
      const untouched = Boolean(
        last && last.seq === upgrade.seq && before && after && current && !current.deleted_at &&
        UPGRADED.every((c) => (current[c] ?? null) === (after[c] ?? null)),
      );
      if (!untouched) {
        if (current && !current.deleted_at) keptBecauseEdited.push(upgrade.entity_id);
        continue;
      }
      execute(
        db,
        `UPDATE transactions SET cleared = ?, memo = ?, raw_narration = ?, raw_amount = ?, raw_date = ?
          WHERE id = ?`,
        before!.cleared as number, (before!.memo as string | null) ?? null,
        (before!.raw_narration as string | null) ?? null, (before!.raw_amount as string | null) ?? null,
        (before!.raw_date as string | null) ?? null, upgrade.entity_id,
      );
      if (before!.cleared !== 1) {
        breakCheckpointsBehind(db, actor, before!.account_id as string, before!.date as IsoDate,
          "a transaction dated on or before it was un-cleared by undoing the statement that had cleared it");
      }
    }

    execute(
      db,
      `UPDATE staged_transactions SET status = 'rejected', resolved_at = ?
        WHERE batch_id = ? AND status = 'pending'`,
      nowIST(), batchId,
    );
    execute(db, `UPDATE import_batches SET undone_at = ? WHERE id = ?`, nowIST(), batchId);

    appendEvent(db, actor, {
      entity: "import-batch", entityId: batchId, action: "undo",
      after: { removed, kept: keptBecauseEdited.length, keptOnStatement: keptBecauseOnStatement.length },
      summary:
        `Undid an import: removed ${removed} transactions` +
        (keptBecauseEdited.length
          ? `, left ${keptBecauseEdited.length} that had been edited since`
          : "") +
        (keptBecauseOnStatement.length
          ? `, left ${keptBecauseOnStatement.length} that a later statement also had`
          : ""),
    });

    return { removed, keptBecauseEdited, keptBecauseOnStatement };
  });
}

export function listBatches(
  db: DB, opts: { viewerMemberId: string | null; limit?: number },
): ImportBatch[] {
  // 15 · A statement imported into a private account names its file, and the
  // file is usually named for the account. A batch with no account is nobody's.
  const hidden = hiddenAccountSql("a", opts.viewerMemberId);
  return queryAll<ImportBatch>(
    db,
    `SELECT b.* FROM import_batches b LEFT JOIN accounts a ON a.id = b.account_id
      WHERE (b.account_id IS NULL OR NOT ${hidden.sql})
      ORDER BY b.created_at DESC LIMIT ?`,
    ...hidden.params, opts.limit ?? 30,
  );
}

registerUndoHandler("import-batch", (db, event, actor) => {
  const result = undoBatch(db, actor, event.entityId!);
  return `Removed ${result.removed} imported transactions`;
});

/*
 * REVIEW-1 · Dismissing an imported row is undone like any other change:
 * the row goes back to waiting in Review. The review queue's Undo key and
 * Activity both come here. A row decided again since (approved after an
 * earlier undo, or its batch undone) is left as it is.
 */
registerUndoHandler(
  "staged-transaction",
  (db, event) => {
    const changed = execute(
      db,
      `UPDATE staged_transactions
          SET status = 'pending', resolved_at = NULL, resolved_by = NULL
        WHERE id = ? AND status = 'rejected'`,
      event.entityId!,
    );
    return changed > 0 ? "Brought a dismissed imported row back to Review" : "That row had already been decided again";
  },
  ["reject"],
  (db, event) => {
    const row = queryOne<{ status: string; undone_at: string | null }>(
      db,
      `SELECT s.status, b.undone_at FROM staged_transactions s JOIN import_batches b ON b.id = s.batch_id
        WHERE s.id = ?`,
      event.entityId!,
    );
    if (!row) return "That imported row no longer exists.";
    if (row.undone_at) return "The import this row came from has been undone.";
    if (row.status !== "rejected") return "That row has been decided again since.";
    return null;
  },
);
