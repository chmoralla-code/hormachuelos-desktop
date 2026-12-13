// Start the installed app as Chrome starts its native host, and print what it says.
import { spawn } from "node:child_process";

const exe = process.argv[2];
const child = spawn(exe, ["chrome-extension://diamkehnddfpdnoanahhhffojpjobipg/", "--parent-window=0"], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
let buffer = Buffer.alloc(0);
child.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (buffer.length < 4 + length) break;
    console.log("frame:", buffer.subarray(4, 4 + length).toString());
    buffer = buffer.subarray(4 + length);
  }
});
child.stderr.on("data", (chunk) => console.log("stderr:", chunk.toString().trim()));
child.on("exit", (code) => console.log("host exited, code", code));
setTimeout(() => {
  console.log("alive after 6s:", child.exitCode === null);
  child.stdin.end();
  setTimeout(() => { if (child.exitCode === null) child.kill(); process.exit(0); }, 1500);
}, 6000);
