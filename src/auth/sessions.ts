/**
 * R38 · Members, sessions and impersonation.
 *
 * The allow-list is enforced on **every request**, not only at login (R38.16):
 * a member removed at 10:00 must not still be using the app at 10:05 because
 * their cookie is still valid.
 */

import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST, addDays } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { dropMemberGmail, type GmailConnection } from "../gmail/connection.ts";

export interface Member {
  id: string;
  email: string;
  name: string;
  google_sub: string | null;
  avatar_url: string | null;
  theme: "light" | "dark" | "system";
  allowed: number;
  created_at: string;
  last_seen_at: string | null;
  removed_at: string | null;
  /**
   * FAMILY-2 · 'viewer' reads net worth, holdings and the family handbook and
   * changes nothing. Absent on a row built by hand in a test: a member.
   */
  role?: MemberRole;
}

export type MemberRole = "member" | "viewer";

/** FAMILY-2 · A view-only member: refused every change, shown only the wealth screens. */
export function isViewOnly(member: Pick<Member, "role"> | null | undefined): boolean {
  return member?.role === "viewer";
}

export interface Session {
  id: string;
  member_id: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  user_agent: string | null;
  ip_hint: string | null;
  revoked_at: string | null;
  impersonating_member_id: string | null;
  impersonation_writes: number;
  impersonation_expires_at: string | null;
}

/** Everything a request handler needs to know about who is asking. */
export interface AuthContext {
  session: Session;
  /** The real person at the keyboard. */
  member: Member;
  /** Who the app is being viewed as — the same as `member` unless impersonating. */
  viewingAs: Member;
  impersonating: boolean;
  /** R38.10: impersonation is read-only unless explicitly toggled. */
  canWrite: boolean;
}

export const SESSION_COOKIE = "pathayam_session";

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export function listMembers(db: DB, opts: { includeRemoved?: boolean } = {}): Member[] {
  return queryAll<Member>(
    db,
    `SELECT * FROM members ${opts.includeRemoved ? "" : "WHERE removed_at IS NULL"} ORDER BY name`,
  );
}

export function getMember(db: DB, id: string): Member | null {
  return queryOne<Member>(db, `SELECT * FROM members WHERE id = ?`, id);
}

export function findMemberByEmail(db: DB, email: string): Member | null {
  return queryOne<Member>(db, `SELECT * FROM members WHERE email = ? COLLATE NOCASE`, email.trim());
}

