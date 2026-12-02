/**
 * DPDP · The hosted switch, the consent record and the security log.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryValue, type DB } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";
import { loadConfig, InvalidConfiguration } from "../config.ts";
import { hostedPrivacy, MIN_SECURITY_LOG_DAYS, DEFAULT_GRIEVANCE } from "./settings.ts";
import {
  acceptNotice, hasAcceptedNotice, giveConsent, withdrawConsent, liveConsents, closeEndedAiConsents, NOTICE_VERSION,
} from "./consent.ts";
import { securityLog, noSecurityLog, listSecurityLog, pruneSecurityLog } from "./security-log.ts";

function db(): DB {
  const d = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(d);
  execute(d, `INSERT INTO members (id,email,name,created_at) VALUES ('m','m@example.com','Ravi',?)`, nowIST());
  return d;
}

describe("DPDP · which instances are hosted", () => {
  test("self-hosted is off unless the operator opts in", () => {
    assert.equal(hostedPrivacy({}, { plan: "selfhost", demoMode: false }), null);
    assert.notEqual(hostedPrivacy({ HOSTED: "true" }, { plan: "selfhost", demoMode: false }), null);
  });

  test("a hosted plan is on by itself, and HOSTED=false turns it off", () => {
    for (const plan of ["solo", "household", "power"]) {
      assert.notEqual(hostedPrivacy({}, { plan, demoMode: false }), null, plan);
    }
    assert.equal(hostedPrivacy({ HOSTED: "false" }, { plan: "power", demoMode: false }), null);
  });

  test("the demo never is, and asking for both is refused", () => {
    assert.equal(hostedPrivacy({}, { plan: "selfhost", demoMode: true }), null);
    assert.throws(() => hostedPrivacy({ HOSTED: "1" }, { plan: "selfhost", demoMode: true }), /DEMO_MODE/);
  });

  test("defaults: the published grievance address and one year of logs", () => {
    const h = hostedPrivacy({}, { plan: "solo", demoMode: false })!;
    assert.deepEqual(h.grievance, DEFAULT_GRIEVANCE);
    assert.equal(h.securityLogDays, MIN_SECURITY_LOG_DAYS);
  });

  test("the grievance contact and retention are configurable, never below a year", () => {
    const h = hostedPrivacy(
      { GRIEVANCE_NAME: "Asha, Grievance Officer", GRIEVANCE_EMAIL: "grievance@example.in", SECURITY_LOG_DAYS: "730" },
      { plan: "solo", demoMode: false },
    )!;
    assert.deepEqual(h.grievance, { name: "Asha, Grievance Officer", email: "grievance@example.in" });
    assert.equal(h.securityLogDays, 730);
    assert.throws(() => hostedPrivacy({ SECURITY_LOG_DAYS: "90" }, { plan: "solo", demoMode: false }), /365/);
    assert.throws(() => hostedPrivacy({ GRIEVANCE_EMAIL: "nobody" }, { plan: "solo", demoMode: false }), /email/);
    assert.throws(() => hostedPrivacy({ HOSTED: "maybe" }, { plan: "solo", demoMode: false }), /true or false/);
  });

  test("loadConfig carries it, and a bad value stops the process", () => {
    assert.equal(loadConfig({ NODE_ENV: "test" }).hosted, null);
    assert.notEqual(loadConfig({ NODE_ENV: "test", PLAN: "household" }).hosted, null);
    assert.throws(() => loadConfig({ NODE_ENV: "test", HOSTED: "yes please" }), InvalidConfiguration);
  });
});

describe("DPDP · the consent record", () => {
  test("the notice is accepted once per version", () => {
    const d = db();
    assert.equal(hasAcceptedNotice(d, "m"), false);
    assert.equal(acceptNotice(d, "m"), true);
    assert.equal(acceptNotice(d, "m"), false, "accepting again adds nothing");
    assert.equal(hasAcceptedNotice(d, "m"), true);
    assert.equal(hasAcceptedNotice(d, "m", `${NOTICE_VERSION}-next`), false, "a new version asks again");
  });

  test("a purpose consent is withdrawn, never deleted", () => {
    const d = db();
    giveConsent(d, "m", "gmail");
    giveConsent(d, "m", "ai", "grant-1");
    giveConsent(d, "m", "ai", "grant-2");
    assert.equal(withdrawConsent(d, "m", "ai", "grant-1"), 1);
    assert.equal(withdrawConsent(d, "m", "ai", "grant-1"), 0, "nothing left to withdraw");
    assert.deepEqual(liveConsents(d, "m").map((c) => c.ref ?? c.purpose).sort(), ["gmail", "grant-2"]);
    assert.equal(queryValue<number>(d, `SELECT COUNT(*) FROM privacy_consents`), 3, "the withdrawn row stays as history");
  });

  test("an AI consent whose connection ended some other way is closed", () => {
    const d = db();
    execute(d, `INSERT INTO api_tokens (id,member_id,name,token_hash,scope,created_at,expires_at)
                VALUES ('t-live','m','Claude','h1','read',?, '2999-01-01'),
                       ('t-old','m','Old','h2','read',?, '2000-01-01')`, nowIST(), nowIST());
    giveConsent(d, "m", "ai", "t-live");
    giveConsent(d, "m", "ai", "t-old");
    const ended = closeEndedAiConsents(d);
    assert.deepEqual(ended.map((e) => e.ref), ["t-old"]);
    assert.deepEqual(liveConsents(d, "m").map((c) => c.ref), ["t-live"]);
  });
});

describe("DPDP · the security log", () => {
  test("records what it is told, and the self-hosted stand-in records nothing", () => {
    const d = db();
    securityLog(d).record("sign-in", { memberId: "m", detail: "/auth/password", ip: "10.0.0.9" });
    noSecurityLog.record("sign-in", { memberId: "m" });
    const rows = listSecurityLog(d);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.ip_hint, "10.0.0.9");
  });

  test("rows past retention are pruned, the rest kept", () => {
    const d = db();
    const now = new Date("2028-01-01T00:00:00Z");
    securityLog(d, () => new Date("2026-11-01T00:00:00Z")).record("sign-in", { memberId: "m" });
    securityLog(d, () => new Date("2027-06-01T00:00:00Z")).record("export", { memberId: "m" });
    assert.equal(pruneSecurityLog(d, 365, now), 1);
    assert.deepEqual(listSecurityLog(d).map((r) => r.kind), ["export"]);
  });
});
