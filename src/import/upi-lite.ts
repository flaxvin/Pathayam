/**
 * CARDS-REG-3 · UPI Lite top-ups are money moved, not money spent.
 *
 * UPI Lite is a small on-device balance in a UPI app, loaded from the bank
 * account and spent from without a PIN. The bank statement shows only the
 * loading ("UPI LITE TOPUP", "UPILITE/ADD MONEY", …), never the coffees paid
 * from it afterwards. Filed as spending, one top-up became a single lump of
 * "groceries" or "other" for purchases that had not happened yet, and money
 * still sitting in the phone left net worth.
 *
 * So a row whose narration says UPI Lite is proposed as a transfer to the
 * household's UPI Lite wallet account when there is one, and Review says what
 * it is and suggests adding one when there is not. Spends from Lite are then
 * recorded on that wallet, by whoever wants that detail; nobody has to.
 *
 * No limits are printed anywhere, so none are relied on here.
 */

import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";

/*
 * "UPI LITE", "UPI-LITE", "UPI_LITE", "UPI/LITE", "UPILITE", any case, as a
 * word: "UPI/LITEBITE FOODS" is a merchant called Litebite, not Lite.
 */
const UPI_LITE = /\bUPI[\s_\-/]*LITE\b/i;

export function isUpiLiteNarration(narration: string | null | undefined): boolean {
  return Boolean(narration && UPI_LITE.test(narration));
}

/**
 * The wallet a UPI Lite top-up goes to: the one open wallet account whose name
 * or nickname says Lite, other than the account being imported into. More than
 * one, or none, is left to the person: guessing between two phones' Lite
 * balances is how a transfer lands in the wrong one.
 *
 * Somebody else's private wallet is never proposed: the proposal would name it.
 */
export function upiLiteWallet(db: DB, importingInto: string, memberId: string | null): string | null {
  const wallets = queryAll<{ id: string; name: string; nickname: string | null }>(
    db,
    `SELECT id, name, nickname FROM accounts
      WHERE subtype = 'wallet' AND closed_at IS NULL AND id <> ?
        AND (visibility <> 'private' OR holder_member_id IS ?)`,
    importingInto, memberId,
  ).filter((a) => /lite/i.test(a.name) || /lite/i.test(a.nickname ?? ""));
  return wallets.length === 1 ? wallets[0]!.id : null;
}
