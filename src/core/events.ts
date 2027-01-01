/**
 * R37 · The event log — append-only, immutable, ordered, attributed.
 *
 * Every mutation in this app goes through `appendEvent`. Nothing writes to a
 * table without one (N20). The log is built first because it cannot be
 * retrofitted: adding it in month six means touching every mutation path
 * (`08` §1), and it pays for four features that each cost more separately —
 * universal undo, "explain this number", as-of-date views, and deterministic
 * test fixtures (`08` §5.1).
 *
 * Reads are never logged (R37.7). This is an audit trail, not surveillance of
 * a spouse.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne } from "../db/db.ts";
import { nowIST, addDays, todayIST } from "./dates.ts";

/**
 * AIW · `ai` is a change an AI connection made over MCP, or a suggestion of one
 * a member approved; source_detail names the connection.
 */
export type EventSource = "ui" | "import" | "rule" | "schedule" | "api" | "job" | "system" | "ai";

/**
 * Who is acting, and how. Threaded through every mutation so attribution is
 * impossible to forget rather than merely required.
 */
export interface Actor {
  /** The member the action is attributed to. */
  memberId: string | null;
  /**
   * The member actually at the keyboard, when it differs — i.e. during
   * impersonation (R38.9). The trail must never lose who really did it.
   */
  realMemberId?: string | null;
  source: EventSource;
  /** Names the rule or job responsible for an automated write (R37.6). */
  sourceDetail?: string | null;
  idempotencyKey?: string | null;
}

export interface AppendEventInput {
  entity: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  /** A plain-language line for "explain this number" and the history pane. */
  summary?: string;
  undoOfEventId?: string | null;
}

export interface LoggedEvent {
  seq: number;
  id: string;
  at: string;
  actorMemberId: string | null;
  realMemberId: string | null;
  source: EventSource;
  sourceDetail: string | null;
  entity: string;
  entityId: string | null;
  action: string;
  before: unknown;
  after: unknown;
  summary: string | null;
  idempotencyKey: string | null;
  undoOfEventId: string | null;
  undoneByEventId: string | null;
}

