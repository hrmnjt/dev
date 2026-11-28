#!/usr/bin/env node
// Read-only inspection of this Mac's deployed setup: commands, Brewfile
// packages, Stow links, Git identity, Pi, the agent VM launcher, AeroSpace and
// GitHub sign-in. It repairs nothing. Usage: doctor.ts [--verbose|-v]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
if (args.some(arg => arg !== "--verbose" && arg !== "-v")) {
  console.error(`usage: ${process.argv[1]} [--verbose|-v]`);
  process.exit(2);
}
const verbose = args.length > 0 || process.env.DOCTOR_VERBOSE === "true";
const root = path.resolve(import.meta.dirname, "..");
const home = os.homedir();
const started = Date.now();
const counts = { PASSED: 0, FAILED: 0, WARNING: 0 };

function report(status: keyof typeof counts, label: string, details: string[] = []): void {
  counts[status]++;
  console.log(`  ${label.padEnd(54)} ${status}`);
  for (const line of details) console.log(`      ${line}`);
}
const pass = (label: string) => report("PASSED", label);
const warn = (label: string, details?: string[]) => report("WARNING", label, details);
const fail = (label: string, details?: string[]) => report("FAILED", label, details);

// Runs a command and captures what it prints; --verbose shows both.
function run(command: string, commandArgs: string[], env: Record<string, string> = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  const stdout = (result.stdout ?? "").trim();
  const output = `${stdout}\n${(result.stderr ?? "").trim()}`.trim();
  if (verbose) {
    console.log(`      command: ${command} ${commandArgs.join(" ")}`);
    for (const line of output.split("\n")) if (line) console.log(`      ${line}`);
  }
  return { ok: result.status === 0, stdout, output };
}
function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep looking.
    }
  }
}
// Whether two paths reach the same file once links are followed.
function sameFile(a: string, b: string): boolean {
  try {
    const [first, second] = [fs.statSync(a), fs.statSync(b)];
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}
const isLink = (file: string) =>
  fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
function entries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
function parses(json: string): boolean {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}

function hostCommands(): void {
  const expected =
    "aerospace agent-vm borders brew claude fzf gh git gondolin jq just lazygit nvim node npm pi qemu-system-aarch64 rg starship stow uv zsh";
  const missing = expected.split(" ").filter(name => !onPath(name));
  if (missing.length === 0) pass("Expected host commands");
  else fail(`Expected host commands (missing: ${missing.join(" ")})`);
}

function brewfile(): void {
  if (!onPath("brew")) return fail("Brew bundle (brew unavailable)");
  if (run("brew", ["bundle", "check", `--file=${path.join(root, "Brewfile")}`]).ok) {
    pass("Brewfile packages");
  } else fail("Brewfile packages (run: brew bundle install)");
}

// Every file of every Stow package must be reachable under $HOME through a
// link into this checkout. An older deployment may link a parent directory
// instead of the file (tree folding); either form counts.
function stowLinks(): void {
  const skipped = new Set(["README.md", ".gitignore", ".stow-local-ignore"]);
  const problems: string[] = [];
  function inspect(dir: string, deployed: string): void {
    for (const entry of entries(dir)) {
      const source = path.join(dir, entry.name);
      const target = path.join(deployed, entry.name);
      if (entry.name === "node_modules") continue;
      if (entry.isDirectory()) inspect(source, target);
      if (!(entry.isFile() || entry.isSymbolicLink()) || skipped.has(entry.name)) continue;
      let link = target;
      while (!isLink(link) && link !== path.dirname(link)) link = path.dirname(link);
      if (!isLink(link)) problems.push(`missing link: ${target}`);
      else if (!fs.existsSync(target)) problems.push(`dangling link: ${target}`);
      else if (!sameFile(target, source)) problems.push(`wrong link target: ${target}`);
    }
  }
  for (const entry of entries(root)) {
    if (entry.isDirectory() && !/^[_.]/.test(entry.name))
      inspect(path.join(root, entry.name), home);
  }
  if (problems.length === 0) pass("Stow deployment links");
  else fail(`Stow deployment links (${problems.length} problem(s); run: just stowall)`, problems);
}

function gitIdentity(): void {
  const personal = path.join(root, "git/.config/git/config.personal");
  const expected = run("git", ["config", "--file", personal, "--get", "user.email"]).stdout;
  const actual = run("git", ["-C", root, "config", "--includes", "--get", "user.email"]).stdout;
  if (expected && actual === expected) pass("Deployed Git identity for this checkout");
  else fail("Deployed Git identity for this checkout");
}

function pi(): void {
  const agent = path.join(home, ".pi/agent");
  const settings = path.join(agent, "settings.json");
  if (fs.existsSync(settings) && parses(fs.readFileSync(settings, "utf8"))) {
    pass("Pi runtime settings");
  } else fail("Pi runtime settings");

  if (fs.existsSync(path.join(agent, "extensions/gondolin.ts"))) {
    pass("Pi Gondolin extension deployment");
  } else fail("Pi Gondolin extension missing (run: just stowall)");

  // Zsh functions and aliases aren't visible here; pi/README.md covers type -a.
  const command = onPath("pi");
  if (command && sameFile(command, path.join(agent, "bin/pi"))) {
    pass("pi on PATH is Pi's installer command");
  } else warn("pi on PATH isn't Pi's installer command (see pi/README.md#deploy)");

  // Pi auto-loads every global extension. Only this checkout's Stow links are
  // reviewed, so anything else is reported. Pi loads a file directly and a
  // directory only through an entry point.
  const deployed = path.join(agent, "extensions");
  const tracked = path.join(root, "pi/.pi/agent/extensions");
  const unmanaged: string[] = [];
  for (const { name } of entries(deployed)) {
    if (name.startsWith(".")) continue;
    const entry = /\.(ts|js)$/.test(name)
      ? ""
      : ["index.ts", "index.js", "package.json"].find(file =>
          fs.existsSync(path.join(deployed, name, file)),
        );
    if (entry === undefined) continue;
    const loaded = path.join(deployed, name, entry);
    if (!sameFile(loaded, path.join(tracked, name, entry))) {
      unmanaged.push(`unmanaged extension: ${loaded}`);
    }
  }
  if (unmanaged.length === 0) pass("Pi auto-discovered extensions");
  else {
    warn(`Pi auto-loads ${unmanaged.length} unmanaged extension(s) (see pi/README.md)`, unmanaged);
  }
}

// The launcher's own doctor prints only status and expiry, never token values.
function agentVm(): void {
  const config = path.join(home, ".config/gondolin");
  const cli = path.join(config, "cli.mjs");
  if (!fs.existsSync(cli)) return fail("Shared Gondolin launcher missing (see gondolin/README.md)");
  const result = run(process.execPath, [cli, "doctor"], { AGENT_VM_CONFIG: config });
  if (result.ok) return pass("Gondolin image marker and Keychain credentials (not VM proof)");
  warn("Gondolin setup incomplete (run: agent-vm doctor)");
  for (const line of result.output.split("\n")) if (line.startsWith("WARN ")) warn(line.slice(5));
}

function aerospace(): void {
  if (!onPath("aerospace")) return fail("AeroSpace configuration (aerospace unavailable)");
  const result = run("aerospace", ["config", "--get", "mode.main.binding", "--json"]);
  if (result.ok && parses(result.stdout)) pass("AeroSpace configuration");
  else fail("AeroSpace configuration");
}

function github(): void {
  if (!onPath("gh")) return warn("GitHub CLI authentication unavailable (gh missing)");
  if (run("gh", ["auth", "status"]).ok) pass("GitHub CLI authentication");
  else warn("GitHub CLI authentication unavailable");
}

console.log("\n=============================== host checks ===============================");
if (process.platform === "darwin") {
  for (const check of [
    hostCommands,
    brewfile,
    stowLinks,
    gitIdentity,
    pi,
    agentVm,
    aerospace,
    github,
  ]) {
    check();
  }
} else warn("Host checks skipped (not running on macOS)");
const seconds = Math.round((Date.now() - started) / 1000);
console.log(
  `\n================ ${counts.PASSED} passed, ${counts.FAILED} failed, ${counts.WARNING} warnings in ${seconds}s ================`,
);
if (counts.FAILED > 0) {
  if (!verbose) console.log("Re-run with: just doctor --verbose");
  process.exitCode = 1;
}
