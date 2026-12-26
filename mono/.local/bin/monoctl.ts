// Controls mono on this Mac: two LaunchAgents, `serve` (the installed mono's
// web app on 127.0.0.1:8321) and `tunnel` (cloudflared, publishing it behind
// Cloudflare Access). The tunnel's LaunchAgent runs `monoctl run tunnel`, so
// that cloudflared never starts unless its config makes it verify the sign-in.
// Usage: monoctl <command> [serve|tunnel]; `monoctl help` lists them.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const DOMAIN = `gui/${process.getuid?.()}`;
// In the order they start. They stop in the other order.
const SERVICES = {
  serve: { label: "com.hrmnjt.mono", log: "mono.log" },
  tunnel: { label: "com.hrmnjt.mono-tunnel", log: "mono-tunnel.log" },
};
type Name = keyof typeof SERVICES;
const NAMES = Object.keys(SERVICES) as Name[];
const service = (name: Name) => `${DOMAIN}/${SERVICES[name].label}`;
const plist = (name: Name) =>
  path.join(HOME, "Library/LaunchAgents", `${SERVICES[name].label}.plist`);
const logFile = (name: Name) => path.join(HOME, "Library/Logs", SERVICES[name].log);

const MONO = path.join(HOME, ".local/bin/mono");
const APP = path.join(process.env.XDG_DATA_HOME || path.join(HOME, ".local/share"), "mono/app");
const REPOSITORY = "https://github.com/hrmnjt/mono";
const LOCAL = "http://127.0.0.1:8321/";
const TUNNEL_CONFIG = path.join(HOME, ".cloudflared/config.yml");
const METRICS = "127.0.0.1:20241";
const USAGE = `usage: monoctl <command> [serve|tunnel]

mono on this Mac as two LaunchAgents: \`serve\`, the installed mono's web app on
127.0.0.1:8321, and \`tunnel\`, the Cloudflare Tunnel that publishes it behind
Cloudflare Access. Without a name, a command applies to both.

commands:
  start     Turn on, now and at every login. The tunnel is refused unless
            ~/.cloudflared/config.yml makes cloudflared check the sign-in.
  stop      Turn off, and keep off at login until started again.
  restart   Restart what is loaded, and start what is not.
  status    What launchd says, whether mono and the tunnel answer, the
            installed revision, and whether the sign-in is in front.
  logs      Follow the logs in ~/Library/Logs. Stop with Ctrl+C.
  upgrade   Install mono, or bring it up to its current main, then restart
            serve if it is loaded.
  help      Show this help.

common workflow:
  1. Once, after \`just stowall\`:           monoctl upgrade, mono init, monoctl start
  2. After a pull request merges in mono:  monoctl upgrade
  3. To take mono off the internet:        monoctl stop tunnel
  4. When it does not answer:              monoctl status, then monoctl logs`;

// --- The sign-in check ---------------------------------------------------------
//
// mono refuses a tunnelled request that carries no sign-in token, but it does
// not verify the token. cloudflared does, and only when the ingress rule has an
// `access` block. Without that block, anyone who reaches the tunnel past the
// sign-in can send a made-up token. So the tunnel is not started unless every
// rule that publishes a service has the block. This reads the block-style YAML
// that mono's README gives; whatever it cannot follow counts as not checked.

type Line = { indent: number; text: string };
type Rule = { host: string; published: boolean; checked: boolean };