export function memberCount(db: DB): number {
  return queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM members WHERE removed_at IS NULL`)?.n ?? 0;
}

/** F1.2: any existing member may edit the allow-list. All members are peers (P5). */
export function inviteMember(
  db: DB, actor: Actor,
  /** FAMILY-2 · role applies to somebody new; asking for a member already in changes nothing. */
  input: { email: string; name?: string; role?: MemberRole },
  /** PLAN-1 · MAX_MEMBERS. Null, or absent, is no limit. */
  opts: { maxMembers?: number | null } = {},
): Member {
  return transact(db, () => {
    /*
     * Adding somebody new, or adding back somebody removed, both make one more
     * member who can sign in, so both count. Asking for a member already in is
     * not an addition and is answered as before. A household already over the
     * limit (a plan changed under it) keeps everyone; it just cannot add.
     */
    const atLimit = (): void => {
      const max = opts.maxMembers ?? null;
      if (max !== null && memberCount(db) >= max) {
        throw new Refusal(
          max === 1
            ? "This instance is for one person, so nobody else can be added."
            : `This instance allows ${max} members, and the household has ${memberCount(db)}. Remove somebody first.`,
        );
      }
    };
    const email = input.email.trim().toLowerCase();
    // Somebody has to be able to sign in with it: "   " and "priya" became
    // members with an address no sign-in could ever match.
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
      throw new Refusal(`"${input.email.trim()}" is not an email address.`);
    }
    /*
     * SEC-N2 (td 03-12) · An erased member's placeholder address
     * (privacy/erasure.ts) is nobody's. "Inviting" it would bring the erased
     * row back as a member who can never sign in, taking a seat.
     */
    if (email.endsWith("@erased.invalid")) {
      throw new Refusal("That address belongs to an erased member, and cannot be invited.");
    }
    const existing = findMemberByEmail(db, email);
    if (existing) {
      if (existing.removed_at) {
        atLimit();
        execute(db, `UPDATE members SET removed_at = NULL, allowed = 1 WHERE id = ?`, existing.id);
        appendEvent(db, actor, {
          entity: "member", entityId: existing.id, action: "reinstate", before: existing,
          after: getMember(db, existing.id),
          summary: `Reinstated ${existing.name}`,
        });
        /*
         * td 06-12d (UI-1) · What the form asked them to be able to do. Added
         * back as "View only", a former full member used to return with full
         * access. With no role named (an older form, a script) they keep theirs.
         */
        if (input.role && input.role !== (existing.role ?? "member")) {
          return setMemberRole(db, actor, existing.id, input.role);
        }
        return getMember(db, existing.id)!;
      }
      return existing;
    }

    /*
     * FAMILY-2 · A viewer counts towards MAX_MEMBERS like anybody else: it is
     * one more person who can sign in and read the household's figures, and a
     * plan's limit is on people, not on what they may do.
     */
    atLimit();
    const role = input.role ?? "member";
    if (role !== "member" && role !== "viewer") throw new Refusal("Choose what they may do.");
    const id = newId();
    execute(
      db,
      `INSERT INTO members (id,email,name,created_at,role) VALUES (?,?,?,?,?)`,
      id, email, tidyMemberName(input.name) ?? email.split("@")[0]!, nowIST(), role,
    );
    const member = getMember(db, id)!;
    appendEvent(db, actor, {
      entity: "member", entityId: id, action: "invite", after: member,
      summary: role === "viewer" ? `Added ${email} to the household, view only` : `Added ${email} to the household`,
    });
    return member;
  });
}

/**
 * OPS-3 · Removal and demotion delete the member's Gmail connection. The
 * caller hears which one, so it can ask Google to forget the grant: a network
 * call, best-effort, and so never made from in here.
 */
export interface MemberGmailHook {
  gmailDropped?: (connection: GmailConnection) => void;
}

/** FAMILY-2 · Members who can change things: the ones a household cannot run out of. */
export function fullMemberCount(db: DB): number {
  return queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM members WHERE removed_at IS NULL AND role = 'member'`,
  )?.n ?? 0;
}

/**
 * FAMILY-2 · Make a member view-only, or give a viewer back the right to
 * change things.
 *
 * Becoming a viewer ends the ways in that act for them without a browser: API
 * tokens, AI connections and their forwarding address all write (or read
 * transactions, which a viewer is not shown). Their sessions stay, now read-only.
 */
export function setMemberRole(
  db: DB, actor: Actor, id: string, role: MemberRole, opts: MemberGmailHook = {},
): Member {
  return transact(db, () => {
    if (role !== "member" && role !== "viewer") throw new Refusal("Choose what they may do.");
    const before = getMember(db, id);
    if (!before || before.removed_at) throw new Missing("That member does not exist.");
    if ((before.role ?? "member") === role) return before;
    if (role === "viewer" && fullMemberCount(db) <= 1) {
      throw new Refusal("Somebody has to be able to change things. Make another member a full member first.");
    }
    execute(db, `UPDATE members SET role = ? WHERE id = ?`, role, id);
    if (role === "viewer") {
      const now = nowIST();
      execute(db, `UPDATE api_tokens SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`, now, id);
      execute(db, `UPDATE oauth_refresh_tokens SET revoked_at = ?
                    WHERE revoked_at IS NULL
                      AND grant_id IN (SELECT id FROM oauth_grants WHERE member_id = ?)`, now, id);
      execute(db, `UPDATE oauth_grants SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`, now, id);
      execute(db, `DELETE FROM forwarding_addresses WHERE member_id = ?`, id);
      // OPS-3 · And their mailbox: a viewer is refused every Gmail route, so the
      // stored access could only wait in the file and its backups.
      const gmail = dropMemberGmail(db, actor, before);
      if (gmail) opts.gmailDropped?.(gmail);
      // Impersonation started by them ends: viewing as somebody is a member's tool.
      execute(db, `UPDATE sessions SET impersonating_member_id = NULL, impersonation_writes = 0,
                                       impersonation_expires_at = NULL
                    WHERE member_id = ? AND impersonating_member_id IS NOT NULL`, id);
    }
    const after = getMember(db, id)!;
    appendEvent(db, actor, {
      entity: "member", entityId: id, action: "role", before, after,
      summary: role === "viewer" ? `Made ${before.name} view only` : `Let ${before.name} change things again`,
    });
    return after;
  });
}

