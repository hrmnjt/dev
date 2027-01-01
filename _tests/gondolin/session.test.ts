import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createSession } from "../../gondolin/.config/gondolin/session.ts";
import {
  agyColors,
  probeAccess,
  seedAuth,
  trustCa,
} from "../../gondolin/.config/gondolin/guest/boot.ts";
import {
  buildImage,
  imageDirectory,
  imageSpec,
  requireImage,
} from "../../gondolin/.config/gondolin/image.ts";
import {
  controlDirectory,
  listPreviewSessions,
  parsePreviewArgs,
  runPreview,
} from "../../gondolin/.config/gondolin/preview.ts";
import { loadGondolin } from "../../gondolin/.config/gondolin/sdk.ts";
import { gondolinInternals, gondolinSdk, GONDOLIN_DEPS } from "./fixtures/sdk.ts";
const sdk = await gondolinSdk();
const { NativeVfs } = await gondolinInternals();
// The Mac home must never be mounted. A fixture home keeps that check meaningful
// inside the agent VM, where the real home is the guest's own /home/agent.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-home-"));
process.on("exit", () => fs.rmSync(process.env.HOME, { recursive: true, force: true }));

// The fixture is deliberately loose: tests reach into it and replace parts.
function mock(
  t,
  {
    id = "fixture-vm",
    root: sharedRoot,
    failCreate = false,
    failProbe = false,
    startupOutput,
    guestResult,
  }: Record<string, any> = {},
): any {
  const root = sharedRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), "avm-"));
  if (!sharedRoot) {
    fs.mkdirSync(path.join(root, "workspace"));
    execFileSync("git", ["init", "-q", path.join(root, "workspace")]);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  }
  const calls = [],
    specs = [];
  let closed = 0,
    clipboardClosed = 0,
    nextResult = null;
  const vm = {
    id,
    fs: { readFile: async () => JSON.stringify({ fingerprint: "fixture" }) },
    exec(command, opts) {
      calls.push({ command, opts });
      const result = nextResult ??
        guestResult?.(command) ?? { exitCode: failProbe ? 1 : 0, ...startupOutput?.(specs.at(-1)) };
      nextResult = null;
      return {
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
        async *output() {
          opts?.signal?.throwIfAborted();
          yield { data: Buffer.from("guest-output") };
        },
      };
    },
    close: async () => {
      closed++;
    },
    setIngressRoutes: routes => {
      calls.push({ routes });
    },
    enableIngress: async options => {
      calls.push({ ingress: options });
      return { host: "127.0.0.1", port: 4567 };
    },
  };
  return {
    root,
    calls,
    specs,
    set nextResult(value) {
      nextResult = value;
    },
    get closed() {
      return closed;
    },
    get clipboardClosed() {
      return clipboardClosed;
    },
    deps: {
      requireImage: () => ({
        spec: { fingerprint: "fixture" },
        directory: "/explicit/pinned/image",
      }),
      keychainValue: name =>
        ({ github: "github_pat_fake-real", claude: "sk-ant-oat01-fake-real" })[name],
      stateRoot: path.join(root, "s"),
      // Never the Mac's real `just theme` selection.
      themeFile: path.join(root, "theme"),
      startClipboard: async () => ({
        port: 9876,
        route: "/image-fixture",
        close: async () => {
          clipboardClosed++;
        },
      }),
      sdk: {
        ...sdk,
        VM: {
          create: async options => {
            specs.push(options);
            if (failCreate) throw new Error("untrusted upstream failure");
            return vm;
          },
        },
      },
    },
  };
}

