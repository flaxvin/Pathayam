/**
 * DEMO-40 · The public demo's storage cap.
 *
 * Every visitor to the demo is signed in, and an ordinary form will store
 * whatever it is given: a 3 MB memo went in whole, with a before/after copy in
 * the event log. One visitor in a loop could fill the machine's disk. Rather
 * than chase every route with a length limit, the demo's database is given a
 * ceiling (PRAGMA max_page_count, DEMO_DB_MAX_MB, 200 MB by default). Past it
 * SQLite answers SQLITE_FULL on any write, the write rolls back with the rest
 * of its request, and the visitor is told the demo is full rather than shown a
 * server error. The ceiling goes when the demo resets, as everything does.
 *
 * Outside DEMO_MODE nothing here applies: a household's own ledger has no cap.
 */

import type { DB } from "../db/db.ts";
import { queryValue } from "../db/db.ts";
import { HttpError } from "../http/router.ts";

/** SQLITE_FULL, as node:sqlite reports it (the primary result code). */
const SQLITE_FULL = 13;

export const DEMO_FULL_MESSAGE =
  "The demo is full for now; it resets soon. Nothing from this change was saved.";

/**
 * Caps the database `db` writes to at `maxMb` megabytes. The pragma belongs to
 * the connection, so it is set on the one the app writes through. A database
 * already larger keeps its size (SQLite will not set a ceiling below it) and
 * takes no more. Returns the page limit SQLite settled on.
 */
export function applyDemoStorageCap(db: DB, maxMb: number): number {
  const pageSize = queryValue<number>(db, "PRAGMA page_size") ?? 4096;
  const pages = Math.max(1, Math.floor((maxMb * 1024 * 1024) / pageSize));
  return queryValue<number>(db, `PRAGMA max_page_count = ${pages}`) ?? pages;
}

export function isDatabaseFull(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { code?: string; errcode?: number };
  return e.code === "ERR_SQLITE_ERROR" && typeof e.errcode === "number" && (e.errcode & 0xff) === SQLITE_FULL;
}

/**
 * The error a request handler threw, as the visitor should meet it: on the
 * demo, a full database is a deliberate 503 with the reason in words.
 */
export function demoFullRefusal(err: unknown, demoMode: boolean): unknown {
  return demoMode && isDatabaseFull(err) ? new HttpError(503, DEMO_FULL_MESSAGE) : err;
}
