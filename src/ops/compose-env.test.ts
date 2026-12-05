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
  "DEV_LOGIN", "DEMO_MODE", "ADMIN_DEBUG",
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
