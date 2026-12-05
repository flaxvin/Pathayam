/**
 * TD3-3 · On an instance Flaxvin Technologies runs for a household (HOSTED),
 * Settings said the statement identity and the Gmail access are "stored on
 * your own server" and told the member to set SECRETS_KEY with openssl and
 * restart — while the same instance's privacy notice says Flaxvin runs it.
 * Settings now says who runs the server, and on a hosted instance replaces the
 * operator's SECRETS_KEY steps with whom to ask. A self-hosted install reads
 * exactly as before.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};

async function settingsText(config?: TestConfigOverrides): Promise<string> {
  const db = freshHousehold();
  if (config) acceptNotice(db, RAVI);
  const app = await startTestApp(db, { memberId: RAVI, ...(config ? { config } : {}) });
  try {
    const res = await app.get("/settings");
    assert.equal(res.status, 200);
    assert.deepEqual(app.failures, []);
    return (await res.text()).replace(/\s+/g, " ");
  } finally {
    await app.close();
  }
}

describe("TD3-3 · Settings says who runs the server", () => {
  test("hosted: not 'your own server', Flaxvin named, no SECRETS_KEY steps", async () => {
    const page = await settingsText(HOSTED);
    assert.match(page, /Opening statements without typing a password/, "the section is there");
    assert.match(page, /Fetching statements and alerts from Gmail/, "the Gmail section is there");
    assert.doesNotMatch(page, /your own server/);
    assert.match(page, /which Flaxvin Technologies runs for your household/);
    assert.doesNotMatch(page, /SECRETS_KEY|openssl rand/);
    assert.match(page, /not yet set up to store a Google client secret/);
    assert.match(page, /grievance@example\.in/);
  });

  test("self-hosted: unchanged", async () => {
    const page = await settingsText();
    assert.match(page, /They are stored on your own server/);
    assert.match(page, /The access is stored on your own server/);
    assert.match(page, /SECRETS_KEY/);
    assert.doesNotMatch(page, /Flaxvin Technologies runs/);
  });
});