// The file as indented lines, without comments and blank lines. Nothing when a
// line is indented with a tab, which YAML does not allow.
function lines(yaml: string): Line[] | undefined {
  const out: Line[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    const kept = raw.replace(/(^|\s)#.*$/, "").trimEnd();
    const text = kept.trimStart();
    if (!text) continue;
    if (kept.slice(0, kept.length - text.length).includes("\t")) return undefined;
    out.push({ indent: kept.length - text.length, text });
  }
  return out;
}

const unquoted = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, "$2");
// What follows `key:` on a line, or nothing when the line is not that key.
function value(line: Line, key: string): string | undefined {
  if (line.text !== `${key}:` && !line.text.startsWith(`${key}: `)) return undefined;
  return unquoted(line.text.slice(key.length + 1));
}
// The lines nested under block[at].
function under(block: Line[], at: number): Line[] {
  const out: Line[] = [];
  for (let i = at + 1; i < block.length && block[i].indent > block[at].indent; i++) {
    out.push(block[i]);
  }
  return out;
}
// Where a mapping's lines hold the key: its index, -1 when it is absent, and
// -2 when it is written twice, since which of the two counts is not ours to say.
function only(block: Line[], key: string): number {
  const found = block.flatMap((line, i) =>
    line.indent === block[0].indent && value(line, key) !== undefined ? [i] : [],
  );
  return found.length === 1 ? found[0] : found.length ? -2 : -1;
}

// Whether a rule tells cloudflared to verify the sign-in: an `access` block
// with `required: true`, a team name and at least one audience tag.
function checksSignIn(rule: Line[]): boolean {
  const origin = only(rule, "originRequest");
  if (origin < 0 || value(rule[origin], "originRequest") !== "") return false;
  const inOrigin = under(rule, origin);
  const access = inOrigin.length ? only(inOrigin, "access") : -1;
  if (access < 0 || value(inOrigin[access], "access") !== "") return false;
  const inAccess = under(inOrigin, access);
  if (!inAccess.length) return false;
  const [required, team, tags] = ["required", "teamName", "audTag"].map(key => only(inAccess, key));
  if (required < 0 || team < 0 || tags < 0) return false;
  if (!/^required:\s+true$/.test(inAccess[required].text)) return false;
  if (!value(inAccess[team], "teamName") || value(inAccess[tags], "audTag") !== "") return false;
  // The tags are a list below the key, indented or level with it.
  const listed: string[] = [];
  for (const line of inAccess.slice(tags + 1)) {
    if (line.indent < inAccess[tags].indent || !line.text.startsWith("- ")) break;
    listed.push(unquoted(line.text.slice(2)));
  }
  return listed.length > 0 && listed.every(Boolean);
}

