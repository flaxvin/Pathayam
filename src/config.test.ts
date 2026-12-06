import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  loadConfig, productionIndicators, assertDevLoginSafeAgainstData, UnsafeConfiguration, assertDemoModeSafeAgainstData,
  InvalidConfiguration,
} from "./config.ts";

const base = { DATA_DIR: "/tmp/budget-test" };

describe("R38.3 · the dev login bypass refuses to start near production", () => {
  test("starts happily on a development machine", () => {
    const config = loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: "http://localhost:8080" });
    assert.equal(config.devLogin, true);
    assert.deepEqual(productionIndicators(config), []);
  });

  test("allows a homelab LAN address, which is still development", () => {
    const config = loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: "http://192.168.1.40:8080" });
    assert.equal(config.devLogin, true);
  });

  test("refuses when NODE_ENV is production", () => {
    assert.throws(
      () => loadConfig({ ...base, DEV_LOGIN: "true", NODE_ENV: "production", BASE_URL: "http://localhost:8080" }),
      (err: unknown) =>
        err instanceof UnsafeConfiguration && /NODE_ENV is 'production'/.test(err.message),
    );
  });

  test("refuses on a public hostname", () => {
    assert.throws(
      () => loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: "https://pathayam.example.com" }),
      (err: unknown) =>
        err instanceof UnsafeConfiguration && /public hostname/.test(err.message),
    );
  });

  test("refuses when real Google credentials are configured", () => {
    assert.throws(
      () =>
        loadConfig({
          ...base,
          DEV_LOGIN: "true",
          BASE_URL: "http://localhost:8080",
          GOOGLE_CLIENT_ID: "1234.apps.googleusercontent.com",
        }),
      (err: unknown) => err instanceof UnsafeConfiguration && /OAuth/.test(err.message),
    );
  });

  test("refuses when the database holds more than a seed dataset", () => {
    const config = loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: "http://localhost:8080" });
    assert.doesNotThrow(() => assertDevLoginSafeAgainstData(config, 40));
    assert.throws(
      () => assertDevLoginSafeAgainstData(config, 5_000),
      (err: unknown) => err instanceof UnsafeConfiguration && /5000 transactions/.test(err.message),
    );
  });

  test("none of those indicators matter when the bypass is off", () => {
    const config = loadConfig({
      ...base,
      NODE_ENV: "production",
      BASE_URL: "https://pathayam.example.com",
      GOOGLE_CLIENT_ID: "real",
      GOOGLE_CLIENT_SECRET: "secret",
    });
    assert.equal(config.devLogin, false);
    assert.doesNotThrow(() => assertDevLoginSafeAgainstData(config, 100_000));
  });

  test("SECURITY-OPS-27 · refuses alongside the other real doors: OIDC and passwords", () => {
    // A homelab on a LAN address behind its own identity provider is
    // development-shaped by hostname, and still has people who sign in.
    const lan = { ...base, DEV_LOGIN: "true", BASE_URL: "http://192.168.1.10:8080" };
    assert.throws(
      () => loadConfig({ ...lan, OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "x", OIDC_CLIENT_SECRET: "y" }),
      (err: unknown) => err instanceof UnsafeConfiguration && /OpenID Connect/.test(err.message),
    );
    assert.throws(
      () => loadConfig({ ...lan, LOCAL_LOGIN: "1" }),
      (err: unknown) => err instanceof UnsafeConfiguration && /LOCAL_LOGIN/.test(err.message),
    );
  });

  test("SECURITY-OPS-27 · the IPv6 loopback is a local address", () => {
    const config = loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: "http://[::1]:8080" });
    assert.deepEqual(productionIndicators(config), []);
  });
  test("DEBUG-WEB-2 · a public name that merely begins like a LAN address is public", () => {
    for (const url of [
      "https://10.example.com", "https://192.168.example.com", "https://172.16.pathayam.example",
    ]) {
      assert.throws(
        () => loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: url }),
        (err: unknown) => err instanceof UnsafeConfiguration && /public hostname/.test(err.message),
        url,
      );
    }
    // The real addresses are still local.
    for (const url of ["http://10.0.0.5:8080", "http://172.20.1.2", "http://192.168.0.1"]) {
      assert.deepEqual(productionIndicators(loadConfig({ ...base, DEV_LOGIN: "true", BASE_URL: url })), [], url);
    }
  });
  test("is off by default (R38.2)", () => {
    assert.equal(loadConfig(base).devLogin, false);
  });
});

