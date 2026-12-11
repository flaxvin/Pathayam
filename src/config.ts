/**
 * Configuration, and the one safety gate that runs before anything else.
 *
 * R38.3 requires the application to **refuse to start** — not warn — if the
 * development login bypass is enabled anywhere that looks like production. A
 * warning in a log is a bypass nobody reads.
 */

import { existsSync } from "node:fs";
import { resolve, dirname, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FEATURE_ENV, FEATURE_NAMES, PLANS, PLAN_PRESETS,
  type Features, type Limits, type Plan,
} from "./features.ts";
import { deriveSecretsKey, SECRETS_KEY_MIN_LENGTH } from "./gmail/secrets.ts";
import { loadAcmeSettings, type AcmeSettings } from "./tls/settings.ts";
import { hostedPrivacy, InvalidPrivacySetting, type HostedPrivacy } from "./privacy/settings.ts";

/** AIW-1 · See Config.aiWrite. */
export const AI_WRITE_MODES = ["off", "standard", "full"] as const;
export type AiWriteMode = (typeof AI_WRITE_MODES)[number];

export interface Config {
  port: number;
  host: string;
  /** Public origin, used for OAuth redirects and cookie scoping. */
  baseUrl: string;
  dataDir: string;
  databasePath: string;
  backupDir: string;
  attachmentDir: string;
  environment: "development" | "production";
  logLevel: "debug" | "info" | "warn" | "error";
  google: { clientId: string | null; clientSecret: string | null };
  /** F1.7 · Any OpenID Connect provider, so Google is not the only one. */
  oidc: { issuer: string | null; clientId: string | null; clientSecret: string | null; label: string };
  /** R38.1: dev-only sign-in as any seeded member, off by default. */
  devLogin: boolean;
  /**
   * R38.6a · "View as another member", off unless explicitly enabled.
   *
   * It was built for a household where one person sets things up for another,
   * and it is a poor fit for one where the two keep their money separate: a
   * personal budget that a partner can step into is not a separate budget. So
   * it is now an operator tool — for support on a hosted instance, and for
   * reproducing a bug locally — rather than a household feature.
   */
  adminDebug: boolean;
  /**
   * A public demonstration instance: anyone who can reach it may enter and click
   * around. Off by default, and every guard below is a no-op when it is off, so
   * a private household deployment behaves exactly as it did before this
   * existed.
   *
   * This is *not* the development bypass. That one exists to skip Google on a
   * laptop and refuses to run anywhere production-shaped; this one is meant to
   * run on a public hostname, and its protection is that the data is invented.
   */
  demoMode: boolean;
  /**
   * DEMO-40 · The most the demo's database may grow to, in megabytes (PRAGMA
   * max_page_count); past it a write is refused with "the demo is full". 200
   * with DEMO_MODE on unless DEMO_DB_MAX_MB says otherwise (0 or "off" for no
   * cap); always null without DEMO_MODE, where a household's ledger must never
   * hit a ceiling it did not ask for.
   */
  demoDbMaxMb: number | null;
  sessionDays: number;
  /**
   * PLAN-1 · The preset this deployment was configured from. Informational:
   * `features` and `limits` are what is enforced, each already overridden by
   * any variable set on its own.
   */
  plan: Plan;
  /** F28 · PLAN-1: modules disableable per deployment (see features.ts). */
  features: Features;
  /** PLAN-1 · Member count and backup retention. */
  limits: Limits;
  /**
   * AIW-1 · Whether an AI connection may change anything, and how much.
   *
   *   · `off` (the default): every connection is read-only, as it always was.
   *   · `standard`: a connection the member allowed to make changes may file,
   *     split and annotate transactions directly; adding a transaction,
   *     assigning money and recording a transfer become suggestions that wait
   *     in Review for the member to approve.
   *   · `full`: those three are made directly too.
   *
   * Only meaningful with `features.ai`. Not a FEATURE_* module on purpose: a
   * preset turns modules on, and this must stay off unless an operator sets it.
   */
  aiWrite: AiWriteMode;
  /**
   * DPDP · Set on an instance Flaxvin Technologies runs for a household
   * (src/privacy/settings.ts): the privacy notice, purpose consents, erasure
   * requests and the security log. Null on a self-hosted install and the demo.
   */
  hosted: HostedPrivacy | null;
  /** R40.4: where a failed backup or restore verification reports to. */
  backupWebhookUrl: string | null;
  /**
   * R40.8: an external monitor pinged on a *successful* verified restore. It
   * alerts on the absence of a ping, which is the only way the deployment
   * being down can raise an alarm — no process here survives to send one.
   */
  heartbeatUrl: string | null;
  /**
   * `07` §6.4 · Alpha Vantage, for direct equities.
   *
   * Q16 makes this optional: the portfolio is mostly mutual funds, MFAPI needs
   * no key, and P9 requires the app to work with every provider disabled. An
   * absent key is a normal configuration, not a misconfiguration.
   */
  alphaVantageKey: string | null;
  /**
   * PRICES-1 · Price Indian shares and ETFs from NSE's and BSE's public
   * end-of-day files (bhavcopy), keylessly. On by default; BHAVCOPY_PRICES=false
   * turns it off, and such holdings are then priced by hand, or by Alpha
   * Vantage where one is set up for it and a key is configured (P9).
   */
  bhavcopyPrices: boolean;
  /** Set behind a reverse proxy that terminates TLS. */
  trustProxy: boolean;
  /** F1.6 · Offer password sign-in, so Google is not the only door. */
  localLogin: boolean;
  /**
   * GMAIL-BYO · The key that seals stored credentials (src/gmail/secrets.ts):
   * a member's or the household's own Google client secret, and Gmail refresh
   * tokens. Null when SECRETS_KEY is unset — saving your own Google keys is
   * then refused, and refresh tokens are stored as they always were.
   */
  secretsKey: Buffer | null;
  /**
   * FWD-1 · The forwarding address (docs/forwarding.md). `domain` is the part
   * after the @ that the mail receiver (src/mx) answers for; `route` is this
   * household's prefix on a receiver shared by several, empty when the
   * receiver serves this household alone; `secret` signs each hand-off from
   * the receiver. With no domain or no secret the module is on but cannot be
   * used, and Settings says so rather than handing out an address.
   */
  inbound: { domain: string | null; route: string; secret: string | null };
  /**
   * TLS-1 · The app's own HTTPS, with a Let's Encrypt certificate it gets and
   * renews by DNS-01 (src/tls). Null, the default, unless TLS_ACME_DOMAIN is
   * set: on Fly and behind a tunnel or proxy, TLS ends in front of the app.
   */
  tls: (AcmeSettings & { httpsPort: number }) | null;
}

