/**
 * OPS-4 · A stop is bounded.
 *
 * The real server, in a child process, on a database of its own. A request
 * left half-sent used to hold SIGTERM for as long as the client cared to stay:
 * the process logged "shutting down", refused new connections and went on
 * running. Now a request under way still drains, anything left after eight
 * seconds is dropped, the database is closed, and a second signal exits at once.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, connect, type Socket } from "node:net";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MAIN = new URL("./main.ts", import.meta.url).pathname;

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const probe = createServer();
    probe.on("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => ok(port));
    });
  });
}

interface Running {
  child: ChildProcess;
  port: number;
  databasePath: string;
  lines: string[];
  exited: Promise<{ code: number | null; signal: string | null; at: number }>;
  cleanup(): void;
}

async function start(): Promise<Running> {
  const dir = mkdtempSync(join(tmpdir(), "pathayam-stop-"));
  const port = await freePort();
  const databasePath = join(dir, "pathayam.sqlite");
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", MAIN], {
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "development",
      DATA_DIR: dir,
      DATABASE_PATH: databasePath,
      HOST: "127.0.0.1",
      PORT: String(port),
      BASE_URL: `http://127.0.0.1:${port}`,
      LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: string[] = [];
  let buffered = "";
  let listening!: () => void;
  const ready = new Promise<void>((ok) => { listening = ok; });
  const read = (chunk: Buffer) => {
    buffered += chunk.toString();
    const parts = buffered.split("\n");
    buffered = parts.pop() ?? "";
    for (const line of parts) {
      lines.push(line);
      if (line.includes('"msg":"listening"')) listening();
    }
  };
  child.stdout!.on("data", read);
  child.stderr!.on("data", read);
  const exited = new Promise<Running["exited"] extends Promise<infer T> ? T : never>((ok) => {
    child.on("exit", (code, signal) => ok({ code, signal, at: Date.now() }));
  });
  const early = exited.then(() => { throw new Error(`the server exited before listening:\n${lines.join("\n")}`); });
  await Promise.race([ready, early]);
  early.catch(() => {});
  return {
    child, port, databasePath, lines, exited,
    cleanup() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function open(port: number): Promise<Socket> {
  return new Promise((ok, fail) => {
    const socket = connect(port, "127.0.0.1", () => ok(socket));
    socket.on("error", fail);
  });
}

/** Headers promising 1,000 bytes of body, and seven of them. */
function halfSent(port: number): string {
  return [
    "POST /auth/password HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    `Origin: http://127.0.0.1:${port}`,
    "Content-Type: application/x-www-form-urlencoded",
    "Content-Length: 1000",
    "", "email=a",
  ].join("\r\n");
}

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_ok, fail) => setTimeout(() => fail(new Error(what)), ms).unref())]);
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

function assertClosedCleanly(run: Running) {
  // SQLite's last clean close checkpoints the write-ahead log and removes it.
  assert.ok(!existsSync(`${run.databasePath}-wal`), "the write-ahead log was checkpointed and removed");
  const db = new DatabaseSync(run.databasePath);
  try {
    assert.equal((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
    assert.ok((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'members' ").get() as { n: number }).n > 0);
  } finally { db.close(); }
}

describe("OPS-4 · a stop is bounded", { timeout: 60_000 }, () => {
  test("a stalled connection holds SIGTERM for eight seconds, not for as long as it likes", async () => {
    const run = await start();
    let socket: Socket | null = null;
    try {
      socket = await open(run.port);
      socket.on("error", () => {});
      socket.write(halfSent(run.port));
      await pause(300);
      assert.ok(existsSync(`${run.databasePath}-wal`), "running, the database has its write-ahead log open");

      const sent = Date.now();
      run.child.kill("SIGTERM");
      const exit = await within(run.exited, 10_500, "still running 10 seconds after SIGTERM");
      const took = exit.at - sent;
      assert.equal(exit.code, 0, run.lines.join("\n"));
      assert.ok(took >= 7_000, `the request under way was given its time (${took} ms)`);
      assert.ok(took < 10_000, `inside Docker's ten seconds (${took} ms)`);
      assert.ok(run.lines.some((l) => l.includes('"msg":"shutting down"')));
      assert.ok(run.lines.some((l) => l.includes("connections still open after the grace period")));
      assertClosedCleanly(run);
    } finally {
      socket?.destroy();
      run.cleanup();
    }
  });

  test("a request under way when the signal comes is still answered, and the stop does not wait out the limit", async () => {
    const run = await start();
    let socket: Socket | null = null;
    try {
      socket = await open(run.port);
      socket.on("error", () => {});
      let answer = "";
      socket.on("data", (chunk) => { answer += chunk.toString(); });
      socket.write(halfSent(run.port));
      await pause(300);

      const sent = Date.now();
      run.child.kill("SIGTERM");
      await pause(700);
      // The other 993 bytes arrive, late but inside the limit.
      socket.write("&".padEnd(993, "x"));
      const exit = await within(run.exited, 6_000, "still running 6 seconds after SIGTERM");
      assert.match(answer, /^HTTP\/1\.1 \d{3} /, "the request was answered");
      assert.doesNotMatch(answer, /^HTTP\/1\.1 5/, answer.split("\r\n")[0]);
      assert.equal(exit.code, 0, run.lines.join("\n"));
      assert.ok(exit.at - sent < 5_000, `left as soon as the request was done (${exit.at - sent} ms)`);
      assert.ok(!run.lines.some((l) => l.includes("connections still open after the grace period")));
      assertClosedCleanly(run);
    } finally {
      socket?.destroy();
      run.cleanup();
    }
  });

  test("a new connection is refused once the stop has begun", async () => {
    const run = await start();
    let socket: Socket | null = null;
    try {
      socket = await open(run.port);
      socket.on("error", () => {});
      socket.write(halfSent(run.port));
      await pause(300);
      run.child.kill("SIGTERM");
      await pause(500);
      await assert.rejects(open(run.port), /ECONNREFUSED/);
      // And a second signal ends it at once.
      const again = Date.now();
      run.child.kill("SIGTERM");
      const exit = await within(run.exited, 3_000, "still running 3 seconds after the second signal");
      assert.ok(exit.at - again < 2_000);
      assert.equal(exit.code, 1);
      assert.ok(run.lines.some((l) => l.includes("second signal, exiting now")));
      assertClosedCleanly(run);
    } finally {
      socket?.destroy();
      run.cleanup();
    }
  });
});