// The one root command after the clock: guest/boot.ts with its plan.
const bootCall = f => f.calls.find(c => c.command?.[3] === "boot");
const bootPlan = f => JSON.parse(bootCall(f).command[4]);
// Stands in for agent-enter: the same program, run as the test's own user.
const asSelf = (argv: string[], input?: Buffer) => {
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    timeout: 10000,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

test("one explicit VM per session, exact mounts, guest-only bash, no default preview listener and cleanup", async t => {
  const f = mock(t);
  const session = await createSession(
    { agent: "claude", cwd: path.join(f.root, "workspace") },
    f.deps,
  );
  const spec = f.specs[0];
  assert.equal(f.specs.length, 1);
  assert.equal(spec.sandbox.imagePath, "/explicit/pinned/image");
  assert.equal(spec.rootfs.mode, "cow");
  assert.equal(spec.ssh, undefined);
  assert.equal(spec.sandbox.debug, false);
  // Without Gondolin's network device, libkrun hands the guest the Mac's network.
  assert.notEqual(spec.sandbox.netEnabled, false);
  assert.equal(spec.debugLog, null);
  assert.equal(spec.sessionLabel, "claude workspace");
  assert.equal(spec.env.CLAUDE_CODE_OAUTH_TOKEN.startsWith("sk-ant-oat01-"), true);
  assert.notEqual(spec.env.CLAUDE_CODE_OAUTH_TOKEN, "sk-ant-oat01-fake-real");
  assert.equal(spec.env.SSH_AUTH_SOCK, undefined);
  assert.equal(spec.env.AGENT_PREVIEW_URL, undefined);
  assert.deepEqual(spec.tcp.hosts, { "clipboard.agent.internal:18765": "127.0.0.1:9876" });
  assert.ok(!Object.keys(spec.vfs.mounts).includes(os.homedir()));
  assert.equal(spec.vfs.mounts["/etc/agent-config"].readonly, true);
  assert.ok(bootCall(f), "the guest is booted before the session is handed over");
  assert.equal(
    f.calls.some(c => c.routes || c.ingress),
    false,
    "no ingress route or host listener exists until explicitly toggled",
  );
  const ctlDir = controlDirectory(f.deps.stateRoot);
  assert.equal(path.dirname(session.controlSocket), ctlDir);
  assert.equal(fs.statSync(ctlDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(session.controlSocket).mode & 0o777, 0o600);
  assert.ok(!Object.keys(spec.vfs.mounts).includes(ctlDir));
  let text = "";
  const result = await session.bash("printf guest", session.project.cwd, {
    onData: b => {
      text += b;
    },
    env: { ANTHROPIC_API_KEY: "must-not-forward" },
  } as object);
  assert.equal(text, "guest-output");
  assert.equal(result.exitCode, 0);
  const command = f.calls.at(-1);
  assert.equal(command.command[0], "/usr/local/bin/agent-enter");
  assert.equal(command.opts.env.ANTHROPIC_API_KEY, undefined);
  await session.close();
  await session.close();
  assert.equal(fs.existsSync(session.controlSocket), false);
  assert.equal(f.closed, 1);
  assert.equal(f.clipboardClosed, 1);
});

test("Pi gets docs and output mount but no clipboard service, preview or host environment", async t => {
  const f = mock(t);
  const session = await createSession(
    {
      agent: "pi",
      cwd: path.join(f.root, "workspace"),
      resources: { "/pi/docs": f.root },
      outputDirectory: f.root,
    },
    f.deps,
  );
  const spec = f.specs[0];
  assert.equal(spec.tcp, undefined);
  assert.equal(spec.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(spec.vfs.mounts["/pi-output"].readonly, true);
  assert.equal(spec.vfs.mounts["/pi/docs"].readonly, true);
  assert.ok(!f.calls.some(c => c.ingress));
  assert.equal(
    fs.existsSync(path.join(session.state, "claude-state")),
    false,
    "only Claude state is seeded",
  );
  await session.close();
});

test("boot re-exports exactly the mounts, Git excludes are read-only and Claude state is seeded once", async t => {
  const f = mock(t),
    cwd = path.join(f.root, "workspace");
  const session = await createSession({ agent: "claude", cwd }, f.deps);
  // The tracked boot script runs as root, not through agent-enter, and
  // re-exports to the agent every path the VM was given and no other.
  const boot = bootCall(f);
  assert.equal(boot.command[0], "/usr/local/bin/node");
  assert.equal(boot.opts.env, undefined, "root stage");
  assert.equal(
    String(boot.opts.stdin),
    fs.readFileSync("gondolin/.config/gondolin/guest/boot.ts", "utf8"),
  );
  assert.deepEqual(
    bootPlan(f).project.mounts.toSorted(),
    Object.keys(f.specs[0].vfs.mounts).toSorted(),
  );
  assert.equal(bootPlan(f).project.workspace, session.project.workspace);
  // apt/debconf keep /var/cache and /var/log on the disposable root disk.
  assert.deepEqual(f.specs[0].tmpfs, { "/tmp": {}, "/var/tmp": {}, "/root": { mode: "0700" } });
  const config = f.specs[0].vfs.mounts["/etc/agent-config"];
  const read = async file => {
    const handle = await config.open(file, "r");
    try {
      return Buffer.from(await handle.readFile()).toString("utf8");
    } finally {
      await handle.close();
    }
  };
  assert.match(await read("/gitconfig"), /excludesFile = \/etc\/agent-config\/gitignore/);
  assert.equal(await read("/gitignore"), fs.readFileSync("git/.config/git/ignore", "utf8"));
  await assert.rejects(
    async () => config.open("/gitignore", "w"),
    (error: any) => Math.abs(error.errno) === 30,
  );
  // Of the Mac itself the guest is told only this: no path, name or setting.
  const told = JSON.parse(await read("/vm.json"));
  assert.deepEqual(Object.keys(told), ["host", "commit"]);
  assert.deepEqual(Object.keys(told.host), ["cpus", "memory"]);
  assert.equal(Number.isInteger(told.host.cpus) && Number.isInteger(told.host.memory), true);
  assert.match(String(told.commit), /^([0-9a-f]{40}|null)$/);
  const claudeState = path.join(session.state, "claude-state"),
    seeded = path.join(claudeState, ".claude.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(seeded, "utf8")), { hasCompletedOnboarding: true });
  await session.close();
  fs.writeFileSync(seeded, '{"numStartups":3}');
  await (await createSession({ agent: "claude", cwd }, f.deps)).close();
  assert.equal(
    fs.readFileSync(seeded, "utf8"),
    '{"numStartups":3}',
    "Claude's own state is never overwritten",
  );
  // The guest can replace its state directory; the host must not follow it.
  fs.rmSync(claudeState, { recursive: true });
  fs.symlinkSync(f.root, claudeState);
  await assert.rejects(createSession({ agent: "claude", cwd }, f.deps), /must not be a symlink/);
  assert.equal(fs.existsSync(path.join(f.root, ".claude.json")), false);
});

test("Claude's served settings follow `just theme` at launch; the tracked file stays Gruvbox", async t => {
  const source = "claude/.config/agent-vm/claude",
    tracked = JSON.parse(fs.readFileSync(path.join(source, "settings.json"), "utf8"));
  assert.equal(tracked.theme, "custom:gruvbox-dark-hard");
  const served = async (selection, deps = {}) => {
    const f = mock(t);
    if (selection !== undefined) fs.writeFileSync(path.join(f.root, "theme"), selection);
    await (
      await createSession(
        { agent: "claude", cwd: path.join(f.root, "workspace") },
        { ...f.deps, ...deps },
      )
    ).close();
    const config = f.specs[0].vfs.mounts["/etc/agent-config"];
    const read = async file => {
      const handle = await config.open(file, "r");
      try {
        return Buffer.from(await handle.readFile()).toString("utf8");
      } finally {
        await handle.close();
      }
    };
    return { settings: JSON.parse(await read("/claude/settings.json")), read };
  };
  for (const selection of [undefined, "gruvbox\n", "solarized\n", "\nnord\n"])
    assert.deepEqual((await served(selection)).settings, tracked, JSON.stringify(selection));
  const nord = await served("nord\n");
  assert.deepEqual(nord.settings, { ...tracked, theme: "custom:nord" }, "only the theme changes");
  assert.equal(
    await nord.read("/claude/themes/nord.json"),
    fs.readFileSync(path.join(source, "themes/nord.json"), "utf8"),
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(source, "settings.json"), "utf8")).theme,
    "custom:gruvbox-dark-hard",
    "tracked file untouched",
  );
  assert.equal(
    await nord.read("/claude/CLAUDE.md"),
    fs.readFileSync("claude/.claude/CLAUDE.md", "utf8").trimEnd() +
      "\n" +
      fs.readFileSync("gondolin/.config/gondolin/claude-vm.md", "utf8"),
    "the Mac's instructions, then the VM-only ones",
  );
});

test("guest clock follows the Mac from boot and syncs for all agents only on sleep jumps", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const syncs = f => f.calls.filter(c => c.command?.[0] === "/bin/date");
  const settle = () => new Promise(resolve => setImmediate(resolve));
  for (const agent of ["claude", "pi", "agy"]) {
    const f = mock(t);
    if (agent === "agy") {
      const token = path.join(
        f.deps.stateRoot,
        "agy-auth/.gemini/antigravity-cli/antigravity-oauth-token",
      );
      fs.mkdirSync(path.dirname(token), { recursive: true });
      fs.writeFileSync(token, "fixture-token");
    }
    let wall = 1_700_000_000_000;
    let mono = 10_000;
    f.deps.clock = { now: () => wall, monotonic: () => mono };
    const session = await createSession({ agent, cwd: path.join(f.root, "workspace") }, f.deps);
    const [boot] = syncs(f);
    assert.equal(f.calls.indexOf(boot), 0, "the clock is set before any other guest command");
    assert.deepEqual(boot.command.slice(0, 3), ["/bin/date", "-u", "-s"]);
    assert.equal(boot.opts?.env, undefined);
    assert.equal(boot.command[3], "@" + (wall / 1000).toFixed(3));
    // Normal wall and monotonic progression does not fork /bin/date.
    for (let i = 0; i < 3; i++) {
      wall += 15_000;
      mono += 15_000;
      t.mock.timers.tick(15_000);
      await settle();
    }
    assert.equal(syncs(f).length, 1, `${agent}: no sync when awake`);
    // Wall clock jumping >5 s ahead of monotonic triggers exactly one sync.
    wall += 315_000;
    mono += 15_000;
    t.mock.timers.tick(15_000);
    await settle();
    assert.equal(syncs(f).length, 2, `${agent}: sync on forward jump`);
    assert.equal(syncs(f)[1].command[3], "@" + (wall / 1000).toFixed(3));
    // Subsequent normal ticks stay quiet.
    wall += 15_000;
    mono += 15_000;
    t.mock.timers.tick(15_000);
    await settle();
    assert.equal(syncs(f).length, 2, `${agent}: no repeat sync after jump`);
    // A backwards wall jump >5 s also triggers one sync.
    wall -= 10_000;
    mono += 15_000;
    t.mock.timers.tick(15_000);
    await settle();
    assert.equal(syncs(f).length, 3, `${agent}: sync on backward jump`);
    await session.close();
    wall += 600_000;
    mono += 15_000;
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal(syncs(f).length, 3, `${agent}: no sync after close`);
  }
});

test("project and auth-only mounts translate onto Gondolin's native daemon path with top-level hooks", async t => {
  const f = mock(t);
  const primary = path.join(f.root, "workspace");
  const linked = path.join(f.root, "linked");
  const output = path.join(f.root, "outputs");
  const docs = path.join(f.root, "docs");
  execFileSync("git", ["-C", primary, "config", "user.name", "Fixture"]);
  execFileSync("git", ["-C", primary, "config", "user.email", "fixture@example.invalid"]);
  execFileSync("git", ["-C", primary, "commit", "--allow-empty", "-qm", "init"]);
  execFileSync("git", ["-C", primary, "worktree", "add", "-qb", "linked", linked]);
  fs.mkdirSync(path.join(linked, "_models"));
  fs.mkdirSync(output);
  fs.mkdirSync(docs);
  // Folded-stow auth file residing inside the selected workspace.
  const foldedAuth = path.join(linked, "pi/.pi/agent/auth.json");
  fs.mkdirSync(path.dirname(foldedAuth), { recursive: true });
  fs.writeFileSync(foldedAuth, '{"token":"fixture"}');
  const hostPiDir = path.join(process.env.HOME, ".pi");
  fs.mkdirSync(hostPiDir, { recursive: true });
  fs.symlinkSync(path.join(linked, "pi/.pi/agent"), path.join(hostPiDir, "agent"));
  t.after(() => fs.rmSync(hostPiDir, { recursive: true, force: true }));
  const nativeConfig = spec =>
    new NativeVfs({
      mounts: spec.vfs.mounts,
      hooks: spec.vfs.hooks,
      fuseMount: spec.vfs.fuseMount,
      fuseBinds: Object.keys(spec.vfs.mounts),
    }).config;
  const mountByPath = config => Object.fromEntries(config.mounts.map(m => [m.path, m]));
  // Pi linked worktree with separate gitCommon, outputDirectory, resources and hidden files.
  const piSession = await createSession(
    { agent: "pi", cwd: linked, outputDirectory: output, resources: { "/pi/docs": docs } },
    f.deps,
  );
  const piConfig = nativeConfig(f.specs[0]);
  assert.deepEqual(piConfig.hooks, { before: true, events: false });
  const piMounts = mountByPath(piConfig);
  assert.equal(piMounts[piSession.project.workspace].kind, "host");
  const hideLayer = piMounts[piSession.project.workspace].layers.find(l => l.kind === "hide");
  assert.ok(hideLayer, "workspace host mount has native hide layer");
  assert.equal(hideLayer.write_mode, "deny");
  assert.equal(hideLayer.deny_symlink_bypass, true);
  assert.deepEqual(hideLayer.paths.toSorted(), ["/_models", "/pi/.pi/agent/auth.json"]);
  assert.equal(piMounts[piSession.project.common].kind, "host");
  assert.equal(piMounts["/home/agent"].kind, "host");
  for (const emptyRo of ["/home/agent/.pi", "/home/agent/.claude", "/home/agent/.gemini"]) {
    assert.equal(piMounts[emptyRo].kind, "memory", emptyRo);
    assert.deepEqual(piMounts[emptyRo].layers, [{ kind: "readonly" }], emptyRo);
  }
  for (const hostRo of ["/pi-output", "/pi/docs"]) {
    assert.equal(piMounts[hostRo].kind, "host", hostRo);
    assert.deepEqual(piMounts[hostRo].layers, [{ kind: "readonly" }], hostRo);
  }
  assert.deepEqual(
    piConfig.mounts.filter(m => m.kind === "object").map(m => m.path),
    ["/etc/agent-config"],
  );
  await piSession.close();
  // agy project session mounts /etc/agent-auth read-only on the native host tier.
  const authToken = path.join(
    f.deps.stateRoot,
    "agy-auth/.gemini/antigravity-cli/antigravity-oauth-token",
  );
  fs.mkdirSync(path.dirname(authToken), { recursive: true });
  fs.writeFileSync(authToken, "fixture-token");
  const agySession = await createSession({ agent: "agy", cwd: linked }, f.deps);
  const agyConfig = nativeConfig(f.specs[1]);
  assert.deepEqual(agyConfig.hooks, { before: true, events: false });
  const agyMounts = mountByPath(agyConfig);
  assert.equal(agyMounts["/etc/agent-auth"].kind, "host");
  assert.deepEqual(agyMounts["/etc/agent-auth"].layers, [{ kind: "readonly" }]);
  assert.equal(agyMounts["/home/agent/.gemini"], undefined);
  assert.deepEqual(
    agyConfig.mounts.filter(m => m.kind === "object").map(m => m.path),
    ["/etc/agent-config"],
  );
  await agySession.close();
  // agy auth-only session keeps mounts native with top-level before-hook.
  const authSession = await createSession({ agent: "agy", authOnly: true }, f.deps);
  const authConfig = nativeConfig(f.specs[2]);
  assert.deepEqual(authConfig.hooks, { before: true, events: false });
  const authMounts = mountByPath(authConfig);
  assert.equal(authMounts["/home/agent"].kind, "host");
  for (const emptyRo of ["/home/agent/.pi", "/home/agent/.claude"]) {
    assert.equal(authMounts[emptyRo].kind, "memory", emptyRo);
    assert.deepEqual(authMounts[emptyRo].layers, [{ kind: "readonly" }], emptyRo);
  }
  assert.deepEqual(
    authConfig.mounts.filter(m => m.kind === "object"),
    [],
  );
  await authSession.close();
});

test("guest local time follows config.json's timezone from boot, without a rebuild", async t => {
  for (const agent of ["claude", "pi"]) {
    const f = mock(t);
    const session = await createSession({ agent, cwd: path.join(f.root, "workspace") }, f.deps);
    assert.equal(bootPlan(f).timezone, "Asia/Dubai");
    assert.equal(
      f.calls.indexOf(bootCall(f)),
      1,
      "right after the clock, before any agent process",
    );
    assert.equal(f.specs[0].env.TZ, "Asia/Dubai");
    await session.bash("date", session.project.cwd);
    assert.equal(f.calls.at(-1).opts.env.TZ, "Asia/Dubai");
    await session.close();
  }
  // A zone missing from the image stops launch like every other stage.
  const missing = mock(t, {
    // As the boot script reports it: the stage's name, then why.
    guestResult: c =>
      c[3] === "boot"
        ? { exitCode: 1, stderr: "boot stage: guest timezone setup\nno zoneinfo for Asia/Dubai\n" }
        : undefined,
  });
  await assert.rejects(
    createSession({ agent: "claude", cwd: path.join(missing.root, "workspace") }, missing.deps),
    /Guest initialization failed during "guest timezone setup" \(exit 1; no host fallback\)\.\nstderr: "no zoneinfo for Asia\/Dubai/,
  );
  assert.equal(missing.closed, 1);
  // Unset keeps the image's UTC; anything but a plain IANA name stops before Keychain or a VM.
  const utc = mock(t);
  utc.deps.config = { memory: "4G", cpus: 2, disk: "16G" };
  await (
    await createSession({ agent: "pi", cwd: path.join(utc.root, "workspace") }, utc.deps)
  ).close();
  assert.equal(utc.specs[0].env.TZ, "UTC");
  assert.equal(bootPlan(utc).timezone, "UTC");
  for (const timezone of [
    "../../etc/passwd",
    "/etc/localtime",
    "Asia/Dubai\n",
    "Asia/Dubai; reboot",
    "",
    4,
  ]) {
    const g = mock(t);
    let reads = 0;
    g.deps.keychainValue = () => {
      reads++;
    };
    g.deps.config = { timezone };
    await assert.rejects(
      createSession({ agent: "claude", cwd: path.join(g.root, "workspace") }, g.deps),
      /Agent VM timezone must be an IANA zone name/,
    );
    assert.equal(reads, 0);
    assert.equal(g.specs.length, 0);
  }
});

test("a failed CA import stops launch with certutil's output and cleans up", async t => {
  const f = mock(t, {
    guestResult: command =>
      command[3] === "boot"
        ? {
            exitCode: 255,
            stderr:
              "boot stage: Chromium CA trust\ncertutil: could not authenticate to token NSS Certificate DB.\n",
          }
        : undefined,
  });
  await assert.rejects(
    createSession({ agent: "claude", cwd: path.join(f.root, "workspace") }, f.deps),
    /Guest initialization failed during "Chromium CA trust" \(exit 255; no host fallback\)\.\nstderr: "certutil: could not authenticate/,
  );
  assert.equal(f.closed, 1);
  assert.equal(f.clipboardClosed, 1);
});

test("the NSS import creates the database once and replaces a changed CA by name", async t => {
  const missing = ["certutil", "openssl"].filter(
    tool => (spawnSync(tool, ["--version"]).error as NodeJS.ErrnoException)?.code === "ENOENT",
  );
  if (missing.length) {
    t.skip(`${missing.join(" and ")} unavailable (libnss3-tools in the VM)`);
    return;
  }
  const f = mock(t);
  // The boot script's own stage without the privilege drop, against temporary
  // homes. A certutil that waits for a password is cut off after ten seconds.
  const boot = (db, ca) => {
    try {
      trustCa(asSelf, db, ca);
      return { status: 0, stderr: "" };
    } catch (error) {
      return { status: 1, stderr: String(error.message) };
    }
  };
  const issue = name => {
    const file = path.join(f.root, name + ".pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        path.join(f.root, name + ".key"),
        "-out",
        file,
        "-days",
        "1",
        "-subj",
        "/CN=gondolin-mitm-ca",
      ],
      { stdio: "ignore" },
    );
    return file;
  };
  const fingerprint = pem => new X509Certificate(pem).fingerprint256;
  const db = path.join(f.root, "home/.pki/nssdb"),
    first = issue("first"),
    rotated = issue("rotated");
  for (const ca of [first, first, rotated]) {
    const result = boot(db, ca);
    assert.equal(result.status, 0, result.stderr);
    const entries = execFileSync("certutil", ["-L", "-d", "sql:" + db], { encoding: "utf8" })
      .split("\n")
      .filter(line => line.startsWith("gondolin-mitm-ca "));
    assert.equal(entries.length, 1);
    assert.match(entries[0], /\sC,,\s*$/);
    assert.equal(
      fingerprint(
        execFileSync("certutil", ["-L", "-n", "gondolin-mitm-ca", "-a", "-d", "sql:" + db]),
      ),
      fingerprint(fs.readFileSync(ca)),
    );
  }
  assert.equal(fs.statSync(db).mode & 0o777, 0o700);
  // Removing cert9.db makes -N meet an initialized key database, as when a parallel
  // first boot creates the database between the check and -N. Without
  // `-f /dev/null`, NSS asks for the old password forever when there is no terminal.
  const initialized = (name, ...password) => {
    const dir = path.join(f.root, name, ".pki/nssdb");
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("certutil", ["-N", ...password, "-d", "sql:" + dir], { stdio: "ignore" });
    fs.rmSync(path.join(dir, "cert9.db"));
    return dir;
  };
  const raced = boot(initialized("raced", "--empty-password"), first);
  assert.equal(raced.status, 0, raced.stderr);
  const password = path.join(f.root, "password");
  fs.writeFileSync(password, "fixture-password\n");
  const started = Date.now();
  assert.notEqual(boot(initialized("locked", "-f", password), first).status, 0);
  assert.ok(Date.now() - started < 9000, "fails instead of waiting for a password");
  assert.notEqual(boot(db, path.join(f.root, "missing.pem")).status, 0);
});