const HERE = dirname(fileURLToPath(import.meta.url));

function bool(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * The database is `pathayam.sqlite`, but an install that predates the rename
 * has a `budget.sqlite` sitting next to it. Preferring the old file when it is
 * the one that exists means the rename is not a silent data-loss event: the
 * app would otherwise open a brand-new empty database and report no accounts,
 * no history and no error, which is the worst possible way to be wrong.
 */
function defaultDatabasePath(dataDir: string): string {
  const renamed = join(dataDir, "pathayam.sqlite");
  const legacy = join(dataDir, "budget.sqlite");
  return !existsSync(renamed) && existsSync(legacy) ? legacy : renamed;
}

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

/*
 * SECURITY-OPS-27 · LOG_LEVEL was cast, not read. "INFO" became a level with no
 * threshold, the comparison against undefined never filtered, and every debug
 * line was logged in production. Case is forgiven; anything else stops the
 * process with the list of what it takes, rather than guessing what was meant.
 */
/**
 * DEBUG-WEB-9 · How long a session lasts, in days. 3,000,000 put the expiry
 * past year 9999, where its date string sorts before today and every session
 * expired on arrival; 99,999,999 threw at sign-in. Anything outside 1–3650 —
 * or not a whole number — stops the process rather than being guessed at.
 */
const MAX_SESSION_DAYS = 3650;
function sessionDays(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 30;
  const n = Number(value.trim());
  if (Number.isInteger(n) && n >= 1 && n <= MAX_SESSION_DAYS) return n;
  throw new InvalidConfiguration(
    `SESSION_DAYS is '${value}'; use a whole number of days from 1 to ${MAX_SESSION_DAYS} (ten years).`,
  );
}

export const DEFAULT_DEMO_DB_MAX_MB = 200;

function demoDbMaxMb(value: string | undefined, demoMode: boolean): number | null {
  const raw = (value ?? "").trim().toLowerCase();
  let mb: number | null;
  if (raw === "") mb = DEFAULT_DEMO_DB_MAX_MB;
  else if (raw === "0" || raw === "off") mb = null;
  else {
    mb = Number(raw);
    if (!Number.isInteger(mb) || mb < 1) {
      throw new InvalidConfiguration(
        `DEMO_DB_MAX_MB is '${value}'; use a whole number of megabytes, or 0 for no cap.`,
      );
    }
  }
  return demoMode ? mb : null;
}

function logLevel(value: string | undefined, environment: Config["environment"]): Config["logLevel"] {
  if (value === undefined || value.trim() === "") return environment === "production" ? "info" : "debug";
  const level = value.trim().toLowerCase();
  if ((LOG_LEVELS as readonly string[]).includes(level)) return level as Config["logLevel"];
  throw new InvalidConfiguration(`LOG_LEVEL is '${value}'; use one of ${LOG_LEVELS.join(", ")}.`);
}

/*
 * PLAN-1 · A flag read as a boolean the way the rest of this file reads them,
 * except that a value it does not recognise stops the process. FEATURE_LOANS=
 * "flase" silently turning a paid module off — or "of" leaving one on that a
 * plan excludes — is the kind of mistake nobody finds from a log line.
 */
const TRUE_WORDS = ["1", "true", "yes", "on"];
const FALSE_WORDS = ["0", "false", "no", "off"];
function strictBool(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const v = value.trim().toLowerCase();
  if (TRUE_WORDS.includes(v)) return true;
  if (FALSE_WORDS.includes(v)) return false;
  throw new InvalidConfiguration(`${name} is '${value}'; use true or false.`);
}

/**
 * A whole-number limit, where "unlimited" (or 0) lifts it: `lifted` is what a
 * lifted limit is stored as.
 */
function limit<L>(
  name: string, value: string | undefined, fallback: number | null, max: number, unit: string,
  lifted: L,
): number | null | L {
  if (value === undefined || value.trim() === "") return fallback;
  const v = value.trim().toLowerCase();
  if (v === "unlimited" || v === "0") return lifted;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= max) return n;
  throw new InvalidConfiguration(
    `${name} is '${value}'; use a whole number of ${unit} from 1 to ${max}, or 'unlimited'.`,
  );
}

