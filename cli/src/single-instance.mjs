// Per-machine single-instance lock for the interactive CLI.
// Binds an ephemeral 127.0.0.1 TCP listener with a random token before claiming
// the lockfile so stale locks from crashed or killed copies are safely cleared.

import { randomBytes } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { configFolder } from "./config.mjs";

const DEFAULT_KNOCK_TIMEOUT_MS = 1500;
const CORRUPT_GRACE_MS = 1000;
const MAX_ATTEMPTS = 24;

export function defaultLockPath() {
  return join(configFolder(), "instance.lock");
}

export function alreadyRunningMessage(holder) {
  return `HORMACHUELOS CLI is already running${holder?.pid ? ` (PID ${holder.pid})` : ""}. Only one instance can run at a time.`;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseHolder(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
    if (!Number.isInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535) return null;
    if (typeof parsed.token !== "string" || !parsed.token) return null;
    return {
      pid: parsed.pid,
      port: parsed.port,
      token: parsed.token,
      cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
      mode: typeof parsed.mode === "string" ? parsed.mode : "",
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : ""
    };
  } catch {
    return null;
  }
}

function readLockFile(lockPath) {
  let raw;
  try {
    raw = readFileSync(lockPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { kind: "missing" };
    return { kind: "corrupt", raw: "" };
  }
  const holder = parseHolder(raw);
  return holder ? { kind: "ok", holder } : { kind: "corrupt", raw };
}

function unlinkIfMatchingToken(lockPath, token) {
  try {
    const current = readLockFile(lockPath);
    if (current.kind === "ok" && current.holder.token === token) {
      unlinkSync(lockPath);
    }
  } catch {
    /* already removed */
  }
}

function unlinkIfStillCorrupt(lockPath, expectedRaw) {
  try {
    const raw = readFileSync(lockPath, "utf8");
    if (raw === expectedRaw && !parseHolder(raw)) {
      unlinkSync(lockPath);
    }
  } catch {
    /* already removed or replaced */
  }
}

function tryClaimLockFile(lockPath, holder) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const tmpPath = `${lockPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const payload = `${JSON.stringify(holder)}\n`;
  try {
    writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      linkSync(tmpPath, lockPath);
      return true;
    } catch (error) {
      const code = error?.code;
      if (code === "EEXIST") return false;
      if (code === "EXDEV" || code === "ENOTSUP" || code === "ENOSYS" || code === "EPERM") {
        try {
          const fd = openSync(lockPath, "wx", 0o600);
          try {
            writeFileSync(fd, payload, "utf8");
          } finally {
            closeSync(fd);
          }
          return true;
        } catch (wxError) {
          if (wxError?.code === "EEXIST") return false;
          throw wxError;
        }
      }
      throw error;
    }
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
  }
}

function listenLoopback(token) {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});

      let buf = "";
      let handled = false;
      const reply = () => {
        if (handled) return;
        handled = true;
        let ok = false;
        try {
          const msg = JSON.parse(buf.trim());
          ok = Boolean(msg && msg.token === token);
        } catch {
          ok = false;
        }
        if (!socket.destroyed) {
          socket.end(`${JSON.stringify({ ok, pid: process.pid, token: ok ? token : "", focused: false })}\n`);
        }
      };

      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (buf.length > 4096) {
          socket.destroy();
          return;
        }
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          buf = buf.slice(0, nl);
          reply();
        }
      });
      socket.once("end", () => {
        if (!handled && buf.trim()) reply();
      });
    });

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      server.unref();
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Failed to bind loopback IPC address"));
        return;
      }
      resolve({ server, port: addr.port, sockets });
    });
  });
}

function closeServer(server, sockets) {
  return new Promise((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
}

function knockHolder(holder, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const socket = connect({ host: "127.0.0.1", port: holder.port });
    socket.unref();
    const timer = setTimeout(() => {
      finish({ status: "timeout" });
      socket.destroy();
    }, timeoutMs);

    let buf = "";
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ op: "ping", token: holder.token })}\n`);
    });
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.length > 4096) {
        socket.destroy();
        finish({ status: "dead" });
        return;
      }
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      try {
        const res = JSON.parse(buf.slice(0, nl).trim());
        if (res?.ok === true && res?.token === holder.token) {
          finish({ status: "alive", focused: Boolean(res.focused) });
        } else {
          finish({ status: "dead" });
        }
      } catch {
        finish({ status: "dead" });
      }
      socket.end();
    });
    socket.once("error", (error) => {
      finish(error?.code === "ETIMEDOUT" ? { status: "timeout" } : { status: "dead" });
    });
    socket.once("close", () => {
      if (buf.trim()) {
        try {
          const res = JSON.parse(buf.trim());
          if (res?.ok === true && res?.token === holder.token) {
            finish({ status: "alive", focused: Boolean(res.focused) });
            return;
          }
        } catch {
          /* fall through */
        }
      }
      finish({ status: "dead" });
    });
  });
}

export async function acquireSingleInstance(options = {}) {
  const {
    lockPath = defaultLockPath(),
    mode = "cli",
    knockTimeoutMs = DEFAULT_KNOCK_TIMEOUT_MS
  } = options;
  const token = randomBytes(16).toString("hex");
  const { server, port, sockets } = await listenLoopback(token);

  const holder = {
    pid: process.pid,
    port,
    token,
    cwd: process.cwd(),
    mode,
    startedAt: new Date().toISOString()
  };

  let lastHolder;
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (tryClaimLockFile(lockPath, holder)) {
        let released = false;
        const onExit = () => {
          unlinkIfMatchingToken(lockPath, token);
        };
        process.once("exit", onExit);
        const release = async () => {
          if (released) return;
          released = true;
          process.off("exit", onExit);
          unlinkIfMatchingToken(lockPath, token);
          await closeServer(server, sockets);
        };
        return { acquired: true, lockPath, holder, release };
      }

      const existing = readLockFile(lockPath);
      if (existing.kind === "missing") continue;
      if (existing.kind === "corrupt") {
        let stale = true;
        try {
          stale = Date.now() - statSync(lockPath).mtimeMs > CORRUPT_GRACE_MS;
        } catch {
          continue;
        }
        if (stale) {
          unlinkIfStillCorrupt(lockPath, existing.raw);
        } else {
          await sleep(50);
        }
        continue;
      }

      lastHolder = existing.holder;
      const knock = await knockHolder(existing.holder, knockTimeoutMs);
      if (knock.status === "alive") {
        await closeServer(server, sockets);
        return { acquired: false, holder: existing.holder, focused: knock.focused };
      }
      if (knock.status === "timeout" && isPidAlive(existing.holder.pid)) {
        await closeServer(server, sockets);
        return { acquired: false, holder: existing.holder, focused: false };
      }

      unlinkIfMatchingToken(lockPath, existing.holder.token);
      await sleep(10);
    }

    await closeServer(server, sockets);
    const fallback = readLockFile(lockPath);
    return {
      acquired: false,
      holder: fallback.kind === "ok" ? fallback.holder : lastHolder,
      focused: false
    };
  } catch (error) {
    await closeServer(server, sockets);
    throw error;
  }
}