// Every ingress rule of a cloudflared config, in order. Nothing when the file
// has no ingress list, or one this cannot follow.
function ingress(yaml: string): Rule[] | undefined {
  const all = lines(yaml);
  if (!all) return undefined;
  const tops = all.flatMap((line, i) =>
    line.indent === 0 && line.text.startsWith("ingress:") ? [i] : [],
  );
  if (tops.length !== 1 || all[tops[0]].text !== "ingress:") return undefined;
  // The list runs to the next top-level key. Its items may sit at column 0.
  const list: Line[] = [];
  for (const line of all.slice(tops[0] + 1)) {
    if (line.indent === 0 && !line.text.startsWith("-")) break;
    list.push(line);
  }
  // Flow style ({...}, [...]), anchors and aliases are YAML this does not follow.
  if (!list.length || list.some(line => /(^|:\s+|-\s+)[{[&*]/.test(line.text))) return undefined;
  const dash = list[0].indent;
  const items: Line[][] = [];
  for (const line of list) {
    if (line.indent === dash && /^-(\s|$)/.test(line.text)) {
      // An item's first key sits after its dash: read it as a line of its own.
      const first = line.text.slice(1).trimStart();
      items.push(first ? [{ indent: dash + line.text.length - first.length, text: first }] : []);
    } else if (line.indent > dash && items.length) items.at(-1).push(line);
    else return undefined;
  }
  const rules: Rule[] = [];
  for (const item of items) {
    if (!item.length || item.some(line => line.indent < item[0].indent)) return undefined;
    const [at, host] = [only(item, "service"), only(item, "hostname")];
    const target = at >= 0 ? value(item[at], "service") : "";
    if (!target || host === -2) return undefined;
    rules.push({
      host: host >= 0 ? value(item[host], "hostname") : "",
      published: !target.startsWith("http_status:"),
      checked: checksSignIn(item),
    });
  }
  return rules;
}

function tunnelRules(): Rule[] | undefined {
  try {
    return ingress(fs.readFileSync(TUNNEL_CONFIG, "utf8"));
  } catch {
    return undefined;
  }
}
// Why the tunnel must stay closed, or nothing when it may open. A rule is
// named by its position, never by its host name.
function refusal(rules = tunnelRules()): string | undefined {
  if (!rules) {
    return "~/.cloudflared/config.yml is missing, or its ingress rules are not block-style YAML that this check can read";
  }
  const open = rules.findIndex(rule => rule.published && !rule.checked);
  if (open < 0) return undefined;
  return `ingress rule ${open + 1} in ~/.cloudflared/config.yml has no access block with required: true, a teamName and an audTag, so cloudflared would not check the sign-in`;
}

// What the tunnel's LaunchAgent runs. A refusal ends with success, so that
// launchd, which restarts the tunnel only after a failure, leaves it stopped.
function runTunnel(): void {
  fs.mkdirSync(path.dirname(logFile("tunnel")), { recursive: true });
  const log = fs.openSync(logFile("tunnel"), "a");
  const say = (line: string) => fs.writeSync(log, `${new Date().toISOString()} monoctl: ${line}\n`);
  const reason = refusal();
  if (reason) {
    say(`the tunnel was not started: ${reason}`);
    process.exit(0);
  }
  // Node cannot replace itself with cloudflared, so it stays as the parent: it
  // passes on the signals launchd sends and exits with cloudflared's status.
  // --config names the file that was just checked.
  const flags = ["tunnel", "--config", TUNNEL_CONFIG, "--metrics", METRICS, "run", "mono"];
  const tunnel = spawn("cloudflared", flags, { stdio: ["ignore", log, log] });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => tunnel.kill(signal));
  }
  tunnel.on("error", error => {
    say(`cloudflared could not be started: ${error.message}`);
    process.exit(1);
  });
  tunnel.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

// --- launchd ------------------------------------------------------------------

// Runs launchctl on this terminal and stops if it fails.
function launchctl(...args: string[]): void {
  const status = spawnSync("launchctl", args, { stdio: "inherit" }).status;
  if (status !== 0) {
    console.error(`monoctl: launchctl ${args[0]} failed`);
    process.exit(status ?? 1);
  }
}
const loaded = (name: Name) =>
  spawnSync("launchctl", ["print", service(name)], { stdio: "ignore" }).status === 0;
// Whether launchd starts the service at login. Both plists say Disabled, so
// only `launchctl enable` turns one on. Older macOS prints whether a service
// is disabled (false) instead of the word.
function atLogin(name: Name): boolean {
  const printed = spawnSync("launchctl", ["print-disabled", DOMAIN], { encoding: "utf8" }).stdout;
  const label = SERVICES[name].label.replaceAll(".", "\\.");
  const state = new RegExp(`"${label}" => (\\w+)`).exec(printed ?? "")?.[1];
  return state === "enabled" || state === "false";
}

async function answer(url: string, wait = 1000): Promise<Response | undefined> {
  try {
    return await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(wait) });
  } catch {
    return undefined;
  }
}
// cloudflared says on its metrics address whether it is connected to Cloudflare.
const ready = () => answer(`http://${METRICS}/ready`);
async function healthy(name: Name): Promise<boolean> {
  return name === "serve" ? (await answer(LOCAL)) !== undefined : ((await ready())?.ok ?? false);
}
async function waitFor(name: Name): Promise<number> {
  process.stdout.write(`Waiting for ${name}`);
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await healthy(name)) {
      console.log(`\n${name} is up`);
      return 0;
    }
    process.stdout.write(".");
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.error(`\n${name} did not come up; look at: monoctl logs ${name}`);
  return 1;
}