/** AIW-1 · AI_WRITE, read like PLAN: case forgiven, anything unknown refused. */
export function aiWriteMode(value: string | undefined): AiWriteMode {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "") return "off";
  if ((AI_WRITE_MODES as readonly string[]).includes(raw)) return raw as AiWriteMode;
  throw new InvalidConfiguration(`AI_WRITE is '${value}'; use one of ${AI_WRITE_MODES.join(", ")}.`);
}

/** DPDP · HOSTED and its settings, with the same refusal of anything unclear. */
function hostedSettings(env: NodeJS.ProcessEnv): HostedPrivacy | null {
  try {
    return hostedPrivacy(env, {
      plan: (env.PLAN ?? "").trim().toLowerCase() || "selfhost",
      demoMode: bool(env.DEMO_MODE, false),
    });
  } catch (err) {
    if (err instanceof InvalidPrivacySetting) throw new InvalidConfiguration(err.message);
    throw err;
  }
}

/** GMAIL-BYO · A key too short to be one is refused, not quietly used. */
function secretsKey(value: string | undefined): Buffer | null {
  const raw = (value ?? "").trim();
  if (raw === "") return null;
  if (raw.length < SECRETS_KEY_MIN_LENGTH) {
    throw new InvalidConfiguration(
      `SECRETS_KEY is ${raw.length} characters; use at least ${SECRETS_KEY_MIN_LENGTH} (openssl rand -base64 32).`,
    );
  }
  return deriveSecretsKey(raw);
}

