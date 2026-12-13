// Runs on a remote device host over `ssh <host> node -`, sent by the app (device/ssh.rs).
// Installs the pinned device helpers, starts them on loopback with fresh tokens,
// and prints one JSON line the app reads: ports, tokens, platforms.
// The app then reaches both ports through an `ssh -L` tunnel.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn, spawnSync } = require("child_process");

const HUB = ["expo-device-hub", "__HUB_VERSION__"];
const AGENT = ["agent-device", "__AGENT_VERSION__"];
const ROOT = path.join(os.homedir(), ".hormachuelos", "device");
// This app install's own state (hub, daemon, logs); the tools are shared.
const HOME = path.join(ROOT, "clients", "__CLIENT__");

function done(value) {
  process.stdout.write("HMDEVICE " + JSON.stringify(value) + "\n");
  process.exit(value.error ? 1 : 0);
}

function ensure([name, version]) {
  const dir = path.join(ROOT, "tools", name, version);
  const root = path.join(dir, "node_modules", name);
  const manifest = path.join(root, "package.json");
  const have = fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, "utf8")).version;
  if (have !== version) {
    fs.mkdirSync(dir, { recursive: true });
    // Its own package.json, or npm installs into whatever project is above.
    if (!fs.existsSync(path.join(dir, "package.json"))) fs.writeFileSync(path.join(dir, "package.json"), '{"private":true}\n');
    const npm = spawnSync("npm", ["install", `${name}@${version}`, "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, encoding: "utf8" });
    if (npm.status !== 0) done({ error: `Installing ${name} failed: ${(npm.stderr || npm.error || "").toString().slice(-500)}` });
  }
  const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
  return path.join(root, typeof pkg.bin === "string" ? pkg.bin : pkg.bin[name]);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = require("net").createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function ready(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/readyz", timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => req.destroy());
  });
}

// Stop the hub this install started last time, if that pid is still a hub
// (after a restart the number may belong to something else).
function stopOld(file) {
  try {
    const { pid } = JSON.parse(fs.readFileSync(file, "utf8"));
    const command = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout || "";
    if (command.includes("expo-device-hub")) process.kill(pid);
  } catch {}
}

async function main() {
  if (process.platform === "win32") done({ error: "Windows computers cannot be device hosts. Use a Mac (for iOS) or Linux." });
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 20) done({ error: `Node ${process.versions.node} is too old on this host; install Node 20 or newer.` });
  fs.mkdirSync(HOME, { recursive: true });
  const hubCli = ensure(HUB);
  const agentCli = ensure(AGENT);

  const pidFile = path.join(HOME, "hub.json");
  stopOld(pidFile);
  const hubPort = await freePort();
  const args = [hubCli, "--port", String(hubPort), "--host", "127.0.0.1", "--require-token", "--hide-sidebar", "--hide-boot-device"];
  for (const origin of ["http://tauri.localhost"]) args.push("--cors-origin", origin, "--frame-ancestor", origin);
  const platforms = process.platform === "darwin" ? ["android", "ios"] : ["android"];
  if (process.platform !== "darwin") args.push("--platform", "android");
  // scrcpy's video turns with the screen, and its touch points follow it.
  args.push("--stream-source", "scrcpy");
  const logPath = path.join(HOME, "hub.log");
  // The hub prints its own token into this log: only this user may read it.
  const log = fs.openSync(logPath, "w", 0o600);
  const hub = spawn(process.execPath, args, {
    env: (({ EXPO_DEVICE_HUB_SESSION_TOKEN, ...rest }) => rest)(process.env),
    stdio: ["ignore", log, log],
    detached: true,
  });
  hub.unref();
  fs.writeFileSync(pidFile, JSON.stringify({ pid: hub.pid, port: hubPort }));
  // The hub makes its own token and prints it once, in its "Local:" link.
  const printedToken = () => {
    const m = /[?&]token=([A-Za-z0-9._~-]+)/.exec(fs.readFileSync(logPath, "utf8"));
    return m ? m[1] : null;
  };
  const deadline = Date.now() + 45000;
  let hubToken = null;
  while (!(await ready(hubPort)) || !(hubToken = printedToken())) {
    if (Date.now() > deadline) done({ error: "The device hub did not start: " + fs.readFileSync(logPath, "utf8").replace(/token=[A-Za-z0-9._~-]+/g, "token=<token>").slice(-500) });
    await new Promise((r) => setTimeout(r, 300));
  }

  // agent-device starts its own daemon on first use; over HTTP so the tunnel can reach it.
  const state = path.join(HOME, "agent-device");
  const env = {
    ...process.env,
    AGENT_DEVICE_DAEMON_SERVER_MODE: "http",
    AGENT_DEVICE_DAEMON_TRANSPORT: "http",
    // The app reaches it through a tunnel and cannot restart it: never idle out.
    AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "0",
  };
  spawnSync(process.execPath, [agentCli, "daemon", "stop", "--state-dir", state], { env, stdio: "ignore" });
  const probe = spawnSync(process.execPath, [agentCli, "devices", "--json", "--state-dir", state], { env, encoding: "utf8", timeout: 120000 });
  let daemon = null;
  try {
    daemon = JSON.parse(fs.readFileSync(path.join(state, "daemon.json"), "utf8"));
  } catch {}
  if (!daemon || !daemon.token) done({ error: "agent-device did not start: " + (probe.stderr || "").slice(-500) });
  done({ hubPort, hubToken, daemonPort: daemon.httpPort || daemon.port, daemonToken: daemon.token, platforms });
}

main().catch((err) => done({ error: String((err && err.stack) || err) }));