/** F1.6: removable, but every historical attribution is retained. */
export function removeMember(db: DB, actor: Actor, id: string, opts: MemberGmailHook = {}): void {
  transact(db, () => {
    const before = getMember(db, id);
    if (!before) throw new Missing("That member does not exist.");
    if (memberCount(db) <= 1) {
      throw new Refusal("You cannot remove the last member — nobody would be able to sign in.");
    }
    if ((before.role ?? "member") === "member" && fullMemberCount(db) <= 1) {
      throw new Refusal(
        "This is the only member who can change things. Let a view-only member change things first, " +
        "or the household could only be looked at.",
      );
    }
    execute(db, `UPDATE members SET removed_at = ?, allowed = 0 WHERE id = ?`, nowIST(), id);
    execute(db, `UPDATE sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`, nowIST(), id);
    /*
     * Their API tokens end with their access too. The request path already
     * refused a removed member's token, but only by reading the allow-list —
     * so reinstating them brought every token they had minted back to life,
     * scripts and all, though their sessions stayed signed out. Reinstating
     * restores a member, not the credentials they held before.
     */
    execute(db, `UPDATE api_tokens SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`, nowIST(), id);
    /*
     * OAUTH · And the AI apps they connected: an access token is one of the
     * rows above, but the connection's refresh token would have minted a new
     * one an hour later, and that must not come back with a reinstatement.
     */
    execute(db, `UPDATE oauth_refresh_tokens SET revoked_at = ?
                  WHERE revoked_at IS NULL
                    AND grant_id IN (SELECT id FROM oauth_grants WHERE member_id = ?)`, nowIST(), id);
    execute(db, `UPDATE oauth_grants SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`, nowIST(), id);
    /*
     * And their password, for the same reason. Sign-in already refused it
     * while they were removed, but only by reading the allow-list — so adding
     * the address back reopened the old password, known to whoever learned it
     * in the meantime, and nobody re-adding them was told. The row holds
     * nothing but the hash and its lockout counters (there is no separate
     * reset state), so deleting it is the whole credential and nothing else.
     */
    execute(db, `DELETE FROM member_passwords WHERE member_id = ?`, id);
    /*
     * And any password link made for them and not yet used. Removal is the
     * end of every way in; a link made last week and still sitting in a chat
     * must not come back to life when somebody adds the address back.
     */
    execute(db, `DELETE FROM password_setup_links WHERE member_id = ? AND used_at IS NULL`, id);
    /*
     * MAIL-6 · And their forwarding address, the one way in that needs no
     * sign-in: mail forwarded to it kept landing in Review under their name.
     * Reinstated, they make a new one.
     */
    execute(db, `DELETE FROM forwarding_addresses WHERE member_id = ?`, id);
    /*
     * OPS-3 · And the mailbox they connected, with their own Google keys. The
     * refresh token reads their mail, not the household's, and nothing here
     * could use it again; left in place it sat in the database and every
     * backup of it. Reinstated, they connect again.
     */
    const gmail = dropMemberGmail(db, actor, before);
    if (gmail) opts.gmailDropped?.(gmail);
    appendEvent(db, actor, {
      entity: "member", entityId: id, action: "remove", before, after: getMember(db, id),
      summary: `Removed ${before.name} from the household`,
    });
  });
}

/** The longest name a member may be given: a full name with room, not a paragraph. */
export const MEMBER_NAME_MAX = 80;

/** A member's name as typed, tidied; null when nothing usable was typed. */
export function tidyMemberName(typed: string | null | undefined): string | null {
  const name = (typed ?? "").replace(/\s+/g, " ").trim();
  if (name === "") return null;
  if (name.length > MEMBER_NAME_MAX) {
    throw new Refusal(`A name can be at most ${MEMBER_NAME_MAX} characters.`);
  }
  return name;
}

/**
 * td 06-12 (UI-8) · Whether a member is still called by the front of their
 * address, exactly as an invite with no name leaves them. Exactly: "Priya"
 * typed for priya@example.com is a name somebody chose.
 */
export function namedAfterAddress(member: Pick<Member, "name" | "email">): boolean {
  return member.name === member.email.split("@")[0];
}

