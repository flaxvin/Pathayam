/**
 * Entry point.
 *
 * The order matters: configuration is validated (which may refuse to start,
 * R38.3), then the database is opened and migrated, then the second half of
 * the dev-login gate runs against the data, and only then does the server
 * listen.
 */

import { repairCrossBudgetClaims } from "./domain/commitments.ts";
import { movePrivateLoanEnvelopes } from "./domain/loans.ts";
import {
  loadConfig, assertDevLoginSafeAgainstData, assertDemoModeSafeAgainstData, InvalidConfiguration,
  UnsafeConfiguration, devLoginModulePresent,
} from "./config.ts";
import { openDatabase, ensureHousehold, queryOne } from "./db/db.ts";
import { applyDemoStorageCap, demoFullRefusal } from "./ops/demo-storage.ts";
import { createServer } from "node:http";
import { createRequestListener, redactedPath } from "./http/server.ts";
import { createHttpsFrontend, redirectingListener } from "./tls/https.ts";
import { createAcmeManager } from "./tls/manager.ts";
import { buildApp, renderErrorPage } from "./app.ts";
import { HttpError } from "./http/router.ts";
import { Refusal } from "./core/refusal.ts";
import { pruneIdempotencyKeys } from "./core/idempotency.ts";
import { pruneExpiredSessions, pruneAuthAttempts } from "./auth/sessions.ts";
import { runDueErasures } from "./privacy/erasure.ts";
import { closeEndedAiConsents } from "./privacy/consent.ts";
import { securityLog, pruneSecurityLog } from "./privacy/security-log.ts";
import { purgeDeleted } from "./domain/transactions.ts";
import { purgeForwarded } from "./forwarding/held.ts";
import { runBackupJob, recordJobRun, backupDue } from "./ops/backup.ts";
import { recordRequestFailure, pruneRequestFailures } from "./ops/errors.ts";
import { refreshPrices } from "./portfolio/refresh.ts";
import { everyIstMidnight, everyIstAt, nightlyPriceRefresh } from "./portfolio/nightly.ts";
import { dailyFxRefresh, fxRunMissed, FX_HOUR_IST } from "./portfolio/fx-daily.ts";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;

/**
 * OPS-4 · How long a stop waits for requests under way before it closes what
 * is left. Inside Docker's ten-second stop grace, and inside `kill_timeout`
 * in fly.toml, which must stay longer than this.
 */