function planSettings(env: NodeJS.ProcessEnv): Pick<Config, "plan" | "features" | "limits"> {
  const raw = (env.PLAN ?? "").trim().toLowerCase();
  if (raw !== "" && !(PLANS as readonly string[]).includes(raw)) {
    throw new InvalidConfiguration(`PLAN is '${env.PLAN}'; use one of ${PLANS.join(", ")}.`);
  }
  const plan = (raw || "selfhost") as Plan;
  const preset = PLAN_PRESETS[plan];
  const features = Object.fromEntries(
    FEATURE_NAMES.map((name) => [
      name, strictBool(FEATURE_ENV[name], env[FEATURE_ENV[name]], preset.features[name]),
    ]),
  ) as Features;
  return {
    plan,
    features,
    limits: {
      maxMembers: limit("MAX_MEMBERS", env.MAX_MEMBERS, preset.limits.maxMembers, 1000, "members", null),
      /*
       * WEB-2 · Lifted is no age limit, not null: null is the self-hosted
       * "newest 14 whatever their age", and reading "unlimited" as that
       * deleted all but 14 of a Power instance's year of backups.
       */
      backupRetentionDays: limit(
        "BACKUP_RETENTION_DAYS", env.BACKUP_RETENTION_DAYS, preset.limits.backupRetentionDays, 3650, "days",
        Number.POSITIVE_INFINITY,
      ),
    },
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const environment = env.NODE_ENV === "production" ? "production" : "development";
  const dataDir = resolve(env.DATA_DIR ?? "./data");
  const port = int(env.PORT, 8080);

  const config: Config = {
    port,
    host: env.HOST ?? "0.0.0.0",
    baseUrl: (env.BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, ""),
    dataDir,
    databasePath: env.DATABASE_PATH ?? defaultDatabasePath(dataDir),
    backupDir: env.BACKUP_DIR ?? join(dataDir, "backups"),
    attachmentDir: env.ATTACHMENT_DIR ?? join(dataDir, "attachments"),
    environment,
    logLevel: logLevel(env.LOG_LEVEL, environment),
    google: {
      clientId: env.GOOGLE_CLIENT_ID || null,
      clientSecret: env.GOOGLE_CLIENT_SECRET || null,
    },
    oidc: {
      issuer: env.OIDC_ISSUER || null,
      clientId: env.OIDC_CLIENT_ID || null,
      clientSecret: env.OIDC_CLIENT_SECRET || null,
      // What the button says. "Continue with Authelia" beats "Continue with
      // OpenID Connect" for the one person who will ever read it.
      label: env.OIDC_LABEL || "single sign-on",
    },
    devLogin: bool(env.DEV_LOGIN, false),
    demoMode: bool(env.DEMO_MODE, false),
    demoDbMaxMb: demoDbMaxMb(env.DEMO_DB_MAX_MB, bool(env.DEMO_MODE, false)),
    adminDebug: bool(env.ADMIN_DEBUG, false),
    sessionDays: sessionDays(env.SESSION_DAYS), // Q22
    alphaVantageKey: env.ALPHA_VANTAGE_KEY || null,
    bhavcopyPrices: bool(env.BHAVCOPY_PRICES, true),
    ...planSettings(env),
    aiWrite: aiWriteMode(env.AI_WRITE),
    hosted: hostedSettings(env),
    backupWebhookUrl: env.BACKUP_WEBHOOK_URL || null,
    heartbeatUrl: env.HEARTBEAT_URL || null,
    trustProxy: bool(env.TRUST_PROXY, false),
    localLogin: bool(env.LOCAL_LOGIN, false),
    secretsKey: secretsKey(env.SECRETS_KEY),
    inbound: inboundSettings(env),
    tls: tlsSettings(env),
  };

  assertOwnHttpsTrustsNoProxy(config);
  assertBackupDirIsNotLive(config);
  assertDevLoginIsSafe(config);
  assertDemoModeIsSafe(config);
  return config;
}

/**
 * OPS-5 · TLS_ACME_DOMAIN and TRUST_PROXY do not go together. With its own
 * HTTPS the app is what the internet connects to, so nothing in front has
 * written `X-Forwarded-For`: whatever arrives in it was typed by the caller.
 * Trusted, it let anyone choose the address the sign-in limit counts against
 * (a fresh one per guess) and the address the security log records.
 *
 * compose.yaml used to set TRUST_PROXY to "true" in the file and ask for a
 * hand edit when built-in HTTPS was switched on, which is easy to miss and
 * silent when missed. Refused at startup instead, as TLS_ACME_DOMAIN with a
 * non-https BASE_URL already is, with which of the two to change.
 */
function assertOwnHttpsTrustsNoProxy(config: Config): void {
  if (!config.tls || !config.trustProxy) return;
  throw new InvalidConfiguration(
    "TLS_ACME_DOMAIN and TRUST_PROXY are both on. With its own HTTPS the app faces the internet " +
      "directly, and trusting proxy headers there lets any caller choose the address the sign-in " +
      "limit and the security log see. If this box serves HTTPS itself, set TRUST_PROXY=false " +
      "(in .env under Docker Compose). If a tunnel or reverse proxy in front ends HTTPS, " +
      "empty TLS_ACME_DOMAIN instead and keep TRUST_PROXY on.",
  );
}

/**
 * OPS-1 · BACKUP_DIR must not be the folder that holds the live database, nor
 * any folder above it. Pointed at DATA_DIR (an easy slip: the default is
 * $DATA_DIR/backups), the live file was taken for the newest backup and
 * `restore --latest` replaced the database with itself, leaving none.
 */
function assertBackupDirIsNotLive(config: Config): void {
  if (config.databasePath === ":memory:") return;
  const backups = resolve(config.backupDir);
  const database = resolve(config.databasePath);
  const fromBackups = relative(backups, dirname(database));
  if (fromBackups === "" || (!fromBackups.startsWith("..") && !isAbsolute(fromBackups))) {
    throw new InvalidConfiguration(
      `BACKUP_DIR (${backups}) holds the live database (${database}). Backups would be mistaken for it ` +
        `and a restore could replace it with itself. Use a folder of its own, e.g. the default ` +
        `${join(dirname(database), "backups")}.`,
    );
  }
}

/**
 * TLS-1 · TLS_ACME_DOMAIN, HTTPS_PORT and the shared ACME_* / CLOUDFLARE_*
 * settings. With HTTPS on, BASE_URL has to be the https:// origin it serves,
 * or OAuth, cookies and the redirect from plain HTTP would all point wrong.
 */
function tlsSettings(env: NodeJS.ProcessEnv): Config["tls"] {
  let acme: AcmeSettings | null;
  try {
    acme = loadAcmeSettings(env, "TLS_ACME_DOMAIN");
  } catch (err) {
    throw new InvalidConfiguration((err as Error).message);
  }
  if (!acme) return null;
  const rawPort = (env.HTTPS_PORT ?? "").trim();
  const httpsPort = rawPort === "" ? 443 : Number(rawPort);
  if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535) {
    throw new InvalidConfiguration(`HTTPS_PORT is '${env.HTTPS_PORT}'; use a port number from 1 to 65535.`);
  }
  const base = (env.BASE_URL ?? "").trim();
  if (!base.startsWith("https://")) {
    throw new InvalidConfiguration(
      `TLS_ACME_DOMAIN is set, so BASE_URL must be the https:// address it serves (it is '${base || "unset"}').`,
    );
  }
  return { ...acme, httpsPort };
}