/**
 * td 06-12 (UI-8) · Call a member something else.
 *
 * Somebody added by address alone was "arun" on every screen, for good: no
 * form anywhere changed a member's name. A personal budget still called by
 * the old name is renamed with them, as erasure does; one that was given a
 * name of its own is left alone.
 */
export function setMemberName(db: DB, actor: Actor, memberId: string, typed: string): Member {
  return transact(db, () => {
    const before = getMember(db, memberId);
    if (!before) throw new Missing("That member does not exist.");
    const name = tidyMemberName(typed);
    if (name === null) throw new Refusal("Type a name.");
    if (name === before.name) return before;
    execute(db, `UPDATE members SET name = ? WHERE id = ?`, name, memberId);
    execute(db, `UPDATE budgets SET name = ? WHERE member_id = ? AND name = ?`, name, memberId, before.name);
    appendEvent(db, actor, {
      entity: "member", entityId: memberId, action: "rename",
      before: { name: before.name }, after: { name },
      summary: `${before.name} is now called ${name}`,
    });
    return getMember(db, memberId)!;
  });
}

export function setTheme(db: DB, actor: Actor, memberId: string, theme: Member["theme"]): void {
  transact(db, () => {
    const before = getMember(db, memberId);
    if (!before) throw new Missing("That member does not exist.");
    execute(db, `UPDATE members SET theme = ? WHERE id = ?`, theme, memberId);
    appendEvent(db, actor, {
      entity: "member", entityId: memberId, action: "set-theme",
      before: { theme: before.theme }, after: { theme },
      summary: `Switched to the ${theme} theme`,
    });
  });
}

// ---------------------------------------------------------------------------
// Sessions — R38.13 to R38.16
// ---------------------------------------------------------------------------

/**
 * The cookie carries a random token; only its hash is stored. A stolen
 * database therefore does not hand over live sessions — which matters more
 * here than usual, since with no data on the device the session *is* the key
 * (R38.15).
 */