const STOP_GRACE_MS = 8000;

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof UnsafeConfiguration || err instanceof InvalidConfiguration) {
      console.error(`\n${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  // S7: structured output, one level control, and no financial values in a
  // log line — which is why nothing below ever logs a request body.
  const threshold = LEVELS[config.logLevel];
  const log = (line: Record<string, unknown>) => {
    const level = (line.level as keyof typeof LEVELS) ?? "info";
    if (LEVELS[level] < threshold) return;
    console.log(JSON.stringify({ at: new Date().toISOString(), ...line }));
  };

  const db = openDatabase({ path: config.databasePath });
  ensureHousehold(db);
  // DEMO-40 · The demo's database stops growing at DEMO_DB_MAX_MB (null off the demo).
  if (config.demoMode && config.demoDbMaxMb !== null) {
    const pages = applyDemoStorageCap(db, config.demoDbMaxMb);
    log({ level: "info", msg: "demo storage cap", maxMb: config.demoDbMaxMb, maxPages: pages });
  }

  // One-time repair for cross-budget card payments recorded before a transfer
  // opened its own claim. Idempotent; a no-op once history is clean.
  {
    const repair = repairCrossBudgetClaims(db);
    if (repair.opened > 0 || repair.unresolved.length > 0) {
      log({ level: repair.unresolved.length ? "warn" : "info", msg: "cross-budget claims repaired",
        opened: repair.opened, unresolved: repair.unresolved.length });
    }
  }

  // UI-14 · Private loans added before their envelope followed them into the
  // holder's own budget. Only untouched envelopes move; the rest are logged.
  {
    const moved = movePrivateLoanEnvelopes(db);
    if (moved.moved > 0 || moved.left.length > 0) {
      log({ level: moved.left.length ? "warn" : "info", msg: "private loan envelopes moved",
        moved: moved.moved, left: moved.left.length });
    }
  }

  try {
    const count = queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)?.n ?? 0;
    assertDevLoginSafeAgainstData(config, count);
    assertDemoModeSafeAgainstData(config, {
      gmailConnections: queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM gmail_connections`)?.n ?? 0,
      statementIdentities: queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM statement_identity`)?.n ?? 0,
      passwords: queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM member_passwords`)?.n ?? 0,
      googleLinks: queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM members WHERE google_sub IS NOT NULL`)?.n ?? 0,
    });
  } catch (err) {
    if (err instanceof UnsafeConfiguration) {
      console.error(`\n${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const { router, middleware } = buildApp({ db, config, log });

  const listener = createRequestListener({
    router,
    baseUrl: config.baseUrl,
    trustProxy: config.trustProxy,
    middleware,
    logger: log,
    onError(thrown, ctx) {
      // DEMO-40 · On the demo a full database is the demo being full, not a fault.
      const err = demoFullRefusal(thrown, config.demoMode);
      const accept = ctx.req.headers.accept ?? "";
      // A Refusal is the domain declining on purpose; it is handled exactly like
      // an HttpError, because to the household they are the same thing.
      const deliberate = err instanceof HttpError || err instanceof Refusal;
      const status = err instanceof HttpError ? err.status : err instanceof Refusal ? err.status : 500;
      const message = deliberate
        ? (err as Error).message
        : "Something went wrong on the server. Nothing you typed has been lost.";

      /*
       * B66 · Handling the error here is what makes the household see a styled
       * page instead of bare text — but returning a response from this hook
       * also means `http/server.ts` never reaches the branch that logs the
       * stack. So the logging happens here, at the point that swallows it.
       *
       * An HttpError or a Refusal is a deliberate answer (404, 422, "that
       * needs a password") and is not a fault, so only an unexpected throw is
       * recorded. It goes to the log *and* to the database, because the log is
       * where you look when you already know something is wrong and the health
       * page is where you find out that it is.
       */
      if (!deliberate) {
        log({
          level: "error",
          msg: "request failed",
          method: ctx.method,
          path: redactedPath(ctx.url.pathname),
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
        try {
          recordRequestFailure(db, {
            method: ctx.method,
            path: redactedPath(ctx.url.pathname),
            status,
            error: err,
          });
        } catch (recordError) {
          // Never let the recorder turn a handled 500 into an unhandled one.
          log({ level: "error", msg: "could not record the failure", error: String(recordError) });
        }
      }

      const link = err instanceof Refusal ? err.link : null;
      if (accept.includes("application/json")) {
        return { status, json: { error: message, ...(link ? { link } : {}) } };
      }
      return { status, body: renderErrorPage(status, message, "system", link) };
    },
  });

  /*
   * TLS-1 · Off unless TLS_ACME_DOMAIN is set (never on Fly, where the edge
   * ends TLS). On, the app gets and renews its own Let's Encrypt certificate
   * and serves HTTPS on HTTPS_PORT; the plain port keeps /healthz and, once
   * HTTPS is up, redirects everything else to BASE_URL.
   */
  const httpsFrontend = config.tls
    ? createHttpsFrontend({ port: config.tls.httpsPort, host: config.host, listener, log })
    : null;
  const server = createServer(
    httpsFrontend ? redirectingListener(listener, () => httpsFrontend.live(), config.baseUrl) : listener,
  );
  const certificates = config.tls && httpsFrontend
    ? createAcmeManager(config.tls, (bundle) => httpsFrontend.onCert(bundle), { log })
    : null;
  if (certificates) void certificates.start();

  // Housekeeping. Deliberately in-process rather than a cron container: the
  // deployment is one box (Q8), and a job that needs a second container is a
  // job that silently stops running.
  // B51: run the housekeeping body on a leading tick shortly after listen, not
  // only every six hours. `setInterval` fires first after a full period, so a
  // box that restarts more often than every six hours would *never* reach the
  // restore verification — and R40.2 makes "can we actually recover" a
  // ship-blocking guarantee, not a best-effort one.
  const housekeepingTick = () => {
      try {
        const keys = pruneIdempotencyKeys(db);
        const sessions = pruneExpiredSessions(db);
        const attempts = pruneAuthAttempts(db);
        const purged = purgeDeleted(db);
        const failures = pruneRequestFailures(db);
        // FWD-4 · Nothing forwarded outlives 90 days: the pricing page's promise.
        const forwarded = purgeForwarded(db);
        log({ level: "debug", msg: "housekeeping", keys, sessions, attempts, purged, failures, forwarded });
      } catch (err) {
        log({ level: "error", msg: "housekeeping failed", error: String(err) });
      }

      // R40.2: the scheduled job is a restore *verification*, not merely a
      // backup — being able to recover is the thing being checked. A failure
      // alerts through the webhook rather than only a log line (R40.4).
      // TD3-1 · Not on every start: an on-demand instance is woken hourly.
      if (backupDue(db)) void runBackupJob(db, {
        backupDir: config.backupDir,
        webhookUrl: config.backupWebhookUrl,
        heartbeatUrl: config.heartbeatUrl,
        retentionDays: config.limits.backupRetentionDays,
      })
        .then((result) => {
          log({
            level: result.ok ? "info" : "error",
            msg: "restore verification",
            ok: result.ok,
            summary: result.summary,
          });
        })
        .catch((err) => {
          log({ level: "error", msg: "backup job threw", error: String(err) });
        });

      // `07` P4 · Prices, on their own per-class cadence. The tick is every six
      // hours but `refreshPrices` decides whether anything is actually due —
      // a NAV published at 23:00 IST does not exist at noon, and asking for it
      // four times an evening is how a free provider stops being free.
      //
      // F28: skipped entirely when the assets module is off, so a household
      // that does not track investments makes no outbound calls at all.
      if (config.features.assets) {
        void refreshPrices(db, { memberId: null, source: "job" }, {
          alphaVantageKey: config.alphaVantageKey,
          bhavcopy: config.bhavcopyPrices,
        })
          .then((result) => {
            if (result.attempted === 0) return;
            log({
              level: result.failed > 0 ? "warn" : "info",
              msg: "price refresh",
              updated: result.updated,
              failed: result.failed,
              skipped: result.skipped,
            });
          })
          .catch((err) => {
            // P9 / FW9: a failed refresh is never fatal. The last price stays,
            // with its date shown.
            log({ level: "error", msg: "price refresh threw", error: String(err) });
          });
      }
  };
  const housekeeping = setInterval(housekeepingTick, 6 * 60 * 60 * 1000);

  /*
   * DPDP · On a hosted instance: run erasure requests whose 48 hours are up,
   * close the consent of any AI connection that ended without a Disconnect
   * press (expired, revoked by the app), and drop security-log rows past
   * their retention. Hourly, so an erasure runs within an hour of falling
   * due rather than up to six. Outside any request, because erasing a
   * household switches foreign keys off and vacuums.
   */
  const privacyTick = () => {
    if (!config.hosted) return;
    try {
      const seclog = securityLog(db);
      const erasures = runDueErasures(db, seclog);
      for (const ended of closeEndedAiConsents(db)) {
        seclog.record("ai-disconnected", { memberId: ended.member_id, detail: `${ended.ref} ended` });
      }
      const pruned = pruneSecurityLog(db, config.hosted.securityLogDays);
      if (erasures.completed > 0 || erasures.held > 0) {
        log({ level: "info", msg: "erasure requests", completed: erasures.completed, held: erasures.held });
      }
      log({ level: "debug", msg: "privacy housekeeping", pruned });
    } catch (err) {
      log({ level: "error", msg: "privacy housekeeping failed", error: String(err) });
    }
  };
  const privacyTimer = setInterval(privacyTick, 60 * 60 * 1000);
  privacyTimer.unref();
  const privacyLead = setTimeout(privacyTick, 90 * 1000);
  privacyLead.unref();
  housekeeping.unref();
  // The leading run, a minute after listen — long enough not to compete with
  // startup, soon enough that a frequently-restarting box still verifies.
  const housekeepingLead = setTimeout(housekeepingTick, 60 * 1000);
  housekeepingLead.unref();

  // Weekly 18-11 #5 · Every price, every night at 00:00 IST, on every
  // instance including the demo (where the Refresh button only shows what
  // this fetched). Same ceilings as any refresh; nothing with assets off.
  const nightly = everyIstMidnight(() => {
    void nightlyPriceRefresh(db, config)
      .then((result) => {
        if (!result) return;
        recordJobRun(db, "price-refresh", result.failed > 0 ? "failed" : "ok",
          `${result.updated} updated, ${result.failed} failed, ${result.skipped} skipped`);
        log({
          level: result.failed > 0 ? "warn" : "info",
          msg: "nightly price refresh",
          updated: result.updated,
          failed: result.failed,
          skipped: result.skipped,
        });
      })
      .catch((err) => {
        log({ level: "error", msg: "nightly price refresh threw", error: String(err) });
      });
  });

  // FX-daily · Exchange rates at 04:00 IST, for every currency in use (none
  // fetched when nothing is foreign). A box that was off at four runs it a
  // minute after start instead of waiting a day.
  const runFx = () => {
    void dailyFxRefresh(db, config)
      .then((result) => {
        if (!result) return;
        log({
          level: result.failed.length > 0 ? "warn" : "info",
          msg: "daily exchange rates",
          updated: result.updated.length,
          failed: result.failed.length,
        });
      })
      .catch((err) => {
        log({ level: "error", msg: "daily exchange rates threw", error: String(err) });
      });
  };
  const fxDaily = everyIstAt(FX_HOUR_IST, runFx);
  if (fxRunMissed(db)) {
    const fxCatchUp = setTimeout(runFx, 60 * 1000);
    fxCatchUp.unref();
  }

  server.listen(config.port, config.host, () => {
    log({
      level: "info",
      msg: "listening",
      url: config.baseUrl,
      environment: config.environment,
      // F23.13: in production this must always read false.
      devLoginPresent: devLoginModulePresent(),
      devLoginEnabled: config.devLogin,
      demoMode: config.demoMode,
    });
    if (config.devLogin) {
      console.log("\n  ⚠  DEV_LOGIN is on — authentication is bypassed on this machine.\n");
    }
  });

  /*
   * OPS-4 · A stop is bounded. `server.close()` waits for every open
   * connection to finish, with no limit: one half-sent request (a phone that
   * lost signal mid-upload, or a socket held open on purpose) kept the process
   * alive, refusing new connections, until that client went away. Docker and
   * Fly then killed it, so the database was never closed the way this handler
   * means to; run bare, a restart could wait five minutes with the app down.
   *
   * Requests under way still drain normally. After STOP_GRACE_MS whatever is
   * left is dropped, the database is closed and the process exits. A second
   * signal exits at once, for the person at the keyboard who means it.
   */
  let stopping = false;
  let finished = false;
  const finish = (code: number) => {
    if (finished) return;
    finished = true;
    try {
      db.close();
    } catch (err) {
      log({ level: "error", msg: "could not close the database", error: String(err) });
    }
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stopping) {
        log({ level: "warn", msg: "second signal, exiting now", signal });
        finish(1);
        return;
      }
      stopping = true;
      log({ level: "info", msg: "shutting down", signal });
      certificates?.stop();
      nightly.stop();
      fxDaily.stop();
      const deadline = setTimeout(() => {
        log({ level: "warn", msg: "connections still open after the grace period, closing them", graceMs: STOP_GRACE_MS });
        server.closeAllConnections();
        httpsFrontend?.closeAllConnections();
        // Both servers' close callbacks follow; this is for one that does not.
        setTimeout(() => finish(0), 500);
      }, STOP_GRACE_MS);
      const plainClosed = new Promise<void>((done) => server.close(() => done()));
      /*
       * close() drops the connections idle at that moment. One that was busy
       * and has since been answered sits open on keep-alive for five more
       * seconds, so the idle ones are swept until none is left.
       */
      const sweep = setInterval(() => {
        server.closeIdleConnections();
        httpsFrontend?.closeIdleConnections();
      }, 200);
      void Promise.all([plainClosed, httpsFrontend?.close()]).then(() => {
        clearTimeout(deadline);
        clearInterval(sweep);
        finish(0);
      });
    });
  }
}

main();
