#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parsePreview, agentCommand, agyAuthDirectory } from "./policy.ts";
import { buildImage, requireImage } from "./image.ts";
import { keepAwake } from "./caffeinate.ts";
import { credentialStatus } from "./credentials.ts";
import { createSession } from "./session.ts";
import { loadGondolin } from "./sdk.ts";

// Node's setRawMode(true) leaves OPOST/ONLCR enabled on the host PTY, so every
// bare \n a raw-mode guest TUI (like agy) emits as cursor-down (cud1) becomes
// \r\n and slams the cursor to column 0. The guest PTY already handles OPOST
// for cooked programs, so disable it on the host while attached.
function setOutputPostprocess(enabled: boolean): boolean {
  try {
    execFileSync("stty", [enabled ? "opost" : "-opost"], {
      stdio: ["inherit", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

export function launchOptions(argv) {
  const args = [...argv];
  let preview;
  if (args[0] === "--preview") {
    preview = parsePreview(args[1] ?? "");
    args.splice(0, 2);
  }
  if (args[0] === "--") args.shift();
  return { preview, args };
}
// Pi has no launcher: its installer owns `pi`, and the Gondolin extension
// starts the VM. Claude and Antigravity run inside session VMs from here.
export async function main(argv = process.argv.slice(2)) {
  const [agent, ...rest] = argv;
  if (!agent || ["--help", "help"].includes(agent)) {
    console.log(
      "agent-vm build docker|podman\nagent-vm doctor\nclaude [--preview PORT] [Claude options]\nclaude setup-token  # throwaway VM, no host mounts or supplied credentials\nagy [--preview PORT] [Antigravity options]\nagy login | agy logout  # throwaway VM, no workspace mounted",
    );
    return 0;
  }
  if (agent === "build") {
    await buildImage(rest[0]);
    return 0;
  }
  if (agent === "doctor") {
    let warnings = 0;
    try {
      await loadGondolin();
      console.log("PASS pinned Gondolin dependency");
    } catch (error) {
      warnings++;
      console.log("WARN " + error.message);
    }
    try {
      requireImage();
      console.log("PASS pinned Gondolin image marker (boot not tested)");
    } catch (error) {
      warnings++;
      console.log("WARN " + error.message);
    }
    for (const status of credentialStatus()) {
      console.log(status.level.toUpperCase() + " " + status.message);
      if (status.level !== "pass") warnings++;
    }
    return warnings ? 1 : 0;
  }
  const { preview, args } = launchOptions(rest);
  const setupToken = agent === "claude" && args.length === 1 && args[0] === "setup-token";
  const agyAuth = agent === "agy" && (args[0] === "login" || args[0] === "logout");
  if (setupToken && preview) throw new Error("setup-token cannot publish previews.");
  if (agyAuth && preview) throw new Error("agy login/logout cannot publish previews.");
  const command = setupToken
    ? ["/usr/local/bin/claude", "setup-token"]
    : agyAuth && args[0] === "login"
      ? args.some(a => ["--no-browser", "--status", "-h", "--help"].includes(a))
        ? ["/usr/local/bin/agy", ...args]
        : ["/usr/local/bin/agy", "login", "--no-browser", ...args.slice(1)]
      : agyAuth
        ? ["/usr/local/bin/agy", ...args]
        : agentCommand(agent, args);
  let session;
  let exitCode;
  let rawOutput = false;
  const awake = keepAwake();
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    session = await createSession({
      agent,
      preview,
      setupToken,
      authOnly: agyAuth,
      signal: controller.signal,
    });
    if (session.ingress)
      console.error(
        `Preview: ${session.env.AGENT_PREVIEW_URL} (guest port ${preview}; loopback only)`,
      );
    const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const proc = session.exec(command, {
      pty: terminal,
      stdin: terminal ? true : process.stdin,
      signal: controller.signal,
      stdout: terminal ? "pipe" : "inherit",
      stderr: terminal ? "pipe" : "inherit",
    });
    if (terminal) {
      proc.attach(process.stdin, process.stdout, process.stderr);
      rawOutput = setOutputPostprocess(false);
      // Only after attach: listening earlier starts the output before the
      // terminal is piped, and the terminal never sees it.
      proc.stdout.on("data", awake.read);
    }
    const result = await proc;
    exitCode = result.exitCode;
    return exitCode;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (rawOutput) setOutputPostprocess(true);
    awake.close();
    await session?.close();
    if (
      agyAuth &&
      args[0] === "logout" &&
      exitCode === 0 &&
      !args.some(a => a === "-h" || a === "--help")
    )
      fs.rmSync(agyAuthDirectory(), { recursive: true, force: true });
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main()
    .then(code => {
      process.exitCode = code;
    })
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
