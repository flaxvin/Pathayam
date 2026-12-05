/** TD3 nit · Settings → Your devices names a browser and system, not the raw user-agent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeDevice } from "./sessions.ts";

test("common browsers read as browser on system", () => {
  const cases: [string, string][] = [
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome on Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari on iPhone"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge on Windows"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Mac"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1", "Chrome on iPhone"],
  ];
  for (const [ua, want] of cases) assert.equal(describeDevice(ua), want, ua);
});

test("no user-agent, or a script's, still reads as something short", () => {
  assert.equal(describeDevice(null), "Unknown device");
  assert.equal(describeDevice("curl/8.5.0"), "curl/8.5.0");
  assert.ok(describeDevice("x".repeat(200)).length <= 41);
});
