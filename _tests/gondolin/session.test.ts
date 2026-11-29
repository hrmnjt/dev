import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { createSession } from "../../gondolin/.config/gondolin/session.ts";
import { imageSpec } from "../../gondolin/.config/gondolin/image.ts";
import { launchOptions } from "../../gondolin/.config/gondolin/cli.ts";
import { loadGondolin } from "../../gondolin/.config/gondolin/sdk.ts";
import { gondolinSdk, GONDOLIN_DEPS } from "./fixtures/sdk.ts";
const sdk = await gondolinSdk();
// The Mac home must never be mounted. A fixture home keeps that check meaningful
// inside the agent VM, where the real home is the guest's own /home/agent.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-home-"));
process.on("exit", () => fs.rmSync(process.env.HOME, { recursive: true, force: true }));

// The fixture is deliberately loose: tests reach into it and replace parts.
function mock(
  t,
  { failCreate = false, failProbe = false, startupOutput, guestResult }: Record<string, any> = {},
): any {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-session-"));
  fs.mkdirSync(path.join(root, "workspace"));
  execFileSync("git", ["init", "-q", path.join(root, "workspace")]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [],
    specs = [];
  let closed = 0,
    clipboardClosed = 0,
    nextResult = null;
  const vm = {
    id: "fixture-vm",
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
      stateRoot: path.join(root, "state"),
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

test("one explicit VM per session, exact mounts, guest-only bash, loopback opt-in previews and cleanup", async t => {
  const f = mock(t);
  const session = await createSession(
    { agent: "claude", cwd: path.join(f.root, "workspace"), preview: 3000 },
    f.deps,
  );
  const spec = f.specs[0];
  assert.equal(f.specs.length, 1);
  assert.equal(spec.sandbox.imagePath, "/explicit/pinned/image");
  assert.equal(spec.rootfs.mode, "cow");
  assert.equal(spec.ssh, undefined);
  assert.equal(spec.sandbox.debug, false);
  assert.equal(spec.debugLog, null);
  assert.equal(spec.sessionLabel, "claude workspace");
  assert.equal(spec.env.CLAUDE_CODE_OAUTH_TOKEN.startsWith("sk-ant-oat01-"), true);
  assert.notEqual(spec.env.CLAUDE_CODE_OAUTH_TOKEN, "sk-ant-oat01-fake-real");
  assert.equal(spec.env.SSH_AUTH_SOCK, undefined);
  assert.deepEqual(spec.tcp.hosts, { "clipboard.agent.internal:18765": "127.0.0.1:9876" });
  assert.ok(!Object.keys(spec.vfs.mounts).includes(os.homedir()));
  assert.equal(spec.vfs.mounts["/etc/agent-config"].readonly, true);
  assert.ok(f.calls.some(c => c.command?.[0] === "/usr/bin/bindfs"));
  assert.deepEqual(f.calls.find(c => c.routes).routes, [
    { prefix: "/", port: 3000, stripPrefix: true },
  ]);
  assert.deepEqual(f.calls.find(c => c.ingress).ingress, {
    listenHost: "127.0.0.1",
    listenPort: 0,
  });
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

test("bindfs tolerates Gondolin's binds, Git excludes are read-only and Claude state is seeded once", async t => {
  const f = mock(t),
    cwd = path.join(f.root, "workspace");
  const session = await createSession({ agent: "claude", cwd }, f.deps);
  const binds = f.calls.filter(c => c.command?.[0] === "/usr/bin/bindfs");
  assert.ok(binds.length > 0 && binds.every(c => c.command.includes("allow_other,nonempty")));
  // The macOS image build drops setuid bits; boot restores the recorded modes,
  // and apt/debconf keep /var/cache and /var/log on the disposable root disk.
  const restore = f.calls.findIndex(c => c.command?.[2]?.includes("< /etc/agent-image-modes"));
  assert.ok(
    restore > f.calls.indexOf(binds.at(-1)) &&
      !f.calls[restore].command.includes("/usr/local/bin/agent-enter"),
  );
  assert.deepEqual(f.specs[0].tmpfs, { "/tmp": {}, "/var/tmp": {}, "/root": { mode: "0700" } });
  const hostnameSetup = f.calls.find(c => c.command?.[2]?.startsWith("hostname "));
  assert.match(
    hostnameSetup.command[2],
    /^hostname claude-vm && .*localhost.*127\.0\.1\.1\\t%s\\n' claude-vm >> \/etc\/hosts$/,
  );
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

test("guest clock follows the Mac from boot and, for Claude, through Mac sleep", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const syncs = f => f.calls.filter(c => c.command?.[0] === "/bin/date");
  const settle = () => new Promise(resolve => setImmediate(resolve));
  for (const agent of ["claude", "pi"]) {
    const f = mock(t);
    const session = await createSession({ agent, cwd: path.join(f.root, "workspace") }, f.deps);
    const [boot] = syncs(f);
    assert.equal(f.calls.indexOf(boot), 0, "the clock is set before any other guest command");
    assert.deepEqual(boot.command.slice(0, 3), ["/bin/date", "-u", "-s"]);
    assert.equal(boot.opts?.env, undefined);
    assert.ok(Math.abs(Number(boot.command[3].slice(1)) - Date.now() / 1000) < 5);
    t.mock.timers.tick(30_000);
    await settle();
    // Pi's idle VM is paused and re-synced by Gondolin; polling would keep waking it.
    const expected = agent === "pi" ? 1 : 2;
    assert.equal(syncs(f).length, expected, agent);
    await session.close();
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal(syncs(f).length, expected, "no sync after close");
  }
});

test("guest local time follows config.json's timezone from boot, without a rebuild", async t => {
  const zoneCall = f => f.calls.find(c => c.command?.[3] === "timezone");
  for (const agent of ["claude", "pi"]) {
    const f = mock(t);
    const session = await createSession({ agent, cwd: path.join(f.root, "workspace") }, f.deps);
    const zone = zoneCall(f);
    assert.deepEqual(zone.command.slice(3), ["timezone", "Asia/Dubai"]);
    assert.equal(zone.opts?.env, undefined, "root stage");
    assert.equal(f.calls.indexOf(zone), 1, "right after the clock, before any agent process");
    assert.equal(f.specs[0].env.TZ, "Asia/Dubai");
    await session.bash("date", session.project.cwd);
    assert.equal(f.calls.at(-1).opts.env.TZ, "Asia/Dubai");
    await session.close();
  }
  // The stage's own script, against a temporary zoneinfo and /etc.
  const f = mock(t);
  await (await createSession({ agent: "pi", cwd: path.join(f.root, "workspace") }, f.deps)).close();
  const { command } = zoneCall(f),
    zoneinfo = path.join(f.root, "zoneinfo"),
    etc = path.join(f.root, "etc");
  fs.mkdirSync(path.join(zoneinfo, "Asia"), { recursive: true });
  fs.mkdirSync(etc);
  fs.writeFileSync(path.join(zoneinfo, "Asia/Dubai"), "TZif");
  const script = command[2]
    .replaceAll("/usr/share/zoneinfo", zoneinfo)
    .replaceAll("/etc/", etc + "/");
  const boot = name => spawnSync("bash", ["-c", script, "timezone", name], { encoding: "utf8" });
  const linked = boot("Asia/Dubai");
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(fs.readlinkSync(path.join(etc, "localtime")), path.join(zoneinfo, "Asia/Dubai"));
  assert.equal(fs.readFileSync(path.join(etc, "timezone"), "utf8"), "Asia/Dubai\n");
  const unknown = boot("Mars/Olympus");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no zoneinfo for Mars\/Olympus/);
  assert.equal(
    fs.readlinkSync(path.join(etc, "localtime")),
    path.join(zoneinfo, "Asia/Dubai"),
    "an unknown zone changes nothing",
  );
  // A zone missing from the image stops launch like every other stage.
  const missing = mock(t, {
    guestResult: c =>
      c[3] === "timezone" ? { exitCode: 1, stderr: "no zoneinfo for Asia/Dubai\n" } : undefined,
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
  assert.deepEqual(zoneCall(utc).command.slice(3), ["timezone", "UTC"]);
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

const CA = "/etc/gondolin/mitm/ca.crt";
const trustCalls = f => f.calls.filter(c => c.command?.includes(CA));

test("each boot trusts Gondolin's CA in the agent's NSS database: root reads it, UID 1000 writes it", async t => {
  for (const agent of ["claude", "pi"]) {
    const f = mock(t);
    await (await createSession({ agent, cwd: path.join(f.root, "workspace") }, f.deps)).close();
    const trust = trustCalls(f);
    assert.equal(trust.length, 1, agent);
    // Root's shell opens the root-only CA; agent-enter drops to UID 1000 for certutil.
    const { command } = trust[0];
    assert.deepEqual(command.slice(0, 2), ["/bin/bash", "-c"]);
    assert.equal(
      command[2],
      'exec /usr/local/bin/agent-enter /bin/bash -c "$1" nss-trust "$2" < "$3"',
    );
    assert.deepEqual(command.slice(-2), ["/home/agent/.pki/nssdb", CA]);
    const probes = f.calls.findIndex(
      c => c.command?.[0] === "/usr/local/bin/agent-enter" && c.command.at(-2) === "probe",
    );
    assert.ok(
      probes >= 0 && f.calls.indexOf(trust[0]) > probes,
      "runs once the probes confirm the agent can write $HOME",
    );
  }
});

test("a failed CA import stops launch with certutil's output and cleans up", async t => {
  const f = mock(t, {
    guestResult: command =>
      command.includes(CA)
        ? {
            exitCode: 255,
            stderr: "certutil: could not authenticate to token NSS Certificate DB.\n",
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
  await (await createSession({ agent: "pi", cwd: path.join(f.root, "workspace") }, f.deps)).close();
  // Root's exact command without the privilege drop, against temporary homes.
  const [{ command }] = trustCalls(f),
    drop = "/usr/local/bin/agent-enter ";
  assert.ok(command[2].includes(drop));
  const boot = (db, ca) =>
    spawnSync("bash", ["-c", command[2].replace(drop, ""), ...command.slice(3, -2), db, ca], {
      encoding: "utf8",
      timeout: 10000,
    });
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
  assert.equal(raced.error, undefined, "no prompt");
  assert.equal(raced.status, 0, raced.stderr);
  const password = path.join(f.root, "password");
  fs.writeFileSync(password, "fixture-password\n");
  const refused = boot(initialized("locked", "-f", password), first);
  assert.equal(refused.error, undefined, "fails instead of hanging");
  assert.notEqual(refused.status, 0);
  assert.notEqual(boot(db, path.join(f.root, "missing.pem")).status, 0);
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
  assert.ok(!f.calls.some(c => c.command?.[0] === "/usr/bin/bindfs"));
  assert.equal(trustCalls(f).length, 0, "no guest home to hold an NSS database");
  assert.equal(f.specs[0].env.GH_TOKEN, undefined);
  assert.equal(session.state, undefined);
  assert.equal(fs.existsSync(path.join(f.root, "state")), false);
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

test("image identity is pinned and command publication is opt-in", () => {
  assert.deepEqual(imageSpec(), imageSpec());
  assert.match(imageSpec().pins.nodeImage, /@sha256:[a-f0-9]{64}$/);
  assert.deepEqual(launchOptions(["--preview", "3000", "--", "-p", "fixture"]), {
    preview: 3000,
    args: ["-p", "fixture"],
  });
  assert.deepEqual(launchOptions(["-p", "fixture"]), {
    preview: undefined,
    args: ["-p", "fixture"],
  });
});