/** The minimum INBOUND_SECRET length: the same floor as SECRETS_KEY. */
export const INBOUND_SECRET_MIN_LENGTH = 32;

/**
 * FWD-1 · INBOUND_DOMAIN, INBOUND_ROUTE and INBOUND_SECRET. A value the
 * receiver could never route to stops the process, as an unreadable FEATURE_
 * does: an address handed out that no mail can reach fails silently for weeks.
 */
function inboundSettings(env: NodeJS.ProcessEnv): Config["inbound"] {
  const domain = (env.INBOUND_DOMAIN ?? "").trim().toLowerCase() || null;
  const route = (env.INBOUND_ROUTE ?? "").trim().toLowerCase();
  const secret = env.INBOUND_SECRET || null;
  if (domain && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    throw new InvalidConfiguration(`INBOUND_DOMAIN "${domain}" is not a mail domain (e.g. in.example.com).`);
  }
  if (!/^[a-z0-9]{0,32}$/.test(route)) {
    throw new InvalidConfiguration("INBOUND_ROUTE may only hold letters and digits, at most 32.");
  }
  if (secret && secret.length < INBOUND_SECRET_MIN_LENGTH) {
    throw new InvalidConfiguration(
      `INBOUND_SECRET is ${secret.length} characters; use at least ${INBOUND_SECRET_MIN_LENGTH} (openssl rand -base64 32).`,
    );
  }
  return { domain, route, secret };
}

