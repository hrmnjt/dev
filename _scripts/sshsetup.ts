#!/usr/bin/env node
// Sets up the GitHub SSH key on a Mac: creates or reuses the dated key, puts a
// managed Keychain block at the top of ~/.ssh/config, loads the key into the
// agent and copies its public half. Usage: sshsetup.ts [existing-key-path]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BEGIN = "# BEGIN hrmnjt-dev GitHub Keychain";
const END = "# END hrmnjt-dev GitHub Keychain";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
// Runs a command on this terminal and stops the setup if it fails.
function run(command: string, args: string[], input?: Buffer): void {
  const result = spawnSync(command, args, {
    input,
    stdio: [input ? "pipe" : "inherit", "inherit", "inherit"],
  });
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

const args = process.argv.slice(2);
if (args.length > 1 || args[0] === "--help") {
  console.log(`Usage: ${process.argv[1]} [existing-key-path]`);
  process.exit(args.length > 1 ? 2 : 0);
}
const ssh = path.join(os.homedir(), ".ssh");
const now = new Date();
const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  .map(part => String(part).padStart(2, "0"))
  .join("");
const key = path.resolve(args[0] ?? path.join(ssh, `id_ed25519_github_${stamp}`));
fs.mkdirSync(ssh, { recursive: true });
fs.chmodSync(ssh, 0o700);

if (isFile(key)) {
  if (!isFile(`${key}.pub`)) fail(`Public key missing for ${key}; restore it before setup.`);
  console.log(`Reusing key at ${key}`);
} else {
  console.log(`Generating SSH key at ${key}...`);
  const comment = `${os.userInfo().username}@${os.hostname().split(".")[0]}`;
  run("ssh-keygen", ["-t", "ed25519", "-a", "100", "-f", key, "-C", comment]);
}

// A leading, managed host block makes the Keychain options effective even when
// a prior Host * block sets them otherwise. Host * restores the original global
// scope, while every host entry of the user's (including IdentityFile) stays.
const config = path.join(ssh, "config");
const lines = isFile(config) ? fs.readFileSync(config, "utf8").split("\n") : [];
if (lines.at(-1) === "") lines.pop();
const kept: string[] = [];
let owned = false;
let balanced = true;
for (const line of lines) {
  if (line === BEGIN || line === END) {
    if (owned !== (line === END)) balanced = false;
    owned = line === BEGIN;
  } else if (!owned) kept.push(line);
}
if (owned || !balanced) {
  fail(`Unbalanced managed Keychain markers in ${config}; leaving it unchanged.`);
}
const hasGithub = kept.some(line => {
  const [keyword, ...hosts] = line.trim().split(/\s+/);
  return keyword.toLowerCase() === "host" && hosts.includes("github.com");
});
const block = [BEGIN, "Host github.com", "  AddKeysToAgent yes", "  UseKeychain yes"];
if (!hasGithub) {
  block.push(`  IdentityFile "${key.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`);
}
const updated = `${[...block, "Host *", END, ...kept].join("\n")}\n`;
// A symlinked config is a deployed dotfile: write through the link. Otherwise
// replace the file in one step.
if (fs.lstatSync(config, { throwIfNoEntry: false })?.isSymbolicLink()) {
  fs.writeFileSync(config, updated);
} else {
  const draft = `${config}.updated.${process.pid}`;
  try {
    fs.writeFileSync(draft, updated, { mode: 0o600, flag: "wx" });
    fs.renameSync(draft, config);
  } finally {
    fs.rmSync(draft, { force: true });
  }
}
fs.chmodSync(config, 0o600);
if (hasGithub) {
  console.log(
    "Existing GitHub IdentityFile settings preserved; update them manually if choosing this key.",
  );
}

// ssh-add exits 1 for a reachable empty agent and 2 for an unreachable one.
if ((spawnSync("ssh-add", ["-l"], { stdio: "ignore" }).status ?? 2) > 1) {
  const agent = spawnSync("ssh-agent", ["-s"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (agent.status !== 0) fail("ssh-agent did not start.");
  const settings = agent.stdout.matchAll(/\b(SSH_AUTH_SOCK|SSH_AGENT_PID)=("?)([^";]*)\2;/g);
  for (const [, name, , value] of settings) process.env[name] = value;
  console.log(`Agent pid ${process.env.SSH_AGENT_PID}`);
}
run("ssh-add", ["--apple-use-keychain", key]);
run("pbcopy", [], fs.readFileSync(`${key}.pub`));
console.log(`
Public key copied to clipboard!
Add it to GitHub: https://github.com/settings/keys
Store passphrase in Bitwarden
Test with: ssh -T git@github.com`);
