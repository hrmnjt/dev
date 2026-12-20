// Runs once per boot, as root in the guest, before any agent starts. The
// launcher pipes this file to the image's Node, so changing it needs no image
// rebuild:
//
//   node --input-type=module-typescript - boot '<plan as JSON>'
//
// A failing stage prints "boot stage: <name>" and then why, and exits with the
// failing program's status. The launcher stops the launch on any failure.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

type Plan = {
  // An IANA zone name, checked by the launcher.
  timezone: string;
  // Absent for setup-token, which mounts nothing and keeps no state.
  project?: { hostname: string; home: string; workspace: string; mounts: string[] };
};
type Result = { status: number | null; stdout: string; stderr: string };
// Runs a program as the agent. `input` is its stdin; without one it gets /dev/null.
type AsAgent = (argv: string[], input?: Buffer) => Result;

class Failed extends Error {
  status: number;
  constructor(message: string, status = 1) {
    super(message);
    this.status = status;
  }
}
const run = (command: string, args: string[], input?: Buffer): Result => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr || result.error?.message || "",
  };
};
const must = (result: Result): Result => {
  if (result.status === 0) return result;
  throw new Failed((result.stderr || result.stdout).trim(), result.status ?? 1);
};
// As `ln -sfn`: replaces whatever has that name, and links inside it when it
// is a real directory.
function relink(target: string, name: string): void {
  if (fs.lstatSync(name, { throwIfNoEntry: false })?.isDirectory())
    name = path.join(name, path.basename(target));
  fs.rmSync(name, { force: true });
  fs.symlinkSync(target, name);
}

// The image stays on UTC; local time comes from config.json.
function localTime(timezone: string): void {
  const zone = `/usr/share/zoneinfo/${timezone}`;
  if (!fs.statSync(zone, { throwIfNoEntry: false })?.isFile())
    throw new Failed(`no zoneinfo for ${timezone}`);
  relink(zone, "/etc/localtime");
  fs.writeFileSync("/etc/timezone", `${timezone}\n`);
}

// Gondolin shows host owners, such as the Mac's UID 501, which Git's ownership
// check refuses to UID 1000. bindfs re-exports the same guarded providers as
// UID 1000; it grants no new host paths or permissions.
// Gondolin has already bind-mounted each target, and Debian's bindfs uses
// libfuse 2, which refuses a non-empty mountpoint without `nonempty` and
// without `big_writes` sends every 4 KiB of a write to the host on its own.
// Gondolin under krun reopens a file by path for each write, so a file created
// read-only, as Git creates every object and pack, could never be filled in.
// `--create-with-perms=u+w` creates it owner-writable instead.
function reexport(target: string): void {
  must(
    run("/usr/bin/bindfs", [
      "--force-user=1000",
      "--force-group=1000",
      "--create-with-perms=u+w",
      "-o",
      "allow_other,nonempty,big_writes",
      "/mnt/agent-host" + target,
      target,
    ]),
  );
}

// Restores the image's recorded setuid/setgid/sticky and writable modes (see
// Dockerfile). A path that no longer exists, for example under tmpfs, is skipped.
function restoreModes(): void {
  for (const line of fs.readFileSync("/etc/agent-image-modes", "utf8").split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    try {
      fs.chmodSync(line.slice(tab + 1), Number.parseInt(line.slice(0, tab), 8));
    } catch {
      // Gone since the image was built.
    }
  }
}

// Gondolin leaves the hostname "(none)", which sudo warns it cannot resolve.
// localhost must also resolve from /etc/hosts, never from synthetic DNS.
function nameMachine(hostname: string): void {
  must(run("hostname", [hostname]));
  let hosts = "";
  try {
    hosts = fs.readFileSync("/etc/hosts", "utf8");
  } catch {
    // No hosts file yet.
  }
  const loopback = /\blocalhost\b/.test(hosts)
    ? ""
    : "127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\n";
  fs.appendFileSync("/etc/hosts", `${loopback}127.0.1.1\t${hostname}\n`);
}

