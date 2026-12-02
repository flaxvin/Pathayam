/**
 * `08` F30 · Personal API tokens.
 *
 * A member mints a named token for their own scripts. The design constraints
 * are all about limiting what a leaked one can do:
 *
 *   · **F30.4** — the secret is shown once and never retrievable. Only a hash
 *     is stored, so the database cannot give it back even to us.
 *   · **F30.6** — a token may not impersonate (R38.12), mint other tokens,
 *     change the allow-list, or read the dev-bypass state. This is enforced by
 *     a route deny-list rather than by remembering, because the failure mode of
 *     remembering is a new route that quietly becomes reachable.
 *   · **F30.5** — actions are attributed to the member *and* name the token,
 *     so the log answers "which of my scripts did this".
 *   · **F30.7** — rate-limited independently of session requests, so a runaway
 *     script cannot lock the household out of their own budget.
 *
 * The token itself is `bgt_` plus 32 random bytes in base64url. The prefix is
 * for the human reading a config file; the entropy is what matters.
 */

import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST, addDays, formatDate, type IsoDate } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";

export type TokenScope = "read" | "read-write";

export interface ApiToken {
  id: string;
  member_id: string;
  name: string;
  scope: TokenScope;
  created_at: string;
  last_used_at: string | null;
  /** A date for a token minted by hand; an IST timestamp for an OAuth one. */
  expires_at: string | null;
  revoked_at: string | null;
  /** OAUTH · Set when an AI app's connection minted this (src/auth/oauth.ts). */
  oauth_client_id: string | null;
  oauth_grant_id: string | null;
  /** AI-3 · 1 when what it reads is masked; see tokenRedacts. */
  redact: number;
  /** AI-5 · 1 for a token made on Connect an AI, and (AIW) for every AI app's access token. */
  for_ai: number;
}

/**
 * AIW · A token an AI holds: one made on Connect an AI, or an AI app's own.
 * Whatever its scope, it changes things only through /mcp, where every change
 * is one of a fixed list of tools; a write to any REST route is refused.
 *
 * AI-6 · Reads are another matter: like any API token it can GET every REST
 * read route (/export.json and the rest), in full and not in the AI access
 * log. Only /export/analysis.json is masked for it (AI-3). That is by choice,
 * and the member is told so where the key is made (aiKeyReadsNotice).
 */
export function isAiToken(token: ApiToken): boolean {
  return token.for_ai === 1 || token.oauth_grant_id !== null;
}

/**
 * AIW · The connection a token belongs to, as the member knows it: the OAuth
 * grant for an app that signed in (its access token is replaced every hour),
 * or the token itself for one made on Connect an AI.
 */
export function aiConnectionId(token: ApiToken): string {
  return token.oauth_grant_id ?? token.id;
}

/** AI-3 · Whether account numbers, UPI IDs, phone numbers and PAN are masked for it. */
export function tokenRedacts(token: ApiToken): boolean {
  return token.redact === 1;
}

/**
 * F30.6 · What a token may never reach, whatever its scope.
 *
 * A deny-list of path prefixes rather than a note in a review checklist: a
 * token that could mint tokens turns one leak into permanent access, and a
 * token that could change the allow-list turns it into someone else's
 * household.
 */
const FORBIDDEN_PREFIXES = [
  "/members",            // the household allow-list — /members/invite (F30.6)
  "/settings/members",   // and any future settings sub-page for it (F30.6)
  "/tokens",             // minting more of itself (F30.6)
  "/impersonate",        // R38.12
  "/auth",               // sign-in, and the dev-bypass state (F30.6)
  "/signout",
  /*
   * The ways into the account that do not need the token. A read-write token
   * could set its member's password (none is asked for when none is set), and
   * with LOCAL_LOGIN that password signs in — a leaked script token became a
   * sign-in credential that outlives revoking the token, and setting it also
   * signed the member's real browsers out (SECURITY-OPS-13). Revoking
   * sessions and linking a mailbox are the same kind of thing: who can get
   * in, not what the budget says.
   */
  "/settings/password",
  "/sessions",
  "/gmail/connect",
  "/gmail/callback",
  "/gmail/disconnect",
  // GMAIL-BYO · Swapping the Google client would point the next consent at
  // somebody else's application, and the secret is a credential.
  "/gmail/keys",
  // FWD · An address is a way for mail into Review: a token that could make
  // one would leave a door that outlives revoking it.
  "/forwarding/create",
  "/forwarding/remove",
  /*
   * OAUTH · The consent page and the token endpoint. A token that could
   * approve an AI app could hand out a fresh read token, with its own refresh
   * token, that outlives revoking the one that asked; and the OAuth endpoints
   * have nothing to give a bearer anyway — they take codes, not tokens.
   */
  "/oauth",
  // DPDP · Accepting the privacy notice, withdrawing consent and asking for
  // erasure are the person's own decisions, made in a browser.
  "/privacy/notice",
  "/settings/privacy",
];