describe("SECURITY-OPS-27 · LOG_LEVEL is read, not cast", () => {
  test("case is forgiven, and unset falls back to the environment's default", () => {
    assert.equal(loadConfig({ ...base, LOG_LEVEL: "INFO" }).logLevel, "info");
    assert.equal(loadConfig({ ...base, LOG_LEVEL: " Warn " }).logLevel, "warn");
    assert.equal(loadConfig({ ...base }).logLevel, "debug");
    assert.equal(loadConfig({ ...base, LOG_LEVEL: "", NODE_ENV: "production" }).logLevel, "info");
  });

  test("an unknown level stops the process rather than logging everything", () => {
    assert.throws(
      () => loadConfig({ ...base, LOG_LEVEL: "verbose" }),
      (err: unknown) => err instanceof InvalidConfiguration && /debug, info, warn, error/.test(err.message),
    );
  });
});

/*
 * DEBUG-WEB-9 · SESSION_DAYS=3000000 put the expiry past year 9999, where the
 * date string sorts before today and every new session expired on arrival;
 * 99999999 threw on the first sign-in. Ten years is the most it takes.
 */
describe("DEBUG-WEB-9 · SESSION_DAYS is bounded at startup", () => {
  test("up to ten years is taken as given", () => {
    assert.equal(loadConfig({ ...base, SESSION_DAYS: "3650" }).sessionDays, 3650);
    assert.equal(loadConfig({ ...base, SESSION_DAYS: " 7 " }).sessionDays, 7);
    assert.equal(loadConfig({ ...base, SESSION_DAYS: "" }).sessionDays, 30);
  });

  for (const value of ["3000000", "99999999", "3651", "0", "-5", "1.5", "a month"]) {
    test(`'${value}' stops the process and says what it takes`, () => {
      assert.throws(
        () => loadConfig({ ...base, SESSION_DAYS: value }),
        (err: unknown) => err instanceof InvalidConfiguration && /SESSION_DAYS/.test(err.message) && /3650/.test(err.message),
      );
    });
  }
});

describe("defaults", () => {
  test("carry the documented decisions", () => {
    const config = loadConfig(base);
    assert.equal(config.sessionDays, 30); // Q22
    assert.equal(config.features.multiCurrency, false); // Q18: ₹ only
    assert.equal(config.features.loans, true);
    assert.equal(config.environment, "development");
  });

  test("strip a trailing slash from the base URL so redirects do not double up", () => {
    assert.equal(loadConfig({ ...base, BASE_URL: "https://x.example.com/" }).baseUrl, "https://x.example.com");
  });
});