/**
 * R38.5: the bypass must be *absent* from a production artefact, not merely
 * disabled in it. The Docker build deletes the module; this reports whether it
 * survived, which the health page displays (F23.13) and which in production
 * must always read "not present".
 */
export function devLoginModulePresent(): boolean {
  return (
    existsSync(join(HERE, "auth", "dev-login.ts")) ||
    existsSync(join(HERE, "auth", "dev-login.js"))
  );
}

/** A setting whose value this app cannot read, reported rather than guessed at. */
export class InvalidConfiguration extends Error {
  constructor(problem: string) {
    super(`Refusing to start: ${problem}\n`);
    this.name = "InvalidConfiguration";
  }
}

export class UnsafeConfiguration extends Error {
  /*
   * The advice has to name the right setting. Both bypasses raise this, and a
   * demo-mode refusal that told the operator to unset DEV_LOGIN would send them
   * looking for something that is not set.
   */
  constructor(indicators: string[], setting: "DEV_LOGIN" | "DEMO_MODE" = "DEV_LOGIN") {
    super(
      `Refusing to start: ${setting} is enabled, and this deployment is not safe for it.\n\n` +
        indicators.map((i) => `  · ${i}`).join("\n") +
        `\n\n${setting} bypasses authentication. Unset it, or resolve the\n` +
        "indicators above if this really is the machine you meant.\n",
    );
    this.name = "UnsafeConfiguration";
  }
}

/**
 * R38.3's production indicators. Any one of them, with DEV_LOGIN set, stops
 * the process.
 */
export function productionIndicators(config: Config): string[] {
  const found: string[] = [];

  if (config.environment === "production") {
    found.push("NODE_ENV is 'production'");
  }

  let host = "";
  try {
    host = new URL(config.baseUrl).hostname;
  } catch {
    found.push(`BASE_URL is not a valid URL: ${config.baseUrl}`);
  }
  if (host && !isLocalHostname(host)) {
    found.push(`BASE_URL points at a public hostname: ${host}`);
  }

  // SECURITY-OPS-27 · Google was the only door checked. OIDC is the other real
  // SSO door, and LOCAL_LOGIN means members have passwords they expect to
  // matter: a homelab on 192.168.x behind Authelia with DEV_LOGIN left on let
  // anyone on the LAN pick any member.
  found.push(...realSignInDoors(config));

  return found;
}

