/**
 * REVIEW-3 · An import, read and counted before anything is written.
 *
 * Review is where imported rows wait, but an upload did more than queue them:
 * an auto-approve rule posted its rows straight into the ledger, and a row the
 * bank's reference tied to a ledger row marked that row cleared, all before
 * the household saw a number. Now an uploaded CSV or PDF is kept as a preview
 * for the member who uploaded it. Its counts come from running the import
 * itself and rolling it back, so they are exactly what "Import these rows"
 * will do, and nothing of it reaches staged_transactions, transactions or the
 * event log until then.
 */

import type { DB } from "../db/db.ts";
import { execute, newId, queryAll, queryOne, transact } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, type IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { Missing } from "../core/refusal.ts";
import type { ColumnMapping, ParseError, RawRecord } from "./csv.ts";
import { ingest, type IngestOptions, type IngestResult, type RowOutcome } from "./pipeline.ts";

/** How long an unconfirmed preview is kept. */
export const PREVIEW_HOURS = 24;
/** How many of the file's rows the preview lists. */
export const PREVIEW_FIRST_ROWS = 10;

/** What confirming does besides importing: remember a column mapping, say how the PDF opened. */
export interface PreviewExtras {
  profile?: { name: string; headers: string[]; mapping: ColumnMapping } | null;
  /** Said once the import is done (how a PDF opened, whether it reconciles). */
  note?: string | null;
  /** IMP-6 · The file was not all UTF-8. */
  encodingNote?: string | null;
  /** 01-01-2027 · The PDF looks cut short: said on Check, and again once imported. */
  cutShortNote?: string | null;
}

export interface StoredPreview {
  id: string;
  memberId: string;
  accountId: string;
  source: "csv" | "pdf";
  adapter: string;
  fileName: string | null;
  rowCount: number;
  createdAt: string;
  records: RawRecord[];
  errors: ParseError[];
  rowsRead: number;
  /** td 06-12 · The minor-unit exponent the records' amounts are in (3 for a KWD statement). */
  decimals?: number;
  extras: PreviewExtras;
}

export interface PreviewSummary {
  /** Rows read from the file, readable or not. */
  rowsRead: number;
  /** Will wait in Review for a decision. */
  toReview: number;
  /** Will be filed straight into the ledger by an auto-approve rule. */
  autoFiled: number;
  /** Already imported (or dismissed) before: skipped. */
  alreadyImported: number;
  /** Ignored by a rule. */
  ignored: number;
  /** Tied to a ledger row: by the bank's reference (marked cleared), or offered as a merge in Review. */
  toMerge: number;
  /** Of toMerge, matched by the bank's reference and marked cleared on import. */
  matchedByReference: number;
  /** Will wait in Review beside a possible twin. */
  possibleDuplicates: number;
  /** Could not be read at all. */
  unreadable: number;
  first: { date: IsoDate; amount: Paise; narration: string; outcome: RowOutcome }[];
  firstErrors: ParseError[];
}

/** Thrown inside the dry run to roll it back with its result. */
class DryRun extends Error {
  readonly result: IngestResult;
  constructor(result: IngestResult) {
    super("dry run");
    this.result = result;
  }
}

/**
 * Run the import and roll every write of it back. Throws what the import would
 * throw (a file over the row limit, say), so a preview refuses what the import
 * would refuse.
 */
export function dryRunIngest(db: DB, actor: Actor, opts: IngestOptions): IngestResult {
  try {
    transact(db, () => {
      throw new DryRun(ingest(db, actor, opts));
    });
  } catch (err) {
    if (err instanceof DryRun) return err.result;
    throw err;
  }
  /* c8 ignore next */
  throw new Error("unreachable");
}

export function summarise(records: RawRecord[], errors: ParseError[], rowsRead: number, result: IngestResult): PreviewSummary {
  const count = (o: RowOutcome) => result.outcomes.filter((x) => x === o).length;
  const matched = count("matched");
  return {
    rowsRead,
    toReview: count("new"),
    autoFiled: count("auto"),
    alreadyImported: count("already"),
    ignored: count("ignored"),
    toMerge: matched + count("merge"),
    matchedByReference: matched,
    possibleDuplicates: count("duplicate"),
    unreadable: errors.length,
    first: records.slice(0, PREVIEW_FIRST_ROWS).map((r, i) => ({
      date: r.date, amount: r.amount, narration: r.raw.narration || r.narration, outcome: result.outcomes[i] ?? "new",
    })),
    firstErrors: errors.slice(0, 5),
  };
}