/*
 * Compared segment by segment — the way the router matches — not as a string
 * prefix. The server collapses repeated slashes before this runs, but the rule
 * must not depend on that: "//tokens" and "/tokens/" are /tokens to the router,
 * and a string comparison said they were somewhere else (SECURITY-OPS-12).
 */
const FORBIDDEN_SEGMENTS = FORBIDDEN_PREFIXES.map(segmentsOf);

function segmentsOf(path: string): string[] {
  return path.split("/").filter((s) => s.length > 0);
}

export function tokenMayReach(path: string): boolean {
  const parts = segmentsOf(path);
  return !FORBIDDEN_SEGMENTS.some((p) => p.every((seg, i) => parts[i] === seg));
}

/*
 * SHA-256, not scrypt, on purpose. What is hashed here is never a person's
 * password: it is a token this server generated — 32 random bytes, for API
 * tokens and OAuth codes and refresh tokens alike — so there is nothing to
 * brute-force and a slow hash buys nothing. It must also be fast and
 * deterministic, because a request is authenticated by looking the hash up.
 * Code scanning reads the OAuth error paths as passwords; see docs/security.md.
 */
function hash(secret: string): string {
  // codeql[js/insufficient-password-hash]
  return createHash("sha256").update(secret).digest("hex");
}

export interface MintedToken {
  token: ApiToken;
  /** F30.4 · Shown once, at creation, and never again. */
  secret: string;
}

/** Ten years: longer than that is "never" with extra steps. */
export const MAX_TOKEN_DAYS = 3650;

export function mintToken(
  db: DB, actor: Actor,
  input: { name: string; scope: TokenScope; expiresInDays?: number | null },
): MintedToken {
  return transact(db, () => {
    const memberId = actor.memberId;
    if (!memberId) throw new Error("A token belongs to a member.");

    // The form offers 90 days, a year or never; anything else is a crafted
    // value, and each one used to fail in its own bad way: "Infinity" or a
    // twenty-digit number made an invalid date (a 500), "-5" minted a token
    // that had expired before its secret was shown, and "abc" became NaN —
    // falsy — so the least safe answer, *never expires*, won by accident.
    // Only null means never; a number must be whole days in a sane range.
    const days = input.expiresInDays ?? null;
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= MAX_TOKEN_DAYS)) {
      throw new Refusal(
        `A token expires after a whole number of days, from 1 to ${MAX_TOKEN_DAYS} — or never.`,
      );
    }

    const secret = `bgt_${randomBytes(32).toString("base64url")}`;
    const id = newId();
    const expiresAt = days !== null ? addDays(todayIST(), days) : null;

    execute(
      db,
      `INSERT INTO api_tokens (id,member_id,name,token_hash,scope,created_at,expires_at)
       VALUES (?,?,?,?,?,?,?)`,
      id, memberId, input.name, hash(secret), input.scope, nowIST(), expiresAt,
    );

    appendEvent(db, actor, {
      entity: "api-token", entityId: id, action: "create",
      // Deliberately not the secret, and not the hash: an event log is read by
      // people, and R37 keeps it forever.
      after: { name: input.name, scope: input.scope, expiresAt },
      summary:
        `Created the API token "${input.name}" (${input.scope})` +
        (expiresAt ? `, expiring ${formatDate(expiresAt)}` : ""),
    });

    return { token: getToken(db, id)!, secret };
  });
}

export function getToken(db: DB, id: string): ApiToken | null {
  return queryOne<ApiToken>(db, `SELECT * FROM api_tokens WHERE id = ?`, id);
}

/**
 * F30.3 · Listable with created date, last-used date and scope.
 *
 * The tokens minted by hand. An AI app's access tokens are listed as the
 * connection that minted them instead (listConnections in oauth.ts): one
 * expires every hour and is replaced, and a row per hour would bury the
 * tokens a member actually made.
 */
export function listTokens(db: DB, memberId: string): ApiToken[] {
  return queryAll<ApiToken>(
    db,
    `SELECT * FROM api_tokens WHERE member_id = ? AND revoked_at IS NULL
        AND oauth_grant_id IS NULL
      ORDER BY created_at DESC`,
    memberId,
  );
}

export function revokeToken(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const token = getToken(db, id);
    if (!token || token.member_id !== actor.memberId) {
      // A member may only revoke their own. Saying which of the two it was
      // would leak whether the id exists.
      throw new Missing("That token does not exist.");
    }
    execute(db, `UPDATE api_tokens SET revoked_at = ? WHERE id = ?`, nowIST(), id);
    /*
     * OAUTH · An AI app's token is revoked with its connection. Revoking the
     * access token alone would last until the app's next refresh, an hour at
     * most, and then it would quietly have a new one.
     */
    if (token.oauth_grant_id) {
      revokeGrantCredentials(db, token.oauth_grant_id);
    }
    appendEvent(db, actor, {
      entity: "api-token", entityId: id, action: "revoke",
      summary: `Revoked the API token "${token.name}"`,
    });
  });
}

