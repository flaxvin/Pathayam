/**
 * OPS-6 · The hourly wake asks each on-demand instance for /healthz twice,
 * about 100 seconds apart, so a machine just started is not counted idle
 * before its 60-second housekeeping tick (the backup) and its 90-second
 * privacy tick (due erasures) have run.
 *
 * The workflow's own script is run here, against two local servers, with the
 * gap shortened by the one variable the script reads for it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";

const workflow = readFileSync(new URL("../../.github/workflows/wake.yml", import.meta.url), "utf8");

/** The step's `run: |` block, with its indentation taken off. */
function script(): string {
  const body = workflow.split("        run: |\n")[1]!;
  return body.split("\n").map((line) => line.replace(/^ {10}/, "")).join("\n");
}

function instance(status = 200): Promise<{ server: Server; port: number; hits: { at: number; url: string }[] }> {
  const hits: { at: number; url: string }[] = [];
  const server = createServer((req, res) => {
    hits.push({ at: Date.now(), url: req.url ?? "" });
    res.writeHead(status).end("{}");
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => {
    ok({ server, port: (server.address() as { port: number }).port, hits });
  }));
}

function run(env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    execFile("bash", ["-e", "-c", script()], { env: { PATH: process.env.PATH ?? "", ...env }, timeout: 30_000 },
      (error, stdout, stderr) => ok({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
  });
}

test("OPS-6 · each instance is asked twice, the second time after the gap, and named only by position", async () => {
  const a = await instance();
  const b = await instance();
  try {
    const result = await run({
      WAKE_URLS: `http://127.0.0.1:${a.port}/\nhttp://127.0.0.1:${b.port}`,
      WAKE_SECOND_AFTER: "2",
    });
    assert.equal(result.code, 0, result.out);
    for (const one of [a, b]) {
      assert.deepEqual(one.hits.map((h) => h.url), ["/healthz", "/healthz"]);
      const apart = one.hits[1]!.at - one.hits[0]!.at;
      assert.ok(apart >= 1_000 && apart < 6_000, `second request ${apart} ms after the first`);
    }
    assert.deepEqual(result.out.trim().split("\n"), [
      "instance 1 answered", "instance 2 answered", "instance 1 answered again", "instance 2 answered again",
    ]);
    assert.doesNotMatch(result.out, /127\.0\.0\.1|http/);
  } finally {
    a.server.close();
    b.server.close();
  }
});

test("OPS-6 · an instance that fails is reported by position, and the others are still asked twice", async () => {
  const down = await instance(404);
  const up = await instance();
  try {
    const result = await run({
      WAKE_URLS: `http://127.0.0.1:${down.port} http://127.0.0.1:${up.port}`,
      WAKE_SECOND_AFTER: "0",
    });
    assert.equal(result.code, 1);
    assert.equal(up.hits.length, 2);
    assert.match(result.out, /::error::instance 1 \(entry 1 of WAKE_URLS\) did not answer \(curl exit \d+\)/);
    assert.match(result.out, /::error::instance 1 \(entry 1 of WAKE_URLS\) did not answer the second request/);
    assert.match(result.out, /instance 2 answered again/);
    assert.doesNotMatch(result.out, /127\.0\.0\.1|http/);
  } finally {
    down.server.close();
    up.server.close();
  }
});

test("OPS-6 · nothing listed: a warning, and no request", async () => {
  const result = await run({ WAKE_URLS: " \n" });
  assert.equal(result.code, 0);
  assert.match(result.out, /::warning::WAKE_URLS is empty/);
});

test("OPS-6 · as committed: 100 seconds, a secret, and no address in the log", () => {
  assert.match(workflow, /gap="\$\{WAKE_SECOND_AFTER:-100\}"/);
  assert.match(workflow, /WAKE_URLS: \$\{\{ secrets\.WAKE_URLS \}\}/);
  assert.doesNotMatch(workflow, /vars\.WAKE_URLS/);
  assert.doesNotMatch(workflow, /WAKE_SECOND_AFTER:\s*\$\{\{/, "the gap is not set from outside in the workflow");
  assert.doesNotMatch(workflow, /echo[^\n]*\$(url|base|1)\b/, "the run log must not print an instance's address");
  // Room for the gap and a slow start on every instance.
  assert.match(workflow, /timeout-minutes: 15/);
});