export function createSession(
  db: DB,
  memberId: string,
  opts: { userAgent?: string | null; ipHint?: string | null; days: number },
): { session: Session; token: string } {
  const token = randomBytes(32).toString("base64url");
  const id = hashToken(token);
  const now = nowIST();

  execute(
    db,
    `INSERT INTO sessions (id,member_id,created_at,last_seen_at,expires_at,user_agent,ip_hint)
     VALUES (?,?,?,?,?,?,?)`,
    id, memberId, now, now, addDays(todayIST(), opts.days),
    opts.userAgent?.slice(0, 200) ?? null,
    opts.ipHint ?? null,
  );
  execute(db, `UPDATE members SET last_seen_at = ? WHERE id = ?`, now, memberId);

  return { session: queryOne<Session>(db, `SELECT * FROM sessions WHERE id = ?`, id)!, token };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Resolve a cookie to an authenticated context, or null.
 *
 * Re-checks the allow-list every time (R38.16) and expires an impersonation
 * that has run past its window (R38.11).
 */
export function authenticate(db: DB, token: string | null, today = todayIST()): AuthContext | null {
  if (!token) return null;

  const session = queryOne<Session>(db, `SELECT * FROM sessions WHERE id = ?`, hashToken(token));
  if (!session || session.revoked_at) return null;
  if (session.expires_at < today) return null;

  const member = getMember(db, session.member_id);
  // The allow-list is authority on every request, not just at sign-in.
  if (!member || member.removed_at || !member.allowed) return null;

  let viewingAs = member;
  let impersonating = false;
  let canWrite = true;

  if (session.impersonating_member_id) {
    const expired =
      !session.impersonation_expires_at || session.impersonation_expires_at < nowIST();
    if (expired) {
      clearImpersonation(db, session.id);
    } else {
      const target = getMember(db, session.impersonating_member_id);
      if (target && !target.removed_at) {
        viewingAs = target;
        impersonating = true;
        // R38.10: read-only by default; writes need the in-session toggle.
        canWrite = session.impersonation_writes === 1;
      } else {
        clearImpersonation(db, session.id);
      }
    }
  }

  // FAMILY-2 · A view-only member never writes, and nor does anybody viewing as one.
  if (isViewOnly(member) || isViewOnly(viewingAs)) canWrite = false;

  execute(db, `UPDATE sessions SET last_seen_at = ? WHERE id = ?`, nowIST(), session.id);

  return {
    session: queryOne<Session>(db, `SELECT * FROM sessions WHERE id = ?`, session.id)!,
    member,
    viewingAs,
    impersonating,
    canWrite,
  };
}

/**
 * F1.7 / R38.14: listable and revocable per device. Only sessions that would
 * still sign in: an expired one is not a device any more, even before the
 * nightly prune removes it (same cut-off as authenticate).
 */
export function listSessions(db: DB, memberId: string, today = todayIST()): Session[] {
  return queryAll<Session>(
    db,
    `SELECT * FROM sessions
      WHERE member_id = ? AND revoked_at IS NULL AND expires_at >= ?
      ORDER BY last_seen_at DESC`,
    memberId, today,
  );
}

export function revokeSession(db: DB, actor: Actor, sessionId: string): void {
  transact(db, () => {
    execute(db, `UPDATE sessions SET revoked_at = ? WHERE id = ?`, nowIST(), sessionId);
    appendEvent(db, actor, {
      entity: "session", entityId: sessionId, action: "revoke",
      summary: `Signed out a device`,
    });
  });
}

export function revokeAllSessions(
  db: DB, actor: Actor, memberId: string,
  /** Keep this one signed in — the device the request came from. */
  opts: { except?: string } = {},
): void {
  transact(db, () => {
    execute(
      db,
      `UPDATE sessions SET revoked_at = ?
        WHERE member_id = ? AND revoked_at IS NULL AND id IS NOT ?`,
      nowIST(), memberId, opts.except ?? null,
    );
    appendEvent(db, actor, {
      entity: "session", entityId: memberId, action: "revoke-all",
      summary: opts.except ? `Signed out every other device` : `Signed out every device`,
    });
  });
}

/** R35.5: expiry must leave nothing recoverable — there is nothing on the device to leave. */
export function pruneExpiredSessions(db: DB, today = todayIST()): number {
  return execute(db, `DELETE FROM sessions WHERE expires_at < ?`, addDays(today, -1));
}

// ---------------------------------------------------------------------------
// Impersonation — R38.6 to R38.12
// ---------------------------------------------------------------------------

export const IMPERSONATION_MINUTES = 30; // R38.11

export function startImpersonation(
  db: DB, actor: Actor, sessionId: string, targetMemberId: string,
): void {
  transact(db, () => {
    const target = getMember(db, targetMemberId);
    if (!target || target.removed_at) throw new Missing("That member does not exist.");

    // Built through nowIST so it is comparable with the timestamps this app
    // stores. A bare toISOString relabelled "+05:30" would be 5½ hours adrift
    // and the impersonation would lapse the instant it started.
    const expires = nowIST(new Date(Date.now() + IMPERSONATION_MINUTES * 60_000));
    execute(
      db,
      `UPDATE sessions SET impersonating_member_id = ?, impersonation_writes = 0,
              impersonation_expires_at = ? WHERE id = ?`,
      targetMemberId,
      expires,
      sessionId,
    );
    // R38.8: entering and leaving are both events.
    appendEvent(db, actor, {
      entity: "impersonation", entityId: sessionId, action: "start",
      after: { target: target.id },
      summary: `Started viewing as ${target.name} (read only)`,
    });
  });
}

export function setImpersonationWrites(db: DB, actor: Actor, sessionId: string, allow: boolean): void {
  transact(db, () => {
    execute(db, `UPDATE sessions SET impersonation_writes = ? WHERE id = ?`, allow ? 1 : 0, sessionId);
    appendEvent(db, actor, {
      entity: "impersonation", entityId: sessionId, action: allow ? "enable-writes" : "disable-writes",
      summary: allow
        ? `Enabled writes while viewing as another member`
        : `Returned to read-only while viewing as another member`,
    });
  });
}

export function stopImpersonation(db: DB, actor: Actor, sessionId: string): void {
  transact(db, () => {
    clearImpersonation(db, sessionId);
    appendEvent(db, actor, {
      entity: "impersonation", entityId: sessionId, action: "stop",
      summary: `Stopped viewing as another member`,
    });
  });
}

function clearImpersonation(db: DB, sessionId: string): void {
  execute(
    db,
    `UPDATE sessions SET impersonating_member_id = NULL, impersonation_writes = 0,
            impersonation_expires_at = NULL WHERE id = ?`,
    sessionId,
  );
}

/**
 * Build the Actor for a request. R38.9: a write made while impersonating
 * records **both** identities, so the audit trail never loses who actually
 * did it.
 */
export function actorFor(auth: AuthContext, source: Actor["source"] = "ui", idempotencyKey?: string | null): Actor {
  return {
    memberId: auth.viewingAs.id,
    realMemberId: auth.impersonating ? auth.member.id : null,
    source,
    idempotencyKey: idempotencyKey && !RESERVED_KEY.test(idempotencyKey) ? idempotencyKey : null,
  };
}

/*
 * WEB-81 · The keys the server gives an AI connection's changes (src/ai/writes.ts:
 * "ai:<connection>:<day>", and "ai-suggestion:<id>"), which "Undo this AI's
 * changes today" reverses as one group. Every route passes the request's
 * Idempotency-Key header through here, so another member who sent one of
 * those as the header put their own change into somebody else's AI group:
 * their ₹7,777 assignment was then undone by "Undid 1 change Ravi AI made
 * today". A request does not get to choose a key from that namespace.
 */
const RESERVED_KEY = /^ai(?:-suggestion)?:/;

// ---------------------------------------------------------------------------
// R38.16 · Rate limiting
// ---------------------------------------------------------------------------

export function recordAuthAttempt(db: DB, source: string, outcome: string, detail?: string): void {
  execute(
    db, `INSERT INTO auth_attempts (source, at, outcome, detail) VALUES (?,?,?,?)`,
    source, nowIST(), outcome, detail ?? null,
  );
}

export function isRateLimited(db: DB, source: string, limit = 10, windowMinutes = 15): boolean {
  const since = nowIST(new Date(Date.now() - windowMinutes * 60_000));
  const row = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM auth_attempts WHERE source = ? AND at >= ? AND outcome != 'success'`,
    source, since,
  );
  return (row?.n ?? 0) >= limit;
}

export function pruneAuthAttempts(db: DB): number {
  const cutoff = addDays(todayIST(), -7);
  return execute(db, `DELETE FROM auth_attempts WHERE at < ?`, cutoff);
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key) out[key] = decodeCookieValue(part.slice(index + 1).trim());
  }
  return out;
}

/*
 * The Cookie header carries every cookie for this host, not just ours — and
 * cookies are not port-scoped, so on a homelab or localhost a sibling app's
 * cookies arrive here too. One of them holding a stray "%" made
 * decodeURIComponent throw, and because this runs on every request, every
 * route answered 500 for that browser, sign-in page included, each one written
 * to request_failures (SECURITY-OPS-14). A value that is not valid
 * percent-encoding is kept as sent: it is somebody else's cookie, or a session
 * token that will simply not authenticate.
 */
function decodeCookieValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function sessionCookie(token: string, opts: { secure: boolean; days: number }): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly", // R38.13 — unreadable by scripts
    "SameSite=Lax",
    opts.secure ? "Secure" : "",
    `Max-Age=${opts.days * 86_400}`,
  ]
    .filter(Boolean)
    .join("; ");
}

export function clearedSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    secure ? "Secure" : "",
    "Max-Age=0",
  ]
    .filter(Boolean)
    .join("; ");
}

/** Constant-time comparison, for CSRF-style tokens. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * TD3 nit · Settings → Your devices showed the raw user-agent ("Mozilla/5.0
 * (Linux; Android 14; …) AppleWebKit/537.36 …"). A person recognises a
 * device by browser and system, so that is what is shown. Order matters:
 * Edge and Opera carry "Chrome", Chrome carries "Safari", and iOS browsers
 * carry "Mac OS X".
 */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const ua = userAgent;
  const browser =
    /Edg(e|A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : null;
  const system =
    /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? "Android"
    : /Windows/.test(ua) ? "Windows"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Mac OS X|Macintosh/.test(ua) ? "Mac"
    : /Linux/.test(ua) ? "Linux"
    : null;
  if (browser && system) return `${browser} on ${system}`;
  if (browser || system) return (browser ?? system)!;
  // Not a browser we know (a script, an API client): its own name, cut short.
  return ua.length > 40 ? `${ua.slice(0, 40)}…` : ua;
}