function isLocalHostname(host: string): boolean {
  // URL.hostname keeps the brackets on an IPv6 literal, so "::1" never matched
  // and the loopback was refused as "a public hostname: [::1]".
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".test")) return true;
  // RFC1918 ranges, so a homelab machine on a LAN still counts as development.
  /*
   * A private range only when the whole name is an address: "10.example.com"
   * and "192.168.example.com" are ordinary public names that merely begin
   * like one, and matching the prefix let the bypass start on them.
   */
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

/**
 * Two sign-in bypasses at once is a configuration mistake rather than a
 * capability, so it is refused rather than resolved in some precedence order.
 */
export function assertDemoModeIsSafe(config: Config): void {
  if (!config.demoMode) return;
  if (config.devLogin) {
    throw new UnsafeConfiguration([
      "DEMO_MODE and DEV_LOGIN are both set; enable exactly one",
    ], "DEMO_MODE");
  }
  /*
   * SECURITY-OPS-26 · A demo cannot use NODE_ENV or a public hostname as signs
   * of production — it is production-shaped by definition. What it can use is
   * a real way in. The demo's front door signs every visitor in, so a deployment
   * that has also configured Google, OIDC or passwords is a household that
   * switched DEMO_MODE on by mistake, and starting would hand its ledger to
   * anyone who reached /demo/enter. The public demo configures none of them.
   */
  const doors = realSignInDoors(config);
  if (doors.length > 0) throw new UnsafeConfiguration(doors, "DEMO_MODE");
}

/**
 * The ways a real member signs in. Either bypass alongside any of them means the
 * deployment has people who expect only they can get in.
 */
function realSignInDoors(config: Config): string[] {
  const found: string[] = [];
  if (config.google.clientId || config.google.clientSecret) {
    found.push("real Google OAuth credentials are configured");
  }
  if (config.oidc.issuer || config.oidc.clientId || config.oidc.clientSecret) {
    found.push("OpenID Connect credentials are configured (OIDC_*)");
  }
  if (config.localLogin) {
    found.push("password sign-in is enabled (LOCAL_LOGIN)");
  }
  return found;
}

/**
 * The guard that matters: demo mode opens the front door to anyone, so it must
 * never come up against a database somebody actually uses. A connected mailbox,
 * a saved statement identity, a password or a linked Google account means real use, and neither can be explained
 * away as demo data, so the app refuses to start rather than exposing them.
 */
export function assertDemoModeSafeAgainstData(
  config: Config,
  signs: { gmailConnections: number; statementIdentities: number; passwords: number; googleLinks: number },
): void {
  if (!config.demoMode) return;
  const found: string[] = [];
  if (signs.gmailConnections > 0) found.push("a connected mailbox");
  if (signs.statementIdentities > 0) found.push("a saved statement identity");
  // SECURITY-OPS-26 · A member who has a password or a linked Google account
  // signed in some real way; the demo's seed members never do, and the demo
  // refuses to set a password.
  if (signs.passwords > 0) found.push("a member's password");
  if (signs.googleLinks > 0) found.push("a member linked to a Google account");
  if (found.length > 0) {
    throw new UnsafeConfiguration([
      `this database holds ${found.join(" and ")} — it is in real use`,
    ], "DEMO_MODE");
  }
}

export function assertDevLoginIsSafe(config: Config): void {
  if (!config.devLogin) return;
  const indicators = productionIndicators(config);
  if (indicators.length > 0) throw new UnsafeConfiguration(indicators);
}

/**
 * The fourth indicator from R38.3 — "a database containing more than the seed
 * dataset" — can only be checked once the database is open, so it runs at
 * startup rather than at config load.
 */
export function assertDevLoginSafeAgainstData(config: Config, transactionCount: number): void {
  if (!config.devLogin) return;
  const SEED_CEILING = 200;
  if (transactionCount > SEED_CEILING) {
    throw new UnsafeConfiguration([
      `the database holds ${transactionCount} transactions, well beyond a seed dataset`,
    ]);
  }
}
