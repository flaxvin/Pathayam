/**
 * td-12-01 P-A · Work one request may ask for twice, done once.
 *
 * The nav badge counts overspent envelopes and unfunded cards on every page,
 * which takes the month's budget view; most pages have already built the same
 * view for their own content a moment earlier. A request runs inside a scope
 * (the HTTP server opens one), and memo() hands back what this request already
 * worked out for the same key.
 *
 * Outside a request (tests, the digest, the CLI) there is no scope and memo()
 * simply calls through, so nothing changes for them.
 *
 * A key must say everything the value depends on. For anything read from the
 * database, dataVersion() is part of it: a POST that writes and then renders
 * gets a fresh value after its write, never the one from before.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";

const scope = new AsyncLocalStorage<Map<string, unknown>>();

/** Runs `fn` with a fresh memo of its own. */
export function withRequestMemo<T>(fn: () => T): T {
  return scope.run(new Map(), fn);
}

export function memo<T>(key: string, compute: () => T): T {
  const store = scope.getStore();
  if (!store) return compute();
  if (store.has(key)) return store.get(key) as T;
  const value = compute();
  store.set(key, value);
  return value;
}

/** True inside a request scope; a caller can skip building a key otherwise. */
export function memoActive(): boolean {
  return scope.getStore() !== undefined;
}

const ids = new WeakMap<DatabaseSync, number>();
let nextId = 1;

/**
 * Changes whenever the database does: total_changes() counts this
 * connection's writes, PRAGMA data_version moves when another connection
 * commits. Prefixed with the handle, so two databases never share a key.
 */
export function dataVersion(db: DatabaseSync): string {
  let id = ids.get(db);
  if (id === undefined) { id = nextId++; ids.set(db, id); }
  const changes = (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  const version = (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  return `${id}:${changes}:${version}`;
}