// The `mono` command is a launcher that mono's installer writes, not a link.
function runnable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
function onPath(command: string): boolean {
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .some(dir => fs.statSync(path.join(dir, command), { throwIfNoEntry: false })?.isFile());
}
// What is missing before a service can be turned on, if anything.
function missing(name: Name): string | undefined {
  if (!fs.existsSync(plist(name))) return "its LaunchAgent is not deployed; run: just stowall";
  if (name === "tunnel") {
    if (!onPath("cloudflared")) return "cloudflared is not installed; run: brew bundle install";
    return refusal();
  }
  if (!runnable(MONO)) return "mono is not installed; run: monoctl upgrade";
  const home = process.env.MONO_HOME;
  if (!home) return "MONO_HOME is not set; zsh/.zshenv sets it, so run: loadshell";
  if (!fs.existsSync(path.join(home, "config.toml"))) {
    return "there is no data home yet; run: mono init";
  }
}

async function start(names: Name[]): Promise<number> {
  for (const name of names) {
    const reason = missing(name);
    if (reason) {
      console.error(`monoctl: ${name} was not started: ${reason}`);
      return 1;
    }
    launchctl("enable", service(name));
    // A tunnel that was refused at login is loaded and not running: run it.
    if (!loaded(name)) launchctl("bootstrap", DOMAIN, plist(name));
    else if (!(await healthy(name))) launchctl("kickstart", service(name));
    if (await waitFor(name)) return 1;
  }
  return 0;
}

async function restart(names: Name[]): Promise<number> {
  for (const name of names) {
    if (!loaded(name)) {
      if (await start([name])) return 1;
      continue;
    }
    launchctl("kickstart", "-k", service(name));
    if (await waitFor(name)) return 1;
  }
  return 0;
}

// Off at login first: whatever happens next, it does not come back by itself.
function stop(names: Name[]): number {
  let failed = 0;
  for (const name of names.toReversed()) {
    launchctl("disable", service(name));
    if (loaded(name)) spawnSync("launchctl", ["bootout", service(name)], { stdio: "inherit" });
    if (loaded(name)) {
      console.error(`monoctl: ${name} is off at login but still loaded; run this again`);
      failed = 1;
    } else console.log(`${name} is stopped, and off at login`);
  }
  return failed;
}

// Whether the sign-in is in front of a public name: Cloudflare Access answers
// for it with a redirect to the team's sign-in, whether the tunnel runs or not.
async function signInAnswers(host: string): Promise<string> {
  const response = await answer(`https://${host}/`, 5000);
  if (!response) return "could not be reached from here";
  let target = "";
  try {
    target = new URL(response.headers.get("location") ?? "").hostname;
  } catch {
    // No redirect, or not one to a full address.
  }
  if (response.status >= 300 && response.status < 400 && target.endsWith(".cloudflareaccess.com")) {
    return "answers with the Cloudflare sign-in";
  }
  return "DOES NOT ANSWER WITH THE SIGN-IN; take it down with: monoctl stop tunnel";
}

