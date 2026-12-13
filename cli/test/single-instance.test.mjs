import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { acquireSingleInstance, alreadyRunningMessage } from "../src/single-instance.mjs";

const SINGLE_INSTANCE_URL = new URL("../src/single-instance.mjs", import.meta.url).href;

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "horma-cli-lock-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function reserveUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function getDeadPid() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", () => resolve(child.pid));
  });
}

test("acquireSingleInstance allows one holder, blocks a second, and re-allows after release", async () => {
  await withTempDir(async (dir) => {
    const lockPath = join(dir, "instance.lock");
    const first = await acquireSingleInstance({ lockPath, mode: "cli" });
    assert.equal(first.acquired, true);
    assert.equal(existsSync(lockPath), true);

    try {
      const second = await acquireSingleInstance({ lockPath, mode: "cli" });
      assert.equal(second.acquired, false);
      assert.equal(second.holder?.pid, process.pid);
      assert.match(alreadyRunningMessage(second.holder), new RegExp(`PID ${process.pid}`));
    } finally {
      await first.release();
    }

    assert.equal(existsSync(lockPath), false);
    const third = await acquireSingleInstance({ lockPath, mode: "cli" });
    assert.equal(third.acquired, true);
    await third.release();
  });
});

test("concurrent acquireSingleInstance callers produce exactly one winner", async () => {
  await withTempDir(async (dir) => {
    const lockPath = join(dir, "instance.lock");
    const results = await Promise.all([
      acquireSingleInstance({ lockPath, mode: "cli" }),
      acquireSingleInstance({ lockPath, mode: "cli" }),
      acquireSingleInstance({ lockPath, mode: "cli" }),
    ]);

    const winners = results.filter((r) => r.acquired);
    const losers = results.filter((r) => !r.acquired);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 2);
    for (const loser of losers) {
      assert.equal(loser.holder?.pid, process.pid);
    }

    await winners[0].release();
    assert.equal(existsSync(lockPath), false);
  });
});

test("stale locks from dead PID, reused PID with closed port, and old corrupt files are reclaimed", async () => {
  await withTempDir(async (dir) => {
    const lockPath = join(dir, "instance.lock");
    const unusedPort = await reserveUnusedPort();
    const deadPid = await getDeadPid();

    // 1. Dead PID + closed port
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, port: unusedPort, token: "dead-token", cwd: dir, mode: "cli", startedAt: "old" }),
    );
    const afterDead = await acquireSingleInstance({ lockPath, mode: "cli" });
    assert.equal(afterDead.acquired, true);
    await afterDead.release();

    // 2. Live PID (simulating OS PID reuse) + closed port
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, port: unusedPort, token: "reused-pid-token", cwd: dir, mode: "cli", startedAt: "old" }),
    );
    const afterReuse = await acquireSingleInstance({ lockPath, mode: "cli" });
    assert.equal(afterReuse.acquired, true);
    await afterReuse.release();

    // 3. Old corrupt lockfile
    writeFileSync(lockPath, "{not-valid-json");
    const past = new Date(Date.now() - 5000);
    utimesSync(lockPath, past, past);
    const afterCorrupt = await acquireSingleInstance({ lockPath, mode: "cli" });
    assert.equal(afterCorrupt.acquired, true);
    await afterCorrupt.release();
  });
});

test("cross-process lock blocks a second process until the holder exits or is killed", async () => {
  await withTempDir(async (dir) => {
    const lockPath = join(dir, "instance.lock");
    const script = `
      import { acquireSingleInstance } from ${JSON.stringify(SINGLE_INSTANCE_URL)};
      const lock = await acquireSingleInstance({ lockPath: ${JSON.stringify(lockPath)}, mode: "cli" });
      if (!lock.acquired) process.exit(2);
      process.stdout.write("READY\\n");
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      await new Promise((resolve, reject) => {
        let out = "";
        let err = "";
        const timer = setTimeout(() => reject(new Error(`child timed out: ${out} ${err}`)), 8000);
        child.stderr.on("data", (chunk) => { err += chunk.toString(); });
        child.stdout.on("data", (chunk) => {
          out += chunk.toString();
          if (out.includes("READY")) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`child exited early (${code}): ${err}`));
        });
      });

      const blocked = await acquireSingleInstance({ lockPath, mode: "cli" });
      assert.equal(blocked.acquired, false);
      assert.equal(blocked.holder?.pid, child.pid);

      const exited = new Promise((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exited;

      const reclaimed = await acquireSingleInstance({ lockPath, mode: "cli" });
      assert.equal(reclaimed.acquired, true);
      await reclaimed.release();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  });
});
