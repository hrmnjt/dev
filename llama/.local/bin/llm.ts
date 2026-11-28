// Controls the host llama.cpp router service: a LaunchAgent that runs
// llama-router.ts. Model downloads, loading and unloading belong to Pi's /llama
// command. Usage: llm <command>; `llm help` lists them.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LABEL = "com.hrmnjt.llama-server";
const DOMAIN = `gui/${process.getuid?.()}`;
const SERVICE = `${DOMAIN}/${LABEL}`;
const PLIST = path.join(os.homedir(), `.config/llama/${LABEL}.plist`);
const ROUTER = process.env.LLAMA_ROUTER_URL || "http://127.0.0.1:8080";
const LOG = path.join(os.homedir(), "Library/Logs/llama-server.log");
const USAGE = `usage: llm <command>

Manage the host llama.cpp router service. Model downloads, loading, and
unloading belong to Pi's /llama command; this controller intentionally does not
duplicate that workflow.

commands:
  start         Bootstrap the LaunchAgent for this login session and wait for
                http://127.0.0.1:8080/health. Safe to run when already started.
  restart       Bootstrap when stopped, or use launchctl kickstart -k when the
                service is registered. Loaded models are unloaded by a restart.
  stop          Stop the router and unregister its LaunchAgent. This also
                unloads every model worker and releases its model memory.
  status        Show whether launchd registered the service, router health, and
                the loaded/unloaded state of every discovered model.
  models        Print each model ID and its loaded/unloaded state.
  logs [lines]  Follow the router log, initially showing 100 lines or the
                supplied positive line count. Stop following with Ctrl+C.
  help          Show this help.

common workflow:
  1. After login or a Mac restart:  llm start
  2. Check the router:               llm status
  3. In Pi, download/load models:    /llama
  4. In Pi, select the loaded model: /model
  5. Inspect timing or failures:     llm logs
  6. When local inference is done:   unload the model with /llama

notes:
  - Closing Pi does not stop the router or unload a model.
  - An idle router keeps only modest service state; model weights and KV caches
    are allocated by workers only after a model is loaded through /llama.
  - Prefer /llama over direct curl load/unload calls because Pi provides live
    progress, cancellation, and protection when other models are loaded.
  - If start reports that the router is unhealthy, run \`llm restart\`, then
    inspect \`llm logs\` if health does not recover.`;

// Runs launchctl on this terminal and stops if it fails.
function launchctl(...args: string[]): void {
  const status = spawnSync("launchctl", args, { stdio: "inherit" }).status;
  if (status !== 0) process.exit(status ?? 1);
}
const bootstrapped = () =>
  spawnSync("launchctl", ["print", SERVICE], { stdio: "ignore" }).status === 0;
async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`${ROUTER}/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function waitForRouter(): Promise<number> {
  process.stdout.write("Waiting for llama.cpp router");
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await healthy()) {
      console.log(`\nRouter ready at ${ROUTER}`);
      return 0;
    }
    process.stdout.write(".");
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.error(`\nRouter did not become healthy; inspect ${LOG}`);
  return 1;
}

async function start(): Promise<number> {
  if (bootstrapped()) {
    console.log(`${LABEL} is already bootstrapped`);
    if (await healthy()) {
      console.log(`Router healthy at ${ROUTER}`);
      return 0;
    }
    console.error("Router is not healthy; restart it with: llm restart");
    return 1;
  }
  if (!fs.statSync(PLIST, { throwIfNoEntry: false })?.isFile()) {
    console.error(`llm: LaunchAgent plist not found at ${PLIST}`);
    console.error("llm: deploy it from the repository with: just stowall");
    return 1;
  }
  launchctl("bootstrap", DOMAIN, PLIST);
  console.log(`Bootstrapped ${LABEL}`);
  return waitForRouter();
}

async function restart(): Promise<number> {
  if (!bootstrapped()) return start();
  launchctl("kickstart", "-k", SERVICE);
  console.log(`Restarted ${LABEL}`);
  return waitForRouter();
}

function stop(): number {
  if (bootstrapped()) {
    launchctl("bootout", SERVICE);
    console.log(`Stopped ${LABEL}`);
  } else console.log(`${LABEL} is not bootstrapped`);
  return 0;
}

async function models(): Promise<number> {
  if (!(await healthy())) {
    console.error(`llm: router is not healthy at ${ROUTER}; run: llm start`);
    return 1;
  }
  const response = await fetch(`${ROUTER}/models`);
  if (!response.ok) {
    console.error(`llm: ${ROUTER}/models answered ${response.status}`);
    return 1;
  }
  const { data } = (await response.json()) as {
    data?: { id: string; status?: { value?: string } }[];
  };
  if (!data?.length) console.log("No models discovered");
  else {
    console.log(`${"STATUS".padEnd(12)} MODEL`);
    for (const model of data)
      console.log(`${(model.status?.value ?? "unknown").padEnd(12)} ${model.id}`);
  }
  return 0;
}

async function status(): Promise<number> {
  if (bootstrapped()) {
    console.log(`launchd: bootstrapped (${SERVICE})`);
    const printed = spawnSync("launchctl", ["print", SERVICE], { encoding: "utf8" }).stdout;
    for (const line of printed.split("\n")) {
      if (/^\s*(state|pid|last exit code) = /.test(line)) console.log(`  ${line.trimStart()}`);
    }
  } else console.log("launchd: not bootstrapped");
  if (!(await healthy())) {
    console.log(`router:  unavailable (${ROUTER})`);
    return 0;
  }
  console.log(`router:  healthy (${ROUTER})\n\nModels:`);
  return models();
}

function logs(lines = "100"): number | Promise<number> {
  if (!/^\d+$/.test(lines) || lines === "0") {
    console.error("llm: log line count must be a positive integer");
    return 2;
  }
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.closeSync(fs.openSync(LOG, "a"));
  // Node cannot replace itself with tail, so pass on whatever stops this command.
  const tail = spawn("tail", ["-n", lines, "-f", LOG], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => tail.kill(signal));
  }
  return new Promise(resolve => tail.on("close", code => resolve(code ?? 0)));
}

const [command, argument] = process.argv.slice(2);
if (command === "start") process.exitCode = await start();
else if (command === "restart") process.exitCode = await restart();
else if (command === "stop") process.exitCode = stop();
else if (command === "status") process.exitCode = await status();
else if (command === "models") process.exitCode = await models();
else if (command === "logs") process.exitCode = await logs(argument);
else if (["help", "-h", "--help"].includes(command)) console.log(USAGE);
else {
  console.error(USAGE);
  process.exitCode = 2;
}