/** Keep an upload as a preview for its member; prunes that member's stale ones first. */
export function savePreview(
  db: DB,
  memberId: string,
  input: {
    accountId: string; source: "csv" | "pdf"; adapter: string; fileName: string | null;
    records: RawRecord[]; errors: ParseError[]; rowsRead: number; decimals?: number; extras?: PreviewExtras;
  },
): string {
  prunePreviews(db);
  const id = newId();
  execute(
    db,
    `INSERT INTO import_previews
       (id, member_id, account_id, source, adapter, file_name, row_count, payload_json, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id, memberId, input.accountId, input.source, input.adapter, input.fileName,
    input.rowsRead,
    JSON.stringify({
      records: input.records, errors: input.errors, rowsRead: input.rowsRead,
      // td 06-12 · Without it, a KWD file's fils were confirmed as hundredths: ten times over.
      ...(input.decimals !== undefined ? { decimals: input.decimals } : {}),
      extras: input.extras ?? {},
    }),
    nowIST(),
  );
  return id;
}

interface PreviewRow {
  id: string; member_id: string; account_id: string; source: "csv" | "pdf"; adapter: string;
  file_name: string | null; row_count: number; payload_json: string; created_at: string;
}

/** The member's own preview, or Missing: another member's reads as not there. */
export function getPreview(db: DB, id: string, memberId: string): StoredPreview {
  const row = queryOne<PreviewRow>(
    db, `SELECT * FROM import_previews WHERE id = ? AND member_id = ?`, id, memberId,
  );
  if (!row) {
    throw new Missing("That import is no longer waiting: it was imported or discarded, or it was left for over a day.");
  }
  const payload = JSON.parse(row.payload_json) as {
    records: RawRecord[]; errors: ParseError[]; rowsRead: number; decimals?: number; extras: PreviewExtras;
  };
  return {
    id: row.id, memberId: row.member_id, accountId: row.account_id, source: row.source,
    adapter: row.adapter, fileName: row.file_name, rowCount: row.row_count, createdAt: row.created_at,
    ...payload,
  };
}

/** The member's waiting previews, newest first, without their rows. */
export function listPreviews(
  db: DB, memberId: string,
): { id: string; accountId: string; fileName: string | null; rowCount: number; createdAt: string }[] {
  prunePreviews(db);
  return queryAll<{ id: string; account_id: string; file_name: string | null; row_count: number; created_at: string }>(
    db,
    `SELECT id, account_id, file_name, row_count, created_at FROM import_previews
      WHERE member_id = ? ORDER BY created_at DESC`,
    memberId,
  ).map((r) => ({ id: r.id, accountId: r.account_id, fileName: r.file_name, rowCount: r.row_count, createdAt: r.created_at }));
}

export function deletePreview(db: DB, id: string, memberId: string): void {
  execute(db, `DELETE FROM import_previews WHERE id = ? AND member_id = ?`, id, memberId);
}

/** Previews older than PREVIEW_HOURS are let go. */
export function prunePreviews(db: DB, now = new Date()): void {
  const cutoff = new Date(now.getTime() - PREVIEW_HOURS * 3_600_000);
  execute(db, `DELETE FROM import_previews WHERE created_at < ?`, nowIST(cutoff));
}

/** Import a preview for real and let it go. */
export function confirmPreview(
  db: DB, actor: Actor, preview: StoredPreview, maxRows: number,
): IngestResult {
  return transact(db, () => {
    const result = ingest(db, actor, {
      accountId: preview.accountId, source: preview.source, adapter: preview.adapter,
      fileName: preview.fileName, records: preview.records, errors: preview.errors,
      rowsRead: preview.rowsRead, decimals: preview.decimals, maxRows,
    });
    deletePreview(db, preview.id, preview.memberId);
    return result;
  });
}
