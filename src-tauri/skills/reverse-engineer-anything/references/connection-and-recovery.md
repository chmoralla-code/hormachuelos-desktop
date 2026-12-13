# Connection and task recovery

Read this guide only for an observed connection, command, approval or provider
blocker. Keep the user's target and question in view. Explain what prevented the
operation and the next useful step; after repair, continue the investigation.

In HORMACHUELOS, REA runs as the **REA connector** (Customize -> Connectors),
started by the app with `npx -y rea-agents@6.5.0 mcp`. Its tools appear as
`mcp__rea__<tool>`. Never run `rea setup` or `rea-agents setup` here: it
registers REA with other AI apps on this PC and does nothing for this one.

## Choose the remedy from the observed failure

| Observation | Meaning and next step |
| --- | --- |
| No `mcp__rea__` tools in the run | The connector is not added, is switched off, or is still starting. Ask the user to add **REA (reverse engineering)** in Customize -> Connectors, or switch it on, wait for Connected, and send the request again. A first start downloads REA and can take about a minute. |
| The connector shows Problem | Read the error under it in Customize -> Connectors. "npx is not recognized" or a Node version message means Node.js 22.19+ (or 24.11+) is missing - the user installs it from nodejs.org and restarts the app. Otherwise ask the user to press Retry on the connector. |
| "that connector is not connected right now" | The server stopped mid-run. Ask the user to press Retry on the connector, then repeat only the failed call. |
| The user denied an approval | Do not retry the same call. Say what the step would have done and ask whether to continue another way. |
| A call timed out | Native decompilation of a large program can be slow. Ask a narrower question (one function, one module) or use `detail: "summary"`, instead of repeating the same call. |
| REA returns `provider_unavailable` or an unavailable tool entry | Read that operation's provider diagnostics or `binary_session.result.tool_availability`. Expand each group's tool names and inherit the shared client requirements unless overridden. Use the operation's availability, reason, and remediation; a complete tool catalog does not imply every operation is available. |
| A result ends with `"truncated": true` | HORMACHUELOS cut a long result. Treat it as incomplete; use the retained parent Evidence ID with `inspect_analysis_view` for a smaller view. |

Static JavaScript and ordinary ZIP inventory need neither Hopper nor Ghidra.
HAR inspection is offline and does not require a live browser. Native
decompilation, Android analysis and firmware extraction have their own
bring-your-own prerequisites (Ghidra and Java; JADX MCP JAR and Java 17+;
Binwalk/Unblob on Linux). A tool's location is read from environment variables
such as `REA_JADX_MCP_JAR`; set as a Windows user variable, it reaches the
connector after the app restarts. Use supported inventory/static evidence when
it answers part of the question, and name the unavailable evidence separately.
Do not install a prerequisite unless the user asks. Do not substitute another
target. Label observations from ordinary shell tools as such; only actual REA
output supplies REA Evidence.

## Approval is the app's, not REA's

REA tools have no permission handshake of their own. HORMACHUELOS decides
which steps ask first: in Ask for approval every REA step asks, and in Approve
for me the steps REA does not mark read-only ask - launching a target,
extraction, runtime capture. A denied step stays denied; do not rewrite it as
another tool to get around the answer.

## Continue through the CLI

When the connector cannot start but Node.js works, a JavaScript tree or ASAR
can still be read with `run_command`. Save complete Evidence to a file before
reading a view:

```bash
npx -y rea-agents@6.5.0 analyze-javascript-application C:/absolute/path/to/app --json > app-evidence.json
```

Read the file in parts with `read_file`; CLI JavaScript JSON is complete and can
be very large, so never print it to the console. Keep the version pinned at
6.5.0. These commands do not set up the connector or install an analysis
engine. Native CLI analysis still requires its selected engine, and all CLI
operations run with the user's own permissions.