describe("R38 · demo mode is a separate bypass with its own guards", () => {
  const base = { ...process.env, DATA_DIR: "/tmp/x", BASE_URL: "https://pathayam.example.com" };

  test("off by default, so a household deployment is untouched", () => {
    assert.equal(loadConfig({ ...base }).demoMode, false);
  });

  test("it may run on a public hostname, unlike the development bypass", () => {
    // This is the whole difference between the two: DEV_LOGIN refuses anywhere
    // production-shaped, and a public demo is production-shaped by definition.
    assert.doesNotThrow(() => loadConfig({ ...base, DEMO_MODE: "true" }));
    assert.throws(() => loadConfig({ ...base, DEV_LOGIN: "true" }), UnsafeConfiguration);
  });

  test("two bypasses at once is refused rather than resolved by precedence", () => {
    assert.throws(
      () => loadConfig({ ...base, DEMO_MODE: "true", DEV_LOGIN: "true", BASE_URL: "http://localhost:8080" }),
      UnsafeConfiguration,
    );
  });

  test("it refuses a database that somebody actually uses", () => {
    const config = loadConfig({ ...base, DEMO_MODE: "true" });
    assert.doesNotThrow(() =>
      assertDemoModeSafeAgainstData(config, { gmailConnections: 0, statementIdentities: 0, passwords: 0, googleLinks: 0 }));

    // A connected mailbox or a saved PAN cannot be explained away as demo data,
    // and demo mode opens the front door to anyone who can reach the URL.
    assert.throws(
      () => assertDemoModeSafeAgainstData(config, { gmailConnections: 1, statementIdentities: 0, passwords: 0, googleLinks: 0 }),
      /real use/,
    );
    assert.throws(
      () => assertDemoModeSafeAgainstData(config, { gmailConnections: 0, statementIdentities: 1, passwords: 0, googleLinks: 0 }),
      /real use/,
    );
  });

  test("the refusal names the setting that is actually set", () => {
    // Telling an operator to unset DEV_LOGIN when DEMO_MODE is the problem
    // sends them looking for something that is not there.
    const config = loadConfig({ ...base, DEMO_MODE: "true" });
    assert.throws(
      () => assertDemoModeSafeAgainstData(config, { gmailConnections: 1, statementIdentities: 0, passwords: 0, googleLinks: 0 }),
      (err: Error) => err.message.includes("DEMO_MODE") && !err.message.includes("DEV_LOGIN"),
    );
  });

  test("SECURITY-OPS-26 · it refuses a deployment that has a real way in", () => {
    // A household that switched DEMO_MODE on by mistake: production, a public
    // hostname, and its own sign-in configured. /demo/enter would hand the
    // ledger to anyone, so it must not start.
    for (const extra of [
      { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" },
      { OIDC_ISSUER: "https://auth.example.org", OIDC_CLIENT_ID: "id", OIDC_CLIENT_SECRET: "secret" },
      { LOCAL_LOGIN: "1" },
    ]) {
      assert.throws(
        () => loadConfig({ ...base, DEMO_MODE: "true", NODE_ENV: "production", ...extra }),
        (err: Error) => err instanceof UnsafeConfiguration && err.message.includes("DEMO_MODE"),
        JSON.stringify(extra),
      );
    }
    // The public demo itself configures none of them, and still starts.
    assert.doesNotThrow(() => loadConfig({ ...base, DEMO_MODE: "true", NODE_ENV: "production" }));
  });

  test("SECURITY-OPS-26 · it refuses a database whose members sign in for real", () => {
    const config = loadConfig({ ...base, DEMO_MODE: "true" });
    assert.throws(
      () => assertDemoModeSafeAgainstData(config,
        { gmailConnections: 0, statementIdentities: 0, passwords: 2, googleLinks: 0 }),
      /password.*real use/,
    );
    assert.throws(
      () => assertDemoModeSafeAgainstData(config,
        { gmailConnections: 0, statementIdentities: 0, passwords: 0, googleLinks: 1 }),
      /Google account.*real use/,
    );
  });

  test("with demo mode off, the data guard does nothing at all", () => {
    const config = loadConfig({ ...base });
    assert.doesNotThrow(() =>
      assertDemoModeSafeAgainstData(config, { gmailConnections: 9, statementIdentities: 9, passwords: 0, googleLinks: 0 }));
  });
});

describe("R38.6a · view-as is an operator tool, not a household feature", () => {
  const base = { ...process.env, DATA_DIR: "/tmp/x", BASE_URL: "https://pathayam.example.com" };

  test("off by default", () => {
    // A personal budget a partner can step into is not a separate budget, so
    // the default had to change once budgets stopped being shared.
    assert.equal(loadConfig({ ...base }).adminDebug, false);
  });

  test("on only when the operator says so", () => {
    assert.equal(loadConfig({ ...base, ADMIN_DEBUG: "true" }).adminDebug, true);
  });

  test("it is not tied to the demo or the development bypass", () => {
    // Three separate switches, so enabling a demo never quietly enables the
    // ability to read somebody else's budget.
    assert.equal(loadConfig({ ...base, DEMO_MODE: "true" }).adminDebug, false);
    assert.equal(loadConfig({ ...base, ADMIN_DEBUG: "true" }).demoMode, false);
  });
});

describe("OPS-5 · the app's own HTTPS does not trust proxy headers", () => {
  const own = {
    BASE_URL: "https://budget.example.com", TLS_ACME_DOMAIN: "budget.example.com", CLOUDFLARE_API_TOKEN: "tok",
  };

  test("TLS_ACME_DOMAIN with TRUST_PROXY on refuses to start, and says which to change", () => {
    for (const on of ["true", "1", "yes", "on", "TRUE"]) {
      assert.throws(
        () => loadConfig({ ...own, TRUST_PROXY: on }),
        (e: unknown) => e instanceof InvalidConfiguration
          && /TLS_ACME_DOMAIN and TRUST_PROXY are both on/.test(e.message)
          && /set TRUST_PROXY=false/.test(e.message)
          && /empty TLS_ACME_DOMAIN instead/.test(e.message),
        on,
      );
    }
  });

  test("either one alone starts as before", () => {
    for (const off of [undefined, "", "false", "0"]) {
      const config = loadConfig({ ...own, ...(off === undefined ? {} : { TRUST_PROXY: off }) });
      assert.equal(config.trustProxy, false);
      assert.equal(config.tls?.domains[0], "budget.example.com");
    }
    const proxied = loadConfig({ BASE_URL: "https://budget.example.com", TRUST_PROXY: "true" });
    assert.equal(proxied.trustProxy, true);
    assert.equal(proxied.tls, null);
    // An empty TLS_ACME_DOMAIN is unset, as .env.example leaves it.
    assert.equal(loadConfig({ BASE_URL: "https://budget.example.com", TRUST_PROXY: "true", TLS_ACME_DOMAIN: "" }).tls, null);
  });
});