/**
 * OAUTH · End a connection: the grant, every refresh token it holds, and every
 * access token it minted. No event — each caller says in its own words why.
 */
export function revokeGrantCredentials(db: DB, grantId: string): void {
  const now = nowIST();
  execute(db, `UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now, grantId);
  execute(db, `UPDATE oauth_refresh_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL`, now, grantId);
  execute(db, `UPDATE api_tokens SET revoked_at = ? WHERE oauth_grant_id = ? AND revoked_at IS NULL`, now, grantId);
}

/** OAUTH · How long an AI app's access token lasts. It refreshes before then. */
export const OAUTH_ACCESS_TOKEN_SECONDS = 3600;

/**
 * OAUTH · The access token an AI app's connection is given: an ordinary
 * read-only API token, an hour long, named after the app.
 *
 * Not mintToken: that one logs an event per token, and this one is minted on
 * every refresh — the event that matters is the member's approval, which
 * oauth.ts records once. Read, unless the member ticked "allow changes" on the
 * consent page and the deployment allows them (AIW); either way it is an AI
 * token (for_ai): it writes only through /mcp, and reads /mcp and the REST
 * read routes (see isAiToken).
 */
export function mintOAuthAccessToken(
  db: DB,
  input: { memberId: string; name: string; clientId: string; grantId: string; redact: boolean; scope?: TokenScope },
  now: Date = new Date(),
): MintedToken {
  const secret = `bgt_${randomBytes(32).toString("base64url")}`;
  const id = newId();
  const expiresAt = nowIST(new Date(now.getTime() + OAUTH_ACCESS_TOKEN_SECONDS * 1000));
  execute(
    db,
    `INSERT INTO api_tokens
       (id,member_id,name,token_hash,scope,created_at,expires_at,oauth_client_id,oauth_grant_id,redact,for_ai)
     VALUES (?,?,?,?,?,?,?,?,?,?,1)`,
    id, input.memberId, input.name, hash(secret), input.scope ?? "read", nowIST(now), expiresAt,
    input.clientId, input.grantId, input.redact ? 1 : 0,
  );
  return { token: getToken(db, id)!, secret };
}

export interface TokenAuth {
  token: ApiToken;
  scope: TokenScope;
}

/**
 * Authenticate a bearer token.
 *
 * The lookup is by hash, so a timing difference cannot distinguish a valid
 * prefix from an invalid one, and the final comparison is constant-time
 * anyway. Revoked and expired tokens are indistinguishable from wrong ones.
 */
export function authenticateToken(
  db: DB, header: string | undefined, today: IsoDate = todayIST(), now: string = nowIST(),
): TokenAuth | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  if (!match) return null;

  const digest = hash(match[1]!);
  const row = queryOne<ApiToken & { token_hash: string }>(
    db, `SELECT * FROM api_tokens WHERE token_hash = ?`, digest,
  );
  if (!row) return null;

  const a = Buffer.from(row.token_hash, "hex");
  const b = Buffer.from(digest, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  if (row.revoked_at) return null;
  // A hand-minted token expires at the end of a date; an AI app's at a moment.
  // The two shapes are compared each against its own kind of now.
  if (row.expires_at) {
    const expired = row.expires_at.length > 10 ? row.expires_at <= now : row.expires_at < today;
    if (expired) return null;
  }

  // F30.3 · Last-used, which is how a household spots a token they forgot
  // about. Written on every request; it is one indexed update.
  execute(db, `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, nowIST(), row.id);
  // OAUTH · And on the connection, which is what Settings lists for an AI app.
  if (row.oauth_grant_id) {
    execute(db, `UPDATE oauth_grants SET last_used_at = ? WHERE id = ?`, nowIST(), row.oauth_grant_id);
  }

  return { token: row, scope: row.scope };
}

// ---------------------------------------------------------------------------
// F30.7 · Rate limiting, independent of sessions
// ---------------------------------------------------------------------------

/**
 * A fixed window per token.
 *
 * In memory rather than in the database: a rate limiter that writes a row per
 * request is a rate limiter that makes the problem worse. The deployment is one
 * process on one box (Q8), so there is nothing to share it with.
 */
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 120;
const buckets = new Map<string, { count: number; resetAt: number }>();

export interface RateLimit {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkTokenRateLimit(tokenId: string, now = Date.now()): RateLimit {
  const bucket = buckets.get(tokenId);

  if (!bucket || now >= bucket.resetAt) {
    buckets.set(tokenId, { count: 1, resetAt: now + WINDOW_MS });
    return { allowed: true, remaining: MAX_PER_WINDOW - 1, retryAfterSeconds: 0 };
  }

  bucket.count++;
  const remaining = Math.max(0, MAX_PER_WINDOW - bucket.count);
  return {
    allowed: bucket.count <= MAX_PER_WINDOW,
    remaining,
    retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
  };
}

/** For tests, and for a process that has been running long enough to leak. */
export function resetTokenRateLimits(): void {
  buckets.clear();
}