// Claude reads its instructions and themes from its state directory and its
// settings as managed settings: each is a link to the read-only served copy.
function linkConfig(home: string): void {
  for (const directory of [
    `${home}/claude-state`,
    `${home}/.cache`,
    `${home}/.local/share`,
    "/etc/claude-code",
  ])
    fs.mkdirSync(directory, { recursive: true });
  relink("/etc/agent-config/claude/CLAUDE.md", `${home}/claude-state/CLAUDE.md`);
  relink("/etc/agent-config/claude/themes", `${home}/claude-state/themes`);
  relink("/etc/agent-config/claude/skills", `${home}/claude-state/skills`);
  relink("/etc/agent-config/claude/settings.json", "/etc/claude-code/managed-settings.json");
}

// The agent must be UID 1000, able to use its workspace and home, and unable
// to write the read-only paths. Those writes must actually fail, not merely be
// configured read-only.
export function probeAccess(
  asAgent: AsAgent,
  { uid, writable, readOnly }: { uid: string; writable: string[]; readOnly: string[] },
): void {
  const actual = must(asAgent(["id", "-u"])).stdout.trim();
  if (actual !== uid) throw new Failed(`the agent runs as UID ${actual}, not ${uid}`);
  for (const directory of writable)
    for (const flag of ["-r", "-w"])
      if (asAgent(["test", flag, directory]).status !== 0)
        throw new Failed(`the agent cannot use ${directory} (test ${flag})`);
  for (const directory of readOnly)
    if (asAgent(["touch", path.join(directory, ".write-probe")]).status === 0)
      throw new Failed(`the agent can write ${directory}, which must be read-only`);
}

// Chromium ignores the system CA bundle and reads trust from the user's NSS
// database, here given Gondolin's CA. Root reads the CA; certutil runs as the
// agent, so UID 1000 owns the database. The guest home is shared host state:
// create the database once (a parallel first boot may win the race), then
// replace the entry by name, since NSS refuses a changed CA under an existing
// name. `-f /dev/null` answers NSS password prompts: without it, -N on an
// existing database loops forever with no terminal. Only -A reads stdin.
export function trustCa(asAgent: AsAgent, database: string, caFile: string): void {
  const ca = fs.readFileSync(caFile);
  const name = "gondolin-mitm-ca";
  const exists = () => fs.existsSync(path.join(database, "cert9.db"));
  const certutil = (args: string[], input?: Buffer) =>
    asAgent(["certutil", ...args, "-f", "/dev/null", "-d", `sql:${database}`], input);
  const umask = process.umask(0o077);
  try {
    must(asAgent(["mkdir", "-p", database]));
    if (!exists()) {
      const created = certutil(["-N", "--empty-password"]);
      if (created.status !== 0 && !exists()) must(created);
    }
    certutil(["-D", "-n", name]); // Nothing to delete on a first boot.
    must(certutil(["-A", "-n", name, "-t", "C,,"], ca));
  } finally {
    process.umask(umask);
  }
}

function boot(plan: Plan): void {
  const stage = (name: string, work: () => void) => {
    try {
      work();
    } catch (error) {
      console.error(`boot stage: ${name}\n${error instanceof Error ? error.message : error}`);
      process.exit(error instanceof Failed ? error.status : 1);
    }
  };
  // sandboxd starts every command as root; agent-enter drops to UID 1000.
  const asAgent: AsAgent = (argv, input) => run("/usr/local/bin/agent-enter", argv, input);
  stage("guest timezone setup", () => localTime(plan.timezone));
  if (!plan.project) return;
  const { hostname, home, workspace, mounts } = plan.project;
  for (const target of mounts) stage(`bindfs ${target}`, () => reexport(target));
  stage("guest mode restore", restoreModes);
  stage("guest hostname setup", () => nameMachine(hostname));
  stage("guest state/config setup", () => linkConfig(home));
  stage("non-root access/write-denial probes", () =>
    probeAccess(asAgent, {
      uid: "1000",
      writable: [workspace, home],
      readOnly: ["/etc/agent-config", `${home}/.pi`, `${home}/.claude`],
    }),
  );
  // A failure stops launch like every stage: the guide promises this trust, and
  // a silently untrusted session would push agents back to disabling
  // certificate checks in project code.
  stage("Chromium CA trust", () =>
    trustCa(asAgent, `${home}/.pki/nssdb`, "/etc/gondolin/mitm/ca.crt"),
  );
}

if (process.argv[2] === "boot") boot(JSON.parse(process.argv[3]));