async function status(): Promise<number> {
  let exposed = 0;
  for (const name of NAMES) {
    const isLoaded = loaded(name);
    console.log(
      `${name}: ${atLogin(name) ? "on" : "off"} at login, ${isLoaded ? "loaded" : "not loaded"}`,
    );
    if (isLoaded) {
      const printed = spawnSync("launchctl", ["print", service(name)], { encoding: "utf8" }).stdout;
      for (const line of printed.split("\n")) {
        if (/^\s*(state|pid|last exit code) = /.test(line)) console.log(`  ${line.trimStart()}`);
      }
    }
    if (name === "serve") {
      console.log(`  mono ${(await answer(LOCAL)) ? "answers" : "does not answer"} on ${LOCAL}`);
      let revision = "";
      try {
        revision = fs.readFileSync(path.join(APP, "mono-revision"), "utf8").trim();
      } catch {
        // Not installed, or installed by something other than mono's installer.
      }
      console.log(
        `  installed revision: ${/^[0-9a-f]{4,40}$/.test(revision) ? revision : "unknown"}`,
      );
      continue;
    }
    const connected = await ready();
    const { readyConnections } = connected?.ok
      ? ((await connected.json().catch(() => ({}))) as { readyConnections?: number })
      : {};
    if (connected?.ok) {
      console.log(
        `  cloudflared is connected to Cloudflare (${readyConnections ?? "?"} connections)`,
      );
    } else console.log("  cloudflared is not connected to Cloudflare");
    const rules = tunnelRules();
    const reason = refusal(rules);
    console.log(`  sign-in check: ${reason ?? "config.yml makes cloudflared check it"}`);
    const hosts = (rules ?? []).filter(rule => rule.published && /^[a-z0-9.-]+$/i.test(rule.host));
    for (const [index, rule] of hosts.entries()) {
      const verdict = await signInAnswers(rule.host);
      if (verdict.startsWith("DOES NOT")) exposed = 1;
      console.log(`  public name${hosts.length > 1 ? ` ${index + 1}` : ""}: ${verdict}`);
    }
  }
  return exposed;
}

function logs(names: Name[]): number | Promise<number> {
  const files = names.map(logFile);
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.closeSync(fs.openSync(file, "a"));
  }
  // Node cannot replace itself with tail, so pass on whatever stops this command.
  const tail = spawn("tail", ["-n", "100", "-F", ...files], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => tail.kill(signal));
  }
  return new Promise(resolve => tail.on("close", code => resolve(code ?? 0)));
}

// mono's own installer does the installing, the first time and every time
// after: the code of its `main` with the dependencies of its lock file, apart
// from any checkout, and the `mono` launcher. It is run from a fresh clone, so
// nothing that is being worked on in the checkout runs here. Its argument is
// the repository's address, which it keeps for mono's own `mono update`.
async function upgrade(): Promise<number> {
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), "mono-install-"));
  const run = (command: string, ...args: string[]) =>
    spawnSync(command, args, { stdio: "inherit" }).status === 0;
  try {
    const source = `${REPOSITORY}.git`;
    if (!run("git", "clone", "--quiet", "--depth", "1", "--branch", "main", source, clone)) {
      console.error("monoctl: mono's main could not be fetched");
      return 1;
    }
    const installer = path.join(clone, "install.sh");
    if (!fs.existsSync(installer)) {
      console.error("monoctl: mono's main has no install.sh");
      return 1;
    }
    if (!run("sh", installer, REPOSITORY)) {
      console.error("monoctl: mono's installer failed");
      return 1;
    }
  } finally {
    fs.rmSync(clone, { recursive: true, force: true });
  }
  if (loaded("serve")) return restart(["serve"]);
  console.log("serve is not loaded; turn it on with: monoctl start");
  return 0;
}

const [command, target, extra] = process.argv.slice(2);
const named = NAMES.includes(target as Name);
const names = named ? [target as Name] : NAMES;
const takesName = ["start", "stop", "restart", "logs"].includes(command);
if (["help", "-h", "--help"].includes(command)) console.log(USAGE);
else if (command === "run" && target === "tunnel" && !extra) runTunnel();
else if (extra || (target && !(takesName && named))) {
  console.error(USAGE);
  process.exitCode = 2;
} else if (command === "start") process.exitCode = await start(names);
else if (command === "stop") process.exitCode = stop(names);
else if (command === "restart") process.exitCode = await restart(names);
else if (command === "status") process.exitCode = await status();
else if (command === "logs") process.exitCode = await logs(names);
else if (command === "upgrade") process.exitCode = await upgrade();
else {
  console.error(USAGE);
  process.exitCode = 2;
}
