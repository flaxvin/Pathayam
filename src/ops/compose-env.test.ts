/**
 * TD3-OPS-1 · compose.yaml is the intended deployment (docs/operations.md),
 * and a container sees only the variables its `environment:` lists: a setting
 * put in .env and not listed there never reaches the app. So every variable
 * the production app reads must be listed, apart from the few the image or
 * compose sets on purpose.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { FEATURE_ENV } from "../features.ts";

const root = new URL("../../", import.meta.url).pathname;

/** The production service's block of compose.yaml, up to the next service. */
function productionEnv(): Set<string> {
  const text = readFileSync(join(root, "compose.yaml"), "utf8");
  const start = text.indexOf("\n  pathayam:\n");
  const end = text.indexOf("\n  mx:\n", start);
  const block = text.slice(start, end);
  return new Set([...block.matchAll(/^\s{6}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]!));
}

/** Variables the image sets itself, or that only development and the demo use. */
const NOT_FOR_COMPOSE = new Set([
  "NODE_ENV", "PORT", "HOST", "DATA_DIR", "DATABASE_PATH", "BACKUP_DIR", "ATTACHMENT_DIR", "ACME_DIR",
  "DEV_LOGIN", "DEMO_MODE", "DEMO_DB_MAX_MB", "ADMIN_DEBUG",
]);

function readsOf(dir: string, out = new Set<string>()): Set<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "mx") readsOf(path, out); continue; }
    if (!name.endsWith(".ts") || name.includes(".test")) continue;
    if (!["config.ts", "settings.ts", "features.ts"].includes(name)) continue;
    for (const m of readFileSync(path, "utf8").matchAll(/env\.([A-Z][A-Z0-9_]+)/g)) out.add(m[1]!);
  }
  return out;
}

test("TD3-OPS-1 · every setting the app reads can be set from .env through compose.yaml", () => {
  const listed = productionEnv();
  const wanted = new Set([...readsOf(join(root, "src")), ...Object.values(FEATURE_ENV)]);
  const missing = [...wanted].filter((v) => !NOT_FOR_COMPOSE.has(v) && !listed.has(v)).sort();
  assert.deepEqual(missing, []);
  for (const v of ["LOCAL_LOGIN", "OIDC_ISSUER", "AI_WRITE", "HOSTED", "GRIEVANCE_EMAIL"]) {
    assert.ok(wanted.has(v), `${v} is still read by the app`);
  }
});

/*
 * ISS-06 · .env.example is where a household starts, and it lacked the
 * sign-in settings (LOCAL_LOGIN, OIDC_*) among others: a household without
 * Google found no way in from it. Everything compose.yaml reads from .env is
 * now listed there, and a Google line left unset no longer warns.
 */
test("ISS-06 · every variable compose.yaml takes from .env is in .env.example", () => {
  const compose = readFileSync(join(root, "compose.yaml"), "utf8");
  const example = readFileSync(join(root, ".env.example"), "utf8");
  const interpolated = new Set([...compose.matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!));
  const listed = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!));
  assert.deepEqual([...interpolated].filter((v) => !listed.has(v)).sort(), []);
  assert.doesNotMatch(compose, /\$\{GOOGLE_CLIENT_(ID|SECRET)\}/, "unset Google keys should default to empty");
});

/*
 * OPS-5 · The app refuses to start with TLS_ACME_DOMAIN and TRUST_PROXY both
 * on, and compose.yaml used to set TRUST_PROXY to "true" in the file. So the
 * documented built-in-HTTPS steps are followed here as an operator would: the
 * .env lines from docs/operations.md, through compose.yaml's own defaults,
 * into loadConfig. They must start; and the refusal must be what somebody who
 * skips the TRUST_PROXY line meets, not a silent trust of caller-typed headers.
 */
function composeEnvironment(dotenv: Record<string, string>): Record<string, string> {
  const text = readFileSync(join(root, "compose.yaml"), "utf8");
  const start = text.indexOf("\n  pathayam:\n");
  const block = text.slice(start, text.indexOf("\n  mx:\n", start));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/^\s{6}([A-Z][A-Z0-9_]+):[ \t]*(.*)$/gm)) {
    const raw = m[2]!.replace(/^"(.*)"$/, "$1");
    out[m[1]!] = raw.replace(/\$\{([A-Z][A-Z0-9_]+)(?::[-?]([^}]*))?\}/g, (_all, name: string, fallback?: string) =>
      dotenv[name] ? dotenv[name]! : (fallback ?? ""));
  }
  return out;
}

function documentedHttpsEnv(): Record<string, string> {
  const doc = readFileSync(join(root, "docs/operations.md"), "utf8");
  const section = doc.slice(doc.indexOf("### HTTPS without a proxy"));
  const block = /```bash\n([\s\S]*?)```/.exec(section)![1]!;
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/^([A-Z][A-Z0-9_]+)=(\S*)/gm)) out[m[1]!] = m[2]!;
  return out;
}

test("OPS-5 · the documented built-in HTTPS steps start under compose.yaml", async () => {
  const { loadConfig, InvalidConfiguration } = await import("../config.ts");
  const dotenv = documentedHttpsEnv();
  assert.equal(dotenv.TLS_ACME_DOMAIN, "budget.example.com");
  assert.equal(dotenv.TRUST_PROXY, "false", "the documented .env turns proxy trust off");

  const config = loadConfig(composeEnvironment(dotenv));
  assert.equal(config.trustProxy, false);
  assert.deepEqual(config.tls?.domains, ["budget.example.com"]);

  // Behind a tunnel, with nothing about TLS or TRUST_PROXY in .env: on, as before.
  const tunnelled = loadConfig(composeEnvironment({ BASE_URL: "https://budget.example.com" }));
  assert.equal(tunnelled.trustProxy, true);
  assert.equal(tunnelled.tls, null);
  // .env.example copied as it is (every line present and empty) is the same.
  assert.equal(loadConfig(composeEnvironment({ BASE_URL: "https://budget.example.com", TRUST_PROXY: "", TLS_ACME_DOMAIN: "" })).trustProxy, true);

  // The TRUST_PROXY line skipped: refused with the sentence, not started.
  const { TRUST_PROXY: _skipped, ...forgot } = dotenv;
  assert.throws(() => loadConfig(composeEnvironment(forgot)),
    (e: unknown) => e instanceof InvalidConfiguration && /set TRUST_PROXY=false/.test(e.message));

  const example = readFileSync(join(root, ".env.example"), "utf8");
  assert.match(example, /^TRUST_PROXY=$/m);
  assert.doesNotMatch(readFileSync(join(root, "compose.yaml"), "utf8"), /TRUST_PROXY: "true"/);
});
