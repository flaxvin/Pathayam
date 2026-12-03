/**
 * LIVE-1 · The public demo's boot step: start from a pristine copy of the
 * demo household, re-seeded when that copy belongs to an earlier month.
 *
 *   node dist/demo-boot.js && exec node dist/main.js
 *
 * The demo image bakes a seeded database at build time and copies it over the
 * working one on every boot, so a visitor's typing never outlives the machine.
 * But the seed's dates end on the day it ran (src/demo.ts), and the copy froze
 * them there. On 02-12-2026 the live demo still ran the seed of 26-11: every
 * visitor landed on December with "Ready to Assign -₹53,542.29", "November
 * 2026 is over. Close it" and "Spent this month ₹0". So the copy carries the
 * IST month it was seeded in, and a boot in a later month seeds again (about
 * twenty seconds, once a month) and keeps the new copy for the boots after.
 *
 * It only ever touches a demo database. It refuses, and the server does not
 * start, unless DEMO_MODE is on and the database is the one paired with a
 * pristine seed file beside it (`demo.sqlite` with `demo.seed.sqlite`). A
 * household's own database has no such pair, and src/demo.ts itself refuses
 * to seed into a database that already holds accounts.
 */

import { existsSync, readFileSync, writeFileSync, copyFileSync, rmSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { monthOf, todayIST, type MonthKey } from "./core/dates.ts";

export type DemoBootPlan =
  | { action: "refuse"; reason: string }
  | { action: "copy" }
  | { action: "reseed"; reason: string };

/** `/app/demo.sqlite` → `/app/demo.seed.sqlite`: the only seed a database may be reset from. */
export function seedPathFor(databasePath: string): string {
  const name = basename(databasePath);
  const stem = name.endsWith(".sqlite") ? name.slice(0, -".sqlite".length) : name;
  return join(dirname(databasePath), `${stem}.seed.sqlite`);
}

/** Beside the seed, the IST month it was seeded in. */
export function seedMonthPathFor(seedPath: string): string {
  return `${seedPath}.month`;
}

/**
 * What a boot should do. Pure, so the rule is tested on its own: copy the seed
 * when it is this month's, seed again when it is not (or nobody wrote down
 * when it was seeded), and refuse anything that is not plainly the demo.
 */
export function demoBootPlan(input: {
  demoMode: boolean;
  databasePath: string | undefined;
  seedPath: string;
  seedExists: boolean;
  seedMonth: string | null;
  currentMonth: MonthKey;
}): DemoBootPlan {
  if (!input.demoMode) {
    return { action: "refuse", reason: "DEMO_MODE is not on, so this is not the demo. Nothing was touched." };
  }
  if (!input.databasePath) {
    return { action: "refuse", reason: "DATABASE_PATH is not set. Nothing was touched." };
  }
  if (input.seedPath !== seedPathFor(input.databasePath) || input.seedPath === input.databasePath) {
    return { action: "refuse", reason: `${input.databasePath} has no demo seed paired with it. Nothing was touched.` };
  }
  if (!input.seedExists) {
    return {
      action: "refuse",
      reason: `There is no demo seed at ${input.seedPath}, so ${input.databasePath} is not the demo's. Nothing was touched.`,
    };
  }
  const month = input.seedMonth?.trim() ?? "";
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return { action: "reseed", reason: "the seed does not say which month it was made in" };
  }
  if (month !== input.currentMonth) {
    return { action: "reseed", reason: `the seed is from ${month} and this is ${input.currentMonth}` };
  }
  return { action: "copy" };
}

function removeDatabase(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

/** Seed a fresh database at `seedPath` with src/demo.ts, folded out of WAL, and note its month. */
function reseed(seedPath: string, demoScript: string, month: MonthKey): void {
  const fresh = `${seedPath}.new`;
  removeDatabase(fresh);
  execFileSync(process.execPath, [...process.execArgv, demoScript], {
    env: { ...process.env, DATABASE_PATH: fresh, DEMO_MODE: "1" },
    stdio: "inherit",
  });
  const db = new DatabaseSync(fresh);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  removeDatabase(seedPath);
  renameSync(fresh, seedPath);
  removeDatabase(fresh);
  writeFileSync(seedMonthPathFor(seedPath), `${month}\n`);
}

function main(): void {
  const databasePath = process.env.DATABASE_PATH;
  const seedPath = databasePath ? seedPathFor(databasePath) : "";
  const monthFile = seedMonthPathFor(seedPath);
  const currentMonth = monthOf(todayIST());
  const plan = demoBootPlan({
    demoMode: /^(1|true|yes|on)$/i.test(process.env.DEMO_MODE ?? ""),
    databasePath,
    seedPath,
    seedExists: seedPath !== "" && existsSync(seedPath),
    seedMonth: existsSync(monthFile) ? readFileSync(monthFile, "utf8") : null,
    currentMonth,
  });

  if (plan.action === "refuse") {
    console.error(`demo-boot: ${plan.reason}`);
    process.exit(1);
  }
  if (plan.action === "reseed") {
    console.log(`demo-boot: seeding the demo again, because ${plan.reason}.`);
    const here = dirname(fileURLToPath(import.meta.url));
    const script = join(here, import.meta.url.endsWith(".ts") ? "demo.ts" : "demo.js");
    try {
      reseed(seedPath, script, currentMonth);
    } catch (err) {
      // A stale demo beats no demo: the old copy still starts, and the next
      // boot tries again.
      console.error(`demo-boot: seeding again failed, so the older copy is used: ${String(err)}`);
    }
  }
  removeDatabase(databasePath!);
  copyFileSync(seedPath, databasePath!);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
