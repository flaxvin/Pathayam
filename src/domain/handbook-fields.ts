/**
 * FAMILY-1 · The three handbook fields every account, holding and policy can
 * carry, and how a change to them is undone.
 *
 * Kept apart from handbook.ts, which reads accounts, holdings and policies, so
 * that accounts.ts, assets.ts and insurance.ts can use these without importing
 * the module that imports them.
 */

import type { DB } from "../db/db.ts";
import { execute } from "../db/db.ts";
import type { LoggedEvent } from "../core/events.ts";
import { Refusal } from "../core/refusal.ts";

/** Long enough for two nominees with shares, or a branch address and phone. */
export const HANDBOOK_TEXT_MAX = 300;

const LABELS = {
  nominee: "The nominee",
  papers: "Where the papers are",
  contact: "Whom to contact",
} as const;

/** Trimmed, empty as null, and refused past HANDBOOK_TEXT_MAX characters. */
export function handbookText(
  value: string | null | undefined, field: keyof typeof LABELS,
): string | null {
  const t = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length > HANDBOOK_TEXT_MAX) {
    throw new Refusal(`${LABELS[field]} can be at most ${HANDBOOK_TEXT_MAX} characters.`);
  }
  return t;
}

/** The table and columns each kind of event names. */
export const HANDBOOK_TABLES = {
  account: { table: "accounts", columns: ["nominee", "papers_kept", "contact"] },
  holding: { table: "holdings", columns: ["nominee", "papers_kept"] },
  "insurance-policy": { table: "insurance_policies", columns: ["nominee", "papers_kept", "contact"] },
} as const;

export type HandbookEntity = keyof typeof HANDBOOK_TABLES;

/** Puts back what a "handbook" event changed: its `before`, column by column. */
export function undoHandbookDetails(db: DB, event: LoggedEvent): string {
  const spec = HANDBOOK_TABLES[event.entity as HandbookEntity];
  if (!spec) throw new Refusal("That change cannot be undone from here.");
  const before = (event.before ?? {}) as Record<string, string | null | undefined>;
  const columns = spec.columns.filter((c) => c in before);
  if (columns.length > 0) {
    execute(
      db,
      `UPDATE ${spec.table} SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
      ...columns.map((c) => before[c] ?? null),
      event.entityId!,
    );
  }
  return "Put back the nominee and papers as they were";
}