export function appendEvent(db: DB, actor: Actor, input: AppendEventInput): LoggedEvent {
  const id = newId();
  const at = nowIST();

  db.prepare(
    `INSERT INTO events
       (id, at, actor_member_id, real_member_id, source, source_detail,
        entity, entity_id, action, before_json, after_json, summary,
        idempotency_key, undo_of_event_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    at,
    actor.memberId,
    actor.realMemberId ?? null,
    actor.source,
    actor.sourceDetail ?? null,
    input.entity,
    input.entityId ?? null,
    input.action,
    input.before === undefined ? null : JSON.stringify(input.before),
    input.after === undefined ? null : JSON.stringify(input.after),
    input.summary ?? null,
    actor.idempotencyKey ?? null,
    input.undoOfEventId ?? null,
  );

  return hydrate(queryOne<EventRow>(db, "SELECT * FROM events WHERE id = ?", id)!);
}

interface EventRow {
  seq: number;
  id: string;
  at: string;
  actor_member_id: string | null;
  real_member_id: string | null;
  source: string;
  source_detail: string | null;
  entity: string;
  entity_id: string | null;
  action: string;
  before_json: string | null;
  after_json: string | null;
  summary: string | null;
  idempotency_key: string | null;
  undo_of_event_id: string | null;
  undone_by_event_id: string | null;
}

function hydrate(row: EventRow): LoggedEvent {
  return {
    seq: row.seq,
    id: row.id,
    at: row.at,
    actorMemberId: row.actor_member_id,
    realMemberId: row.real_member_id,
    source: row.source as EventSource,
    sourceDetail: row.source_detail,
    entity: row.entity,
    entityId: row.entity_id,
    action: row.action,
    before: row.before_json === null ? undefined : JSON.parse(row.before_json),
    after: row.after_json === null ? undefined : JSON.parse(row.after_json),
    summary: row.summary,
    idempotencyKey: row.idempotency_key,
    undoOfEventId: row.undo_of_event_id,
    undoneByEventId: row.undone_by_event_id,
  };
}

// ---------------------------------------------------------------------------
// Querying — R37.4: by record, by actor, by time range, by source
// ---------------------------------------------------------------------------

export interface EventQuery {
  entity?: string;
  entityId?: string;
  actorMemberId?: string;
  source?: EventSource;
  action?: string;
  /** Inclusive ISO date bounds on the event timestamp. */
  from?: string;
  to?: string;
  limit?: number;
  /** Newest first. Default true. */
  descending?: boolean;
}

export function queryEvents(db: DB, q: EventQuery = {}): LoggedEvent[] {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (q.entity) { where.push("entity = ?"); params.push(q.entity); }
  if (q.entityId) { where.push("entity_id = ?"); params.push(q.entityId); }
  if (q.actorMemberId) { where.push("actor_member_id = ?"); params.push(q.actorMemberId); }
  if (q.source) { where.push("source = ?"); params.push(q.source); }
  if (q.action) { where.push("action = ?"); params.push(q.action); }
  if (q.from) { where.push("at >= ?"); params.push(q.from); }
  // `to` is an inclusive date bound, so compare against the end of that day.
  if (q.to) { where.push("at <= ?"); params.push(`${q.to}T23:59:59.999+05:30`); }

  const sql =
    `SELECT * FROM events` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    ` ORDER BY seq ${q.descending === false ? "ASC" : "DESC"}` +
    ` LIMIT ?`;
  params.push(q.limit ?? 200);

  return queryAll<EventRow>(db, sql, ...params).map(hydrate);
}

/** F25.12: every event that touched one record, oldest first. */
export function historyFor(db: DB, entity: string, entityId: string): LoggedEvent[] {
  return queryEvents(db, { entity, entityId, descending: false, limit: 1000 });
}

export function getEvent(db: DB, id: string): LoggedEvent | null {
  const row = queryOne<EventRow>(db, "SELECT * FROM events WHERE id = ?", id);
  return row ? hydrate(row) : null;
}

// ---------------------------------------------------------------------------
// R37.8 · Undo
// ---------------------------------------------------------------------------

/**
 * How to reverse one entity's events. Registered rather than hard-coded so a
 * new feature supplies its own inverse alongside its mutations, and undo stays
 * one mechanism rather than a per-feature reimplementation (`08` §5.1).
 */
export type UndoHandler = (db: DB, event: LoggedEvent, actor: Actor) => string;

/**
 * D8d · Why a handler would refuse this event now, or null if it would not.
 * Read-only: it answers the question the handler asks before it writes.
 */
export type UndoPrecheck = (db: DB, event: LoggedEvent) => string | null;

const undoHandlers = new Map<string, UndoHandler>();
/** Entities whose handler reverses only some of their actions. */
const undoableActions = new Map<string, Set<string>>();
const undoPrechecks = new Map<string, UndoPrecheck>();
/**
 * MONEY-1 (06-12-2026) · Refusals that hold for events of any entity, asked
 * after the entity's own precheck: a budget's currency change that rewrote
 * the figures an older event recorded, for one.
 */
const undoGuards: UndoPrecheck[] = [];

/** Register a refusal checked for every event, whatever its entity. */
export function registerUndoGuard(guard: UndoPrecheck): void {
  undoGuards.push(guard);
}

/**
 * `actions` limits the handler to those actions; the rest of the entity's
 * events stay "cannot be undone" exactly as if no handler were registered, so
 * Activity offers no button it would then refuse.
 *
 * `precheck` does the same for a refusal that depends on the record's state
 * rather than the action — a transfer leg whose transfer is already gone — so
 * checkUndo, and with it Activity, knows before anybody presses the button.
 */
export function registerUndoHandler(
  entity: string, handler: UndoHandler, actions?: string[], precheck?: UndoPrecheck,
): void {
  undoHandlers.set(entity, handler);
  if (actions) undoableActions.set(entity, new Set(actions));
  if (precheck) undoPrechecks.set(entity, precheck);
}

export const DEFAULT_UNDO_WINDOW_DAYS = 30; // Q25

export interface UndoCheck {
  ok: boolean;
  reason?: string;
  /**
   * R37.9: events that have since touched the same record. Undoing over them
   * must warn and show what would change, never silently conflict.
   */
  supersededBy: LoggedEvent[];
}

export function checkUndo(
  db: DB,
  eventId: string,
  windowDays = DEFAULT_UNDO_WINDOW_DAYS,
  today = todayIST(),
): UndoCheck {
  const event = getEvent(db, eventId);
  if (!event) return { ok: false, reason: "That change is not in the log.", supersededBy: [] };

  if (event.undoneByEventId) {
    return { ok: false, reason: "That change has already been undone.", supersededBy: [] };
  }
  if (event.undoOfEventId) {
    return { ok: false, reason: "That entry is itself an undo — undo the original instead.", supersededBy: [] };
  }
  if (!undoHandlers.has(event.entity) || undoableActions.get(event.entity)?.has(event.action) === false) {
    return { ok: false, reason: `Changes to ${event.entity} cannot be undone.`, supersededBy: [] };
  }

  const cutoff = addDays(today, -windowDays);
  if (event.at.slice(0, 10) < cutoff) {
    return {
      ok: false,
      reason: `That change is older than ${windowDays} days and is outside the undo window.`,
      supersededBy: [],
    };
  }

  let refusal = undoPrechecks.get(event.entity)?.(db, event) ?? null;
  for (const guard of undoGuards) refusal ??= guard(db, event);
  if (refusal) return { ok: false, reason: refusal, supersededBy: [] };

  return { ok: true, supersededBy: laterChangesTo(db, event, 20) };
}

/**
 * The changes made to an event's record after it and still in place: what
 * undoing the event would discard (R37.9). checkUndo lists the first twenty;
 * a caller that must know about every one of them asks without a limit.
 */
export function laterChangesTo(db: DB, event: LoggedEvent, limit = -1): LoggedEvent[] {
  if (!event.entityId) return [];
  return queryAll<EventRow>(
    db,
    `SELECT * FROM events
      WHERE entity = ? AND entity_id = ? AND seq > ? AND undo_of_event_id IS NULL
        AND undone_by_event_id IS NULL
      ORDER BY seq ASC LIMIT ?`,
    event.entity,
    event.entityId,
    event.seq,
    limit,
  ).map(hydrate);
}

export interface UndoResult {
  ok: boolean;
  reason?: string;
  supersededBy: LoggedEvent[];
  undoEvent?: LoggedEvent;
}

/**
 * Reverse an event by applying its inverse as a new event (R37.2) — the
 * original is never edited or deleted. The undo is itself logged (R37.8).
 *
 * Refuses when later events have touched the same record unless `force` is
 * set, so the caller shows the user what would change first (R37.9).
 */
export function undoEvent(
  db: DB,
  eventId: string,
  actor: Actor,
  opts: { force?: boolean; windowDays?: number; today?: string } = {},
): UndoResult {
  const check = checkUndo(db, eventId, opts.windowDays ?? DEFAULT_UNDO_WINDOW_DAYS, opts.today);
  if (!check.ok) return { ok: false, reason: check.reason, supersededBy: check.supersededBy };

  if (check.supersededBy.length > 0 && !opts.force) {
    return {
      ok: false,
      reason:
        `That change has been altered ${check.supersededBy.length} time(s) since. ` +
        `Undoing it will discard those later changes.`,
      supersededBy: check.supersededBy,
    };
  }

  const event = getEvent(db, eventId)!;
  const handler = undoHandlers.get(event.entity)!;

  return transact(db, () => {
    const closedBefore = moneyOnClosedAccounts(db);
    const summary = handler(db, event, actor);
    refuseMoneyMovedOnClosed(db, closedBefore);
    const undo = appendEvent(db, actor, {
      entity: event.entity,
      entityId: event.entityId,
      action: "undo",
      before: event.after,
      after: event.before,
      summary,
      undoOfEventId: event.id,
    });
    db.prepare("UPDATE events SET undone_by_event_id = ? WHERE id = ?").run(undo.id, event.id);
    return { ok: true, supersededBy: check.supersededBy, undoEvent: undo };
  });
}

/** Thrown when an undo is refused for a reason the household can act on. */
export class UndoRefused extends Error {}

/*
 * UNDO-40 (11-12-2026) · One guard for every undo: money does not move on an
 * account that has been closed since.
 *
 * A closed account is out of net worth, so money taken back through it reaches
 * no total. WEALTH-30 and WEALTH-31 found it on family arrangements and loans
 * one handler at a time (they keep their own wording); the same gap stood open
 * on any other closable thing whose undo moves money: a wallet, a deposit, a
 * card EMI plan's account. So undoEvent checks the result, whatever the handler
 * did: if a live row was added, removed or changed in amount on an account that
 * was closed before the undo and is still closed after it, the undo is refused
 * and rolled back. Undoing the close itself reopens the account first, so it
 * passes.
 */
type ClosedMoney = Map<string, { name: string; n: number; total: number; loan: boolean }>;

function moneyOnClosedAccounts(db: DB): ClosedMoney {
  const rows = queryAll<{ id: string; name: string; n: number; total: number; loan: number }>(
    db,
    `SELECT a.id AS id, COALESCE(NULLIF(a.nickname, ''), a.name) AS name,
            COUNT(t.id) AS n, COALESCE(SUM(t.amount), 0) AS total,
            EXISTS (SELECT 1 FROM loans l WHERE l.account_id = a.id) AS loan
       FROM accounts a
       LEFT JOIN transactions t ON t.account_id = a.id AND t.deleted_at IS NULL
      WHERE a.closed_at IS NOT NULL
      GROUP BY a.id`,
  );
  return new Map(rows.map((r) => [r.id, { name: r.name, n: r.n, total: r.total, loan: r.loan === 1 }]));
}

function refuseMoneyMovedOnClosed(db: DB, before: ClosedMoney): void {
  if (before.size === 0) return;
  const after = moneyOnClosedAccounts(db);
  for (const [id, was] of before) {
    const now = after.get(id);
    if (!now || (now.n === was.n && now.total === was.total)) continue;
    throw new UndoRefused(
      was.loan
        ? `That would move money on ${was.name}, and the loan has been closed since. ` +
          `Undo the close first, then this.`
        : `That would move money on ${was.name}, which has been closed since. ` +
          `Reopen it (or undo the close) first, then this.`,
    );
  }
}

/**
 * R36.8 / IL2: reverse every event that shared one idempotency key, newest
 * first. This is how a bulk edit or a whole import batch undoes in one action.
 */
export function undoByIdempotencyKey(
  db: DB,
  key: string,
  actor: Actor,
  opts: { force?: boolean } = {},
): UndoResult[] {
  const events = eventsByIdempotencyKey(db, key);

  /*
   * AIW · A later change in the same group is not a later edit the household
   * made: it is undone first, newest first, in this same pass. An AI that filed
   * a transaction and then wrote its memo left the filing "altered once since"
   * by its own second write, and the group refused to undo itself.
   */
  return transact(db, () => events.map((e) => {
    if (opts.force) return undoEvent(db, e.id, actor, opts);
    const check = checkUndo(db, e.id);
    const outside = check.supersededBy.filter((s) => s.idempotencyKey !== key);
    return undoEvent(db, e.id, actor, { ...opts, force: check.ok && outside.length === 0 });
  }));
}

/** The live (not yet undone, not themselves undos) events sharing a key, newest first. */
export function eventsByIdempotencyKey(db: DB, key: string): LoggedEvent[] {
  return queryAll<EventRow>(
    db,
    `SELECT * FROM events WHERE idempotency_key = ? AND undo_of_event_id IS NULL
        AND undone_by_event_id IS NULL ORDER BY seq DESC`,
    key,
  ).map(hydrate);
}

/**
 * AIW · What undoing a whole group would meet, before anything is written: the
 * changes made since by somebody else to the same records (R37.9 — shown, and
 * discarded only when forced), and the events that cannot be undone at all.
 */
export function checkUndoByIdempotencyKey(
  db: DB, key: string,
): { events: LoggedEvent[]; supersededBy: LoggedEvent[]; blocked: { event: LoggedEvent; reason: string }[] } {
  const events = eventsByIdempotencyKey(db, key);
  const seen = new Set<string>();
  const supersededBy: LoggedEvent[] = [];
  const blocked: { event: LoggedEvent; reason: string }[] = [];
  for (const e of events) {
    const check = checkUndo(db, e.id);
    if (!check.ok) {
      blocked.push({ event: e, reason: check.reason ?? "This cannot be undone." });
      continue;
    }
    for (const s of check.supersededBy) {
      if (s.idempotencyKey === key || seen.has(s.id)) continue;
      seen.add(s.id);
      supersededBy.push(s);
    }
  }
  return { events, supersededBy, blocked };
}