test("the boot probes pass only while the read-only paths refuse the agent's writes", t => {
  if (process.getuid() === 0) return t.skip("root ignores file modes");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-probes-"));
  const [workspace, home, config, pi] = ["workspace", "home", "config", "pi"].map(name => {
    fs.mkdirSync(path.join(root, name));
    return path.join(root, name);
  });
  t.after(() => {
    for (const directory of [workspace, config, pi]) fs.chmodSync(directory, 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const directory of [config, pi]) fs.chmodSync(directory, 0o555);
  const uid = String(process.getuid());
  const probe = (changes = {}) =>
    probeAccess(asSelf, { uid, writable: [workspace, home], readOnly: [config, pi], ...changes });
  probe();
  assert.throws(() => probe({ uid: "1000000" }), /runs as UID/);
  fs.chmodSync(pi, 0o755);
  assert.throws(() => probe(), /can write .*pi, which must be read-only/);
  fs.chmodSync(pi, 0o555);
  fs.chmodSync(workspace, 0o555);
  assert.throws(() => probe(), /cannot use .*workspace/);
});

test("Pi file writes run as the guest's non-root user and report guest errors", async t => {
  const f = mock(t);
  const session = await createSession({ agent: "pi", cwd: path.join(f.root, "workspace") }, f.deps);
  await session.mkdir("/tmp/fixture dir");
  await session.writeFile("/tmp/fixture dir/a.txt", "guest text");
  const [mkdir, write] = f.calls.slice(-2);
  assert.deepEqual(mkdir.command, [
    "/usr/local/bin/agent-enter",
    "/bin/mkdir",
    "-p",
    "--",
    "/tmp/fixture dir",
  ]);
  assert.deepEqual(write.command.slice(0, 2), ["/usr/local/bin/agent-enter", "/bin/sh"]);
  assert.equal(write.command.at(-1), "/tmp/fixture dir/a.txt");
  assert.equal(write.opts.stdin.toString(), "guest text");
  assert.equal(write.opts.env.HOME, "/home/agent");
  f.nextResult = { exitCode: 1, stderr: "sh: 1: cannot create /etc/fixture: Permission denied\n" };
  await assert.rejects(
    session.writeFile("/etc/fixture", "no"),
    /Guest write failed: sh: 1: cannot create/,
  );
  f.nextResult = { exitCode: 1, stderr: "" };
  await assert.rejects(session.mkdir("/etc/fixture"), /Guest mkdir failed: exit 1/);
  await session.close();
});

test("setup-token is a throwaway VM with no mounts, state, supplied credentials or clipboard", async t => {
  const f = mock(t);
  f.deps.keychainValue = () => {
    throw new Error("setup-token must not read Keychain");
  };
  const session = await createSession({ agent: "claude", setupToken: true }, f.deps);
  // No host mounts, but a VFS so Gondolin can inject its TLS interception CA.
  assert.deepEqual(f.specs[0].vfs.mounts, {});
  assert.equal(f.specs[0].tcp, undefined);
  // The boot script gets no project: nothing to re-export, no home for state or an NSS database.
  assert.deepEqual(bootPlan(f), { timezone: "Asia/Dubai" });
  assert.equal(f.specs[0].env.GH_TOKEN, undefined);
  assert.equal(session.state, undefined);
  assert.equal(session.controlSocket, undefined);
  assert.equal(fs.existsSync(f.deps.stateRoot), false);
  await session.close();
});

test("missing image stops before credentials/VM and failed boot/probes clean up with no fallback", async t => {
  const f = mock(t);
  let reads = 0;
  f.deps.keychainValue = () => {
    reads++;
  };
  f.deps.requireImage = () => {
    throw new Error("Pinned image missing; run agent-vm build");
  };
  await assert.rejects(createSession({ agent: "pi" }, f.deps), /agent-vm build/);
  assert.equal(reads, 0);
  assert.equal(f.specs.length, 0);
  for (const mode of ["failCreate", "failProbe"]) {
    const g = mock(t, { [mode]: true });
    await assert.rejects(
      createSession({ agent: "claude", cwd: path.join(g.root, "workspace") }, g.deps),
      /Gondolin launch failed|Guest initialization failed/,
    );
    assert.equal(g.clipboardClosed, 1);
    assert.equal(g.closed, mode === "failCreate" ? 0 : 1);
  }
});

test("initialization failure identifies its stage and bounds, escapes and redacts guest output", async t => {
  const tail = "\nfixture output tail\n";
  const f = mock(t, {
    failProbe: true,
    startupOutput: spec => ({
      stderr:
        "fixture mount failure\ngithub_pat_fake-real\nsk-ant-oat01-fake-real\n" +
        spec.env.GH_TOKEN +
        "\n" +
        spec.env.CLAUDE_CODE_OAUTH_TOKEN +
        "\u001b]52;c;fixture\u0007",
      // The real token straddles the unredacted 4096-character tail boundary.
      stdout:
        "x".repeat(10000) + "github_pat_fake-real" + "y".repeat(4096 - tail.length - 9) + tail,
    }),
  });
  await assert.rejects(
    createSession({ agent: "claude", cwd: path.join(f.root, "workspace") }, f.deps),
    (error: any) => {
      assert.match(
        error.message,
        /Guest initialization failed during "guest clock sync" \(exit 1; no host fallback/,
      );
      assert.match(error.message, /stderr:.*fixture mount failure/);
      assert.match(error.message, /stdout:.*fixture output tail/);
      assert.match(error.message, /\[truncated\]/);
      assert.match(error.message, /\[redacted\]/);
      for (const token of [
        "github_pat_fake-real",
        "sk-ant-oat01-fake-real",
        f.specs[0].env.GH_TOKEN,
        f.specs[0].env.CLAUDE_CODE_OAUTH_TOKEN,
      ])
        assert.ok(!error.message.includes(token));
      assert.ok(!error.message.includes("fake-real"), "No token fragment may survive truncation");
      assert.doesNotMatch(error.message, /[\u001b\u0007]/);
      assert.ok(error.message.length < 9000);
      return true;
    },
  );
  assert.equal(f.closed, 1);
  assert.equal(f.clipboardClosed, 1);
});

test("SDK dependency resolution uses the explicit deployment prefix, not Stow's source directory", async t => {
  const f = mock(t);
  const prefix = path.join(f.root, "deployed-config");
  fs.mkdirSync(prefix);
  fs.symlinkSync(
    path.resolve("gondolin/.config/gondolin/package.json"),
    path.join(prefix, "package.json"),
  );
  fs.symlinkSync(path.join(GONDOLIN_DEPS, "node_modules"), path.join(prefix, "node_modules"));
  const installed = await loadGondolin(prefix);
  assert.equal(installed.VM, sdk.VM);
  await assert.rejects(loadGondolin(path.join(f.root, "missing")), /npm ci --prefix/);
});

test("Stow simulation excludes npm runtime state and the package README", t => {
  const f = mock(t),
    packages = path.join(f.root, "packages"),
    target = path.join(f.root, "target");
  const source = path.join(packages, "gondolin");
  fs.mkdirSync(path.join(source, ".config/gondolin/node_modules/example"), { recursive: true });
  fs.mkdirSync(target);
  fs.copyFileSync("gondolin/.stow-local-ignore", path.join(source, ".stow-local-ignore"));
  fs.writeFileSync(path.join(source, ".config/gondolin/node_modules/example/index.js"), "runtime");
  fs.writeFileSync(path.join(source, ".config/gondolin/cli.ts"), "launcher");
  fs.writeFileSync(path.join(source, "README.md"), "guide");
  const result = spawnSync(
    "stow",
    ["--simulate", "--verbose=1", "--no-folding", "-d", packages, "-t", target, "gondolin"],
    { encoding: "utf8" },
  );
  if ((result.error as NodeJS.ErrnoException)?.code === "ENOENT") {
    t.skip("Stow unavailable");
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /cli\.ts/);
  assert.doesNotMatch(result.stderr, /node_modules|README/);
  assert.deepEqual(fs.readdirSync(target), []);
});

test("already-cancelled startup never reads credentials or starts a VM", async t => {
  const f = mock(t),
    controller = new AbortController();
  controller.abort();
  let reads = 0;
  f.deps.keychainValue = () => {
    reads++;
  };
  await assert.rejects(
    createSession({ agent: "pi", signal: controller.signal }, f.deps),
    /aborted/i,
  );
  assert.equal(reads, 0);
  assert.equal(f.specs.length, 0);
});

test("a rebuild leaves the image files of running VMs untouched and swaps in a complete image", async t => {
  const rootfs = path.join(imageDirectory(), "rootfs.ext4");
  fs.mkdirSync(path.dirname(rootfs), { recursive: true });
  fs.writeFileSync(rootfs, "booted");
  // A running VM: krun keeps the image it booted open as its disk's backing file.
  const running = fs.openSync(rootfs, "r");
  t.after(() => fs.closeSync(running));
  // The SDK's last step writes each asset over whatever is at its destination.
  const buildAssets = async (_config, { outputDir }) => {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, "rootfs.ext4"), "rebuilt");
    fs.writeFileSync(path.join(outputDir, "manifest.json"), "{}");
  };
  t.mock.method(console, "log", () => {});
  await buildImage("docker", { sdk: { buildAssets }, run: () => {} });
  assert.equal(fs.readFileSync(running, "utf8"), "booted");
  assert.equal(fs.readFileSync(rootfs, "utf8"), "rebuilt");
  assert.equal(requireImage().directory, imageDirectory());
});

test("image identity is pinned and preview arguments are validated", () => {
  assert.deepEqual(imageSpec(), imageSpec());
  assert.match(imageSpec().pins.nodeImage, /@sha256:[a-f0-9]{64}$/);
  assert.deepEqual(parsePreviewArgs([]), { action: "list", vm: undefined });
  assert.deepEqual(parsePreviewArgs(["3000"]), { action: "set", port: 3000, vm: undefined });
  assert.deepEqual(parsePreviewArgs(["off", "--vm", "abc123"]), { action: "off", vm: "abc123" });
  assert.deepEqual(parsePreviewArgs(["--vm=abc123", "5173"]), {
    action: "set",
    port: 5173,
    vm: "abc123",
  });
  for (const bad of [["0"], ["65536"], ["abc"], ["--vm"], ["--bogus"], ["3000", "4000"]])
    assert.throws(() => parsePreviewArgs(bad), JSON.stringify(bad));
});

test("on-demand host preview enables once, switches ports, gates guest rewrites and clears on off", async t => {
  const f = mock(t, { id: "preview-1111" });
  const ws = path.join(f.root, "workspace");
  const subdir = path.join(ws, "app");
  fs.mkdirSync(subdir, { recursive: true });
  const session = await createSession({ agent: "claude", cwd: ws }, f.deps);
  t.after(() => session.close());
  assert.equal(
    f.calls.some(c => c.ingress),
    false,
  );
  const lines = [];
  const opts = { cwd: subdir, stateRoot: f.deps.stateRoot, log: line => lines.push(line) };
  await runPreview(["3000"], opts);
  const ingressCalls = () => f.calls.filter(c => c.ingress);
  const routeCalls = () => f.calls.filter(c => c.routes);
  assert.equal(ingressCalls().length, 1);
  assert.equal(ingressCalls()[0].ingress.listenHost, "127.0.0.1");
  assert.equal(ingressCalls()[0].ingress.listenPort, 0);
  const isAllowed = ingressCalls()[0].ingress.hooks.isAllowed;
  assert.deepEqual(routeCalls().at(-1).routes, [{ prefix: "/", port: 3000, stripPrefix: true }]);
  assert.equal(await isAllowed({ route: { port: 3000 } }), true);
  assert.equal(await isAllowed({ route: { port: 8080 } }), false);
  await runPreview(["5173"], opts);
  assert.equal(ingressCalls().length, 1);
  assert.deepEqual(routeCalls().at(-1).routes, [{ prefix: "/", port: 5173, stripPrefix: true }]);
  assert.equal(await isAllowed({ route: { port: 5173 } }), true);
  assert.equal(await isAllowed({ route: { port: 3000 } }), false);
  await runPreview(["off"], opts);
  assert.deepEqual(routeCalls().at(-1).routes, []);
  for (const port of [3000, 5173, 8080]) assert.equal(await isAllowed({ route: { port } }), false);
  await runPreview(["4000"], opts);
  assert.equal(ingressCalls().length, 1);
  assert.deepEqual(routeCalls().at(-1).routes, [{ prefix: "/", port: 4000, stripPrefix: true }]);
  assert.equal(await isAllowed({ route: { port: 4000 } }), true);
  assert.equal(await isAllowed({ route: { port: 5173 } }), false);
  assert.match(lines[0], /^http:\/\/127\.0\.0\.1:4567\//);
  assert.match(lines[2], /^Preview off/);
});

test("preview control isolates concurrent VMs, rejects symlinks and bad ports, and prunes dead sockets", async t => {
  const f1 = mock(t, { id: "vm-alpha-1111" });
  const f2 = mock(t, { id: "vm-beta-2222", root: f1.root });
  const ws = path.join(f1.root, "workspace");
  const unrelated = path.join(f1.root, "other");
  fs.mkdirSync(unrelated, { recursive: true });
  const s1 = await createSession({ agent: "claude", cwd: ws }, f1.deps);
  const s2 = await createSession({ agent: "pi", cwd: ws }, f2.deps);
  t.after(async () => {
    await s1.close();
    await s2.close();
  });
  await assert.rejects(
    runPreview(["3000"], { cwd: ws, stateRoot: f1.deps.stateRoot, log: () => {} }),
    /--vm/,
  );
  assert.equal(
    f1.calls.some(c => c.ingress),
    false,
  );
  assert.equal(
    f2.calls.some(c => c.ingress),
    false,
  );
  await assert.rejects(
    runPreview(["3000"], { cwd: unrelated, stateRoot: f1.deps.stateRoot, log: () => {} }),
    /No running agent VM/,
  );
  assert.equal(
    f1.calls.some(c => c.ingress),
    false,
  );
  assert.equal(
    f2.calls.some(c => c.ingress),
    false,
  );
  for (const bad of ["0", "65536", "abc"])
    await assert.rejects(
      runPreview([bad], { cwd: ws, stateRoot: f1.deps.stateRoot, log: () => {} }),
    );
  assert.equal(
    f1.calls.some(c => c.ingress),
    false,
  );
  assert.equal(
    f2.calls.some(c => c.ingress),
    false,
  );
  await runPreview(["3000", "--vm", "vm-beta"], {
    cwd: unrelated,
    stateRoot: f1.deps.stateRoot,
    log: () => {},
  });
  assert.equal(
    f1.calls.some(c => c.ingress),
    false,
  );
  assert.equal(f2.calls.filter(c => c.ingress).length, 1);
  // Stale dead socket is pruned; ordinary files and symlinks stay untouched.
  const ctlDir = controlDirectory(f1.deps.stateRoot);
  const deadSock = path.join(ctlDir, "deadbeef.sock");
  const keepFile = path.join(ctlDir, "keep.txt");
  const keepLink = path.join(ctlDir, "11111111.sock");
  fs.writeFileSync(keepFile, "keep");
  fs.symlinkSync(keepFile, keepLink);
  const listener = spawnSync(
    process.execPath,
    [
      "-e",
      `import("node:net").then(({createServer})=>{const s=createServer();s.listen(${JSON.stringify(deadSock)},()=>process.kill(process.pid,"SIGKILL"))})`,
    ],
    { timeout: 5000 },
  );
  assert.equal(listener.signal, "SIGKILL");
  assert.equal(fs.lstatSync(deadSock).isSocket(), true);
  const listed = await listPreviewSessions(f1.deps.stateRoot);
  assert.equal(listed.length, 2);
  assert.equal(fs.existsSync(deadSock), false);
  assert.equal(fs.readFileSync(keepFile, "utf8"), "keep");
  assert.equal(fs.lstatSync(keepLink).isSymbolicLink(), true);
  // Refuses a symlink control directory.
  const symState = path.join(f1.root, "sym");
  fs.mkdirSync(symState, { recursive: true });
  fs.symlinkSync(ctlDir, controlDirectory(symState));
  await assert.rejects(listPreviewSessions(symState), /must not be a symlink/);
  await assert.rejects(
    createSession({ agent: "claude", cwd: ws }, { ...f1.deps, stateRoot: symState }),
    /must not be a symlink/,
  );
});

test("agy work sessions require agy-auth, mount it read-only, serve trustedWorkspaces and isolate credentials", async t => {
  const f = mock(t),
    cwd = path.join(f.root, "workspace");
  const authDir = path.join(f.deps.stateRoot, "agy-auth");
  await assert.rejects(createSession({ agent: "agy", cwd }, f.deps), /agy login/);
  assert.equal(f.specs.length, 0);
  fs.mkdirSync(path.dirname(authDir), { recursive: true });
  fs.symlinkSync(f.root, authDir);
  await assert.rejects(createSession({ agent: "agy", cwd }, f.deps), /must not be a symlink/);
  assert.equal(f.specs.length, 0);
  fs.unlinkSync(authDir);
  const authOnboarding = path.join(authDir, ".gemini/antigravity-cli/cache/onboarding.json");
  fs.mkdirSync(path.dirname(authOnboarding), { recursive: true });
  fs.writeFileSync(authOnboarding, '{"onboardingComplete":false}');
  await assert.rejects(createSession({ agent: "agy", cwd }, f.deps), /agy login/);
  assert.equal(f.specs.length, 0);
  const tokenFile = path.join(authDir, ".gemini/antigravity-cli/antigravity-oauth-token");
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  fs.writeFileSync(tokenFile, "fixture-token");
  const session = await createSession({ agent: "agy", cwd }, f.deps);
  const spec = f.specs[0];
  assert.equal(spec.vfs.mounts["/etc/agent-auth"].readonly, true);
  assert.equal(spec.vfs.mounts["/home/agent/.gemini"], undefined);
  assert.equal(spec.env.GH_TOKEN.startsWith("github_pat_"), true);
  assert.equal(spec.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.ok(spec.tcp?.hosts["clipboard.agent.internal:18765"]);
  assert.equal(bootPlan(f).project.agent, "agy");
  const config = spec.vfs.mounts["/etc/agent-config"];
  const handle = await config.open("/agy/settings.json", "r");
  const agySettings = JSON.parse(Buffer.from(await handle.readFile()).toString("utf8"));
  await handle.close();
  assert.equal(agySettings.$schema, undefined);
  assert.equal(agySettings.colorScheme, undefined);
  assert.deepEqual(agySettings.trustedWorkspaces, [session.project.workspace]);
  assert.equal(agySettings.toolPermission, "always-proceed");
  assert.equal(agySettings.enableTerminalSandbox, false);
  const onboarding = path.join(session.state, ".gemini/antigravity-cli/cache/onboarding.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(onboarding, "utf8")), {
    consumerOnboardingComplete: true,
    enterpriseOnboardingComplete: true,
    onboardingComplete: true,
  });
  await session.close();
  fs.writeFileSync(onboarding, '{"custom":true}');
  await (await createSession({ agent: "agy", cwd }, f.deps)).close();
  assert.equal(
    fs.readFileSync(onboarding, "utf8"),
    '{"custom":true}',
    "agy's own onboarding state is never overwritten",
  );
  // The guest can replace any directory along the path; the host must not follow it.
  for (const relative of [".gemini/antigravity-cli/cache", ".gemini/antigravity-cli", ".gemini"]) {
    const dir = path.join(session.state, relative);
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(f.root, dir);
    await assert.rejects(createSession({ agent: "agy", cwd }, f.deps), /must not be a symlink/);
    assert.equal(fs.existsSync(path.join(f.root, "onboarding.json")), false, relative);
    fs.unlinkSync(dir);
  }
});

test("agy auth-only sessions mount only agy-auth without workspace, credentials or clipboard", async t => {
  const f = mock(t);
  f.deps.keychainValue = () => {
    throw new Error("auth-only must not read Keychain");
  };
  const session = await createSession({ agent: "agy", authOnly: true }, f.deps);
  const spec = f.specs[0];
  const expectedAuth = path.join(f.deps.stateRoot, "agy-auth");
  assert.equal(session.state, expectedAuth);
  assert.deepEqual(Object.keys(spec.vfs.mounts).sort(), [
    "/home/agent",
    "/home/agent/.claude",
    "/home/agent/.pi",
  ]);
  assert.equal(spec.tcp, undefined);
  assert.equal(spec.env.GH_TOKEN, undefined);
  assert.equal(session.controlSocket, undefined);
  assert.equal(fs.existsSync(controlDirectory(f.deps.stateRoot)), false);
  assert.equal(bootPlan(f).project, undefined);
  assert.deepEqual(bootPlan(f).auth.mounts.sort(), [
    "/home/agent",
    "/home/agent/.claude",
    "/home/agent/.pi",
  ]);
  await session.close();
});

test("seedAuth copies only credential files, keeps newer target tokens and ignores symlinks", t => {
  const f = mock(t);
  const source = path.join(f.root, "src");
  const target = path.join(f.root, "dst");
  fs.mkdirSync(path.join(source, ".gemini/antigravity-cli/cache"), { recursive: true });
  fs.mkdirSync(path.join(source, ".gemini/brain"), { recursive: true });
  fs.mkdirSync(path.join(source, ".gemini/conversations"), { recursive: true });
  fs.mkdirSync(path.join(source, ".gemini/logs"), { recursive: true });
  const srcToken = path.join(source, ".gemini/antigravity-cli/antigravity-oauth-token");
  const srcFresh = path.join(source, ".gemini/oauth_creds.json");
  fs.writeFileSync(srcToken, "source-old");
  fs.writeFileSync(srcFresh, "source-fresh");
  fs.writeFileSync(path.join(source, ".gemini/antigravity-cli/settings.json"), "{}");
  fs.writeFileSync(path.join(source, ".gemini/antigravity-cli/cli.log"), "log");
  fs.writeFileSync(
    path.join(source, ".gemini/antigravity-cli/cache/onboarding.json"),
    '{"onboardingComplete":false}',
  );
  fs.writeFileSync(path.join(source, ".gemini/antigravity-cli/cache/existing.json"), "from-src");
  fs.writeFileSync(path.join(source, ".gemini/brain/note.md"), "skip");
  fs.writeFileSync(path.join(source, ".gemini/conversations/c.json"), "skip");
  fs.writeFileSync(path.join(source, ".gemini/logs/l.txt"), "skip");
  const secret = path.join(f.root, "host-secret");
  fs.writeFileSync(secret, "secret");
  fs.symlinkSync(secret, path.join(source, ".gemini/symlink-token"));
  const dstToken = path.join(target, ".gemini/antigravity-cli/antigravity-oauth-token");
  const dstCache = path.join(target, ".gemini/antigravity-cli/cache/existing.json");
  fs.mkdirSync(path.dirname(dstToken), { recursive: true });
  fs.mkdirSync(path.dirname(dstCache), { recursive: true });
  fs.writeFileSync(dstToken, "refreshed-in-project");
  fs.writeFileSync(dstCache, "kept");
  const now = new Date();
  fs.utimesSync(srcToken, now, new Date(now.getTime() - 60_000));
  fs.utimesSync(dstToken, now, now);
  fs.utimesSync(dstCache, now, new Date(now.getTime() - 60_000));
  const dstLink = path.join(target, ".gemini/oauth_link");
  fs.writeFileSync(path.join(source, ".gemini/oauth_link"), "from-src");
  fs.symlinkSync(secret, dstLink);
  seedAuth(source, target);
  assert.equal(fs.readFileSync(dstToken, "utf8"), "refreshed-in-project");
  assert.equal(fs.readFileSync(dstCache, "utf8"), "kept");
  assert.equal(
    fs.readFileSync(path.join(target, ".gemini/oauth_creds.json"), "utf8"),
    "source-fresh",
  );
  assert.equal(fs.statSync(path.join(target, ".gemini/oauth_creds.json")).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(secret, "utf8"), "secret");
  for (const skipped of [
    ".gemini/antigravity-cli/settings.json",
    ".gemini/antigravity-cli/cli.log",
    ".gemini/antigravity-cli/cache/onboarding.json",
    ".gemini/brain/note.md",
    ".gemini/conversations/c.json",
    ".gemini/logs/l.txt",
    ".gemini/symlink-token",
  ])
    assert.equal(fs.existsSync(path.join(target, skipped)), false, skipped);
});

test("selecting agy's colour scheme keeps its other saved settings and leaves an unreadable file alone", t => {
  const f = mock(t);
  const home = path.join(f.root, "home"),
    served = path.join(f.root, "served"),
    saved = path.join(home, ".gemini/antigravity-cli/settings.json");
  fs.mkdirSync(served);
  fs.writeFileSync(path.join(served, "scheme.json"), "{}");
  agyColors(home, served);
  assert.equal(fs.existsSync(saved), false, "nothing to select, nothing saved");
  const own = { permissions: { deny: ["fixture"] }, model: "fixture", trustedWorkspaces: ["/w"] };
  fs.writeFileSync(saved, JSON.stringify({ ...own, colorScheme: "dark" }));
  agyColors(home, served, "scheme");
  const { colorScheme, ...kept } = JSON.parse(fs.readFileSync(saved, "utf8"));
  assert.deepEqual(kept, own);
  for (const unreadable of ["{ half", "[]", "null"]) {
    fs.writeFileSync(saved, unreadable);
    agyColors(home, served, "scheme");
    assert.equal(fs.readFileSync(saved, "utf8"), unreadable);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(saved)).sort(), ["settings.json", "themes"]);
});
