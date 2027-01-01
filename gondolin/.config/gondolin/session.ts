import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  CONFIG_DIR,
  HOME,
  readJson,
  projectInfo,
  inside,
  quote,
  globalGitConfig,
  guestEnv,
  vfsGuard,
  relativeHiddenPaths,
  type GuardMount,
  selectedTheme,
  setupCommit,
  agyAuthDirectory,
  hasAgyAuth,
} from "./policy.ts";
import { requireImage } from "./image.ts";
import { type Secret, secretDefinitions } from "./credentials.ts";
import { startClipboard } from "./clipboard.ts";
import { createPreviewController, startPreviewControl } from "./preview.ts";
import { loadGondolin } from "./sdk.ts";

// What a test may put in place of the real thing.
type Dependencies = {
  requireImage?: () => { spec: { fingerprint: string }; directory: string };
  config?: Record<string, any>;
  sdk?: any;
  keychainValue?: Parameters<typeof secretDefinitions>[1];
  stateRoot?: string;
  themeFile?: string;
  clock?: { now: () => number; monotonic: () => number };
  startClipboard?: () => Promise<{ route: string; close: () => unknown }>;
};
type Abortable = { signal?: AbortSignal };

// The command that sets the guest's clock to the Mac's.
const setClock = (now = Date.now) => ["/bin/date", "-u", "-s", "@" + (now() / 1000).toFixed(3)];

// Starts one VM for one agent session: checks the image and the options,
// prepares the host side, boots the guest and returns the session. Whatever
// fails, the VM and the clipboard service are closed and nothing runs on the host.
export async function createSession(options, dependencies: Dependencies = {}) {
  const {
    agent,
    cwd = process.cwd(),
    resources = {},
    outputDirectory,
    setupToken = false,
    authOnly = false,
    signal,
    installationDirectory,
  } = options;
  signal?.throwIfAborted();
  if (!["pi", "claude", "agy"].includes(agent)) throw new Error("Unknown agent.");
  if (setupToken && authOnly) throw new Error("Agent startup options conflict.");
  if (authOnly && agent !== "agy") throw new Error("Agent auth-only mode is only for agy.");
  // Verify the image before retrieving secrets or creating any mutable state.
  const { spec, directory } = (dependencies.requireImage ?? requireImage)();
  const config = dependencies.config ?? readJson(path.join(CONFIG_DIR, "config.json"));
  // An IANA name under the guest's /usr/share/zoneinfo; no dots, so no traversal.
  const timezone = config.timezone ?? "UTC";
  if (typeof timezone !== "string" || !/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/.test(timezone))
    throw new Error(
      `Agent VM timezone must be an IANA zone name such as Asia/Dubai; fix "timezone" in ${path.join(CONFIG_DIR, "config.json")}.`,
    );
  const sdk = dependencies.sdk ?? (await loadGondolin(installationDirectory));
  const { VM, createHttpHooks, makePlaceholderFunc } = sdk;
  const noWorkspace = setupToken || authOnly;
  const project = noWorkspace ? null : projectInfo(cwd);
  const definitions: Record<string, Secret> = noWorkspace
    ? {}
    : secretDefinitions(agent, dependencies.keychainValue);
  const secrets = Object.fromEntries(
    Object.entries(definitions).map(([name, { value, hosts, prefix }]) => [
      name,
      { value, hosts, placeholder: makePlaceholderFunc({ prefix, length: 48 }) },
    ]),
  );
  const hooks = createHttpHooks({ secrets, blockInternalRanges: true });
  const httpHooks = hooks.httpHooks;
  const secretEnv: Record<string, string> = hooks.env;
  // TZ reaches every agent process; boot also links /etc/localtime for root
  // stages, sudo and `gondolin attach` shells, which don't get this environment.
  const env: Record<string, string> = { ...guestEnv(secretEnv), TZ: timezone };
  // `just theme`'s selection (THEMES.md), for what is served and what boot sets.
  const theme = selectedTheme(dependencies.themeFile);
  const clock = dependencies.clock ?? { now: () => Date.now(), monotonic: () => performance.now() };
  let clipboard, vm, control;
  try {
    // setup-token mounts no host path and keeps no state.
    // authOnly mounts only the shared agy-auth directory at HOME.
    const {
      mounts,
      hooks: vfsHooks,
      state,
    } = project
      ? await hostMounts(sdk, { agent, project, resources, outputDirectory, theme }, dependencies)
      : authOnly
        ? authMounts(sdk, dependencies)
        : { mounts: {}, hooks: undefined, state: undefined };
    if (project && agent !== "pi") {
      clipboard = await (dependencies.startClipboard ?? startClipboard)();
      env.AGENT_CLIPBOARD_URL = `http://clipboard.agent.internal:18765${clipboard.route}`;
    }
    vm = await VM.create({
      // Pinned, so a missing krun runner stops launch rather than falling back
      // to QEMU. Keep Gondolin's network device: without it, libkrun gives the
      // guest the Mac's own network (TSI), outside Gondolin's policy.
      sandbox: { vmm: "krun", imagePath: directory, debug: false },
      debugLog: null,
      // Gondolin grows the sparse per-session overlay, then runs resize2fs at boot.
      rootfs: { mode: "cow", size: config.disk },
      memory: config.memory,
      cpus: config.cpus,
      startTimeoutMs: 60000,
      sessionLabel: project
        ? `${agent} ${path.basename(project.workspace)}`
        : authOnly
          ? "agy login (no workspace)"
          : "claude setup-token (no mounts)",
      env,
      httpHooks,
      dns: { mode: "synthetic", syntheticHostMapping: "per-host" },
      // Gondolin's default set also hides /var/cache and /var/log behind tmpfs,
      // leaving apt/debconf without their directories. The cow root is discarded.
      tmpfs: { "/tmp": {}, "/var/tmp": {}, "/root": { mode: "0700" } },
      ...(clipboard
        ? { tcp: { hosts: { "clipboard.agent.internal:18765": `127.0.0.1:${clipboard.port}` } } }
        : {}),
      // setup-token mounts no host path, but keeps an (empty) VFS: Gondolin injects
      // its read-only TLS interception CA through it, and HTTPS fails without it.
      vfs: {
        mounts: project || authOnly ? mounts : {},
        ...(vfsHooks ? { hooks: vfsHooks } : {}),
        fuseMount: "/mnt/agent-host",
      },
    });
    signal?.throwIfAborted();
    await bootGuest(vm, {
      agent,
      project,
      authOnly,
      mounts,
      timezone,
      theme,
      fingerprint: spec.fingerprint,
      signal,
      definitions,
      secretEnv,
      clock,
    });
    const preview = project ? createPreviewController(vm) : undefined;
    if (project && preview) {
      control = await startPreviewControl({
        vm,
        agent,
        project,
        controller: preview,
        stateRoot: dependencies.stateRoot,
      });
    }
    return await openSession(vm, {
      agent,
      project,
      env,
      state,
      clipboard,
      preview,
      control,
      clock,
    });
  } catch (error) {
    await Promise.allSettled([control?.close(), vm?.close(), clipboard?.close()]);
    if (signal?.aborted) throw new Error("Agent startup cancelled; no host fallback.");
    // Do not include SDK requests, environments or token-bearing exception data.
    if (
      error instanceof Error &&
      /^(Guest |Pinned |Agent |Start |Gondolin |Git |Keychain )/.test(error.message)
    )
      throw error;
    throw new Error(
      "Gondolin launch failed. Check npm ci --prefix ~/.config/gondolin (SDK, daemon and krun runner) and agent-vm build on the Mac; nothing ran on the host.",
    );
  }
}

// The host side of an agy login/logout session: only the shared agy-auth
// directory is mounted, never a workspace or Git directory.
function authMounts(sdk, dependencies) {
  const { ReadonlyProvider, nativeMounts } = sdk;
  const stateRoot = dependencies.stateRoot ?? path.join(os.homedir(), ".local/state/agent-vm");
  const authDir = agyAuthDirectory(stateRoot);
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(authDir).isSymbolicLink())
    throw new Error("Agent state root must not be a symlink; repair it on the Mac.");
  for (const directory of [".pi", ".claude"])
    fs.mkdirSync(path.join(authDir, directory), { recursive: true, mode: 0o700 });
  const realAuthDir = fs.realpathSync(authDir);
  const mounts = {
    [HOME]: nativeMounts.host(realAuthDir),
    [HOME + "/.pi"]: new ReadonlyProvider(nativeMounts.memory()),
    [HOME + "/.claude"]: new ReadonlyProvider(nativeMounts.memory()),
  };
  const hooks = {
    before: vfsGuard([
      {
        mountPath: HOME,
        root: realAuthDir,
        readOnly: [CONFIG_DIR],
        protectedNames: [".pi", ".claude"],
      },
    ]),
  };
  return { mounts, hooks, state: authDir };
}

// The host side of a project session: what the guest may see, and where its
// state lives. Returns the mounts by guest path, top-level VFS hooks, and the state directory.
async function hostMounts(
  sdk,
  { agent, project, resources, outputDirectory, theme },
  dependencies,
) {
  const { RealFSProvider, ReadonlyProvider, MemoryProvider, nativeMounts } = sdk;
  const mounts = {};
  const guardedMounts: GuardMount[] = [];
  const stateRoot = dependencies.stateRoot ?? path.join(os.homedir(), ".local/state/agent-vm");
  const roPaths = [CONFIG_DIR];
  const hidden = [path.join(project.workspace, "_models")];
  // Legacy folded Stow layouts can put host auth in the source checkout. Do
  // not expose those files even when the user selects that checkout as workspace.
  for (const name of [
    ".pi/agent/auth.json",
    ".claude/.credentials.json",
    ".claude.json",
    ".gemini/antigravity-cli/antigravity-oauth-token",
    ".gemini/oauth_creds.json",
    ".gemini/jetski-standalone-oauth-token",
  ]) {
    try {
      hidden.push(fs.realpathSync(path.join(os.homedir(), name)));
    } catch {
      /* Absent host state. */
    }
  }
  const hostMount = (mountPath: string, root: string, guardOptions: Partial<GuardMount> = {}) => {
    const realRoot = fs.realpathSync(root);
    const hide = relativeHiddenPaths(realRoot, hidden);
    mounts[mountPath] = nativeMounts.host(realRoot, hide.length ? { hide } : undefined);
    guardedMounts.push({
      mountPath,
      root: realRoot,
      readOnly: roPaths,
      hidden,
      gitCommon: project.common,
      ...guardOptions,
    });
  };
  const memory = new MemoryProvider();
  const put = async (file, content) => {
    await memory.mkdir(path.posix.dirname(file), { recursive: true });
    const handle = await memory.open(file, "w");
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
  };
  hostMount(project.workspace, project.workspace);
  if (project.common && !inside(project.workspace, project.common))
    hostMount(project.common, project.common);
  // Keep only this agent/project's mutable home, never the user's real home.
  const state = path.join(stateRoot, project.key, agent, "home");
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(state).isSymbolicLink())
    throw new Error("Agent state root must not be a symlink; repair it on the Mac.");
  for (const directory of [".pi", ".claude"])
    fs.mkdirSync(path.join(state, directory), { recursive: true, mode: 0o700 });
  if (agent === "claude") {
    // A project's shared state starts past first-run onboarding. The guest can
    // replace this directory, so never follow a symlink or overwrite Claude's file.
    const claudeState = path.join(state, "claude-state");
    fs.mkdirSync(claudeState, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(claudeState).isSymbolicLink())
      throw new Error("Agent state root must not be a symlink; repair it on the Mac.");
    try {
      fs.writeFileSync(
        path.join(claudeState, ".claude.json"),
        JSON.stringify({ hasCompletedOnboarding: true }) + "\n",
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  let authDir;
  if (agent === "agy") {
    authDir = agyAuthDirectory(stateRoot);
    if (fs.lstatSync(authDir, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("Agent state root must not be a symlink; repair it on the Mac.");
    if (!hasAgyAuth(authDir))
      throw new Error(
        "Agent VM login missing for agy. Run: agy login (signs in inside a throwaway VM with no workspace mounted).",
      );
    // A project's shared state starts past first-run onboarding. The guest can
    // replace any of these directories, so never follow a symlink or overwrite agy's file.
    let agyCache = state;
    for (const segment of [".gemini", "antigravity-cli", "cache"]) {
      agyCache = path.join(agyCache, segment);
      const stat = fs.lstatSync(agyCache, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink())
        throw new Error("Agent state root must not be a symlink; repair it on the Mac.");
      if (!stat) fs.mkdirSync(agyCache, { mode: 0o700 });
    }
    try {
      fs.writeFileSync(
        path.join(agyCache, "onboarding.json"),
        JSON.stringify({
          consumerOnboardingComplete: true,
          enterpriseOnboardingComplete: true,
          onboardingComplete: true,
        }) + "\n",
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  hostMount(HOME, state, agent === "agy" ? { protectedNames: [".pi", ".claude"] } : {});
  mounts[HOME + "/.pi"] = new ReadonlyProvider(nativeMounts.memory());
  mounts[HOME + "/.claude"] = new ReadonlyProvider(nativeMounts.memory());
  if (agent === "agy") {
    mounts["/etc/agent-auth"] = new ReadonlyProvider(new RealFSProvider(authDir));
  } else {
    fs.mkdirSync(path.join(state, ".gemini"), { recursive: true, mode: 0o700 });
    mounts[HOME + "/.gemini"] = new ReadonlyProvider(nativeMounts.memory());
  }
  await put("/gitconfig", globalGitConfig(project.identity, project.gitSettings));
  const checkout = path.resolve(CONFIG_DIR, "../../..");
  // Host Git's global excludes keep editor and agent scratch files out of guest commits.
  const ignore = [
    path.join(checkout, "git/.config/git/ignore"),
    path.join(os.homedir(), ".config/git/ignore"),
  ].find(file => fs.existsSync(file));
  await put("/gitignore", ignore ? fs.readFileSync(ignore) : "");
  // For an agent to judge the VM's size: the report the guest's Node runs, and
  // beside it the little that only the Mac knows. No path, name or setting of
  // the Mac goes with it.
  await put("/vm-report.ts", fs.readFileSync(path.join(CONFIG_DIR, "guest/vm-report.ts")));
  await put(
    "/vm.json",
    JSON.stringify({
      host: { cpus: os.availableParallelism(), memory: os.totalmem() },
      commit: setupCommit(),
    }) + "\n",
  );
  const source = fs.existsSync(path.join(checkout, "claude/.config/agent-vm/claude/settings.json"))
    ? path.join(checkout, "claude/.config/agent-vm/claude")
    : path.join(os.homedir(), ".config/agent-vm/claude");
  roPaths.push(fs.realpathSync(source), path.join(checkout, "gondolin/.local/bin"));
  // Claude's theme follows `just theme` at each launch (THEMES.md). The tracked
  // file names Gruvbox; served as managed settings, /theme can't override it.
  const settings = readJson(path.join(source, "settings.json"));
  if (theme === "nord" && fs.existsSync(path.join(source, "themes/nord.json")))
    settings.theme = "custom:nord";
  await put("/claude/settings.json", JSON.stringify(settings, null, 2) + "\n");
  // The Mac's own Claude files: the checkout's copy, else the one Stow linked.
  const personal = (name: string) =>
    [path.join(checkout, "claude/.claude", name), path.join(os.homedir(), ".claude", name)].find(
      file => fs.existsSync(file),
    );
  // One set of personal instructions: the Mac's file, then what only
  // applies inside a VM.
  const instructions = personal("CLAUDE.md");
  if (!instructions) throw new Error("Claude's CLAUDE.md is missing; run just stowall on the Mac.");
  await put(
    "/claude/CLAUDE.md",
    fs.readFileSync(instructions, "utf8").trimEnd() +
      "\n" +
      fs.readFileSync(path.join(CONFIG_DIR, "claude-vm.md"), "utf8"),
  );
  // The status line's script, which the guest's Node runs. Without it the
  // line is blank; that must not stop a session.
  const statusLine = personal("statusline.ts");
  if (statusLine) await put("/claude/statusline.ts", fs.readFileSync(statusLine));
  // The global skills: only the ones tracked in this checkout, one SKILL.md
  // each. Never the Mac's other personal skills, nor what a link there names.
  await memory.mkdir("/claude/skills", { recursive: true });
  const skills = path.join(checkout, "claude/.claude/skills");
  for (const entry of fs.existsSync(skills)
    ? fs.readdirSync(skills, { withFileTypes: true })
    : []) {
    const file = path.join(skills, entry.name, "SKILL.md");
    if (entry.isDirectory() && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
      await put(`/claude/skills/${entry.name}/SKILL.md`, fs.readFileSync(file));
  }
  for (const name of fs.readdirSync(path.join(source, "themes")).filter(f => f.endsWith(".json")))
    await put("/claude/themes/" + name, fs.readFileSync(path.join(source, "themes", name)));
  // agy follows `just theme` using custom schemes from agy-themes/ for both
  // gruvbox and nord. --settings refuses custom scheme names, so boot.ts
  // selects the active scheme in agy's saved settings on every launch.
  const agySettings = readJson(path.join(CONFIG_DIR, "agy-settings.json"));
  agySettings.trustedWorkspaces = [project.workspace];
  await put("/agy/settings.json", JSON.stringify(agySettings, null, 2) + "\n");
  const agyThemes = path.join(CONFIG_DIR, "agy-themes");
  for (const name of fs.readdirSync(agyThemes).filter(f => f.endsWith(".json")))
    await put("/agy/themes/" + name, fs.readFileSync(path.join(agyThemes, name)));
  mounts["/etc/agent-config"] = new ReadonlyProvider(memory);
  if (outputDirectory)
    mounts["/pi-output"] = new ReadonlyProvider(new RealFSProvider(outputDirectory));
  for (const [guest, host] of Object.entries(resources))
    mounts[guest] = new ReadonlyProvider(new RealFSProvider(host));
  // Build the guard after roPaths has all read-only host roots.
  return { mounts, hooks: { before: vfsGuard(guardedMounts) }, state };
}

// Boots the guest: every stage runs as root in the VM and must succeed, or the
// launch stops with that stage's name and its redacted output.
async function bootGuest(
  vm,
  {
    agent,
    project,
    authOnly,
    mounts,
    timezone,
    theme,
    fingerprint,
    signal,
    definitions,
    secretEnv,
    clock,
  }: Abortable & {
    agent: string;
    project: ReturnType<typeof projectInfo> | null;
    authOnly: boolean;
    mounts: Record<string, unknown>;
    timezone: string;
    theme: string;
    fingerprint: string;
    definitions: Record<string, Secret>;
    secretEnv: Record<string, string>;
    clock: { now: () => number; monotonic: () => number };
  },
) {
  const checked = async (stage, command, opts = {}) => {
    signal?.throwIfAborted();
    const result = await vm.exec(command, { signal, ...opts });
    if (result.exitCode !== 0) {
      // The boot script puts the stage that failed on its first line.
      let stderr = String(result.stderr ?? "");
      const named = /^boot stage: (.*)\n?/.exec(stderr);
      if (named) [stage, stderr] = [named[1], stderr.slice(named[0].length)];
      const streams = { stderr, stdout: result.stdout };
      // Only setup-command output, never SDK exceptions/requests or env dumps.
      // Redact before truncation so a boundary cannot expose a partial token.
      const sensitive = [
        ...Object.values(definitions).map(d => d.value),
        ...Object.values(secretEnv),
      ]
        .filter(value => typeof value === "string" && value.length)
        .sort((a, b) => b.length - a.length);
      const diagnostic = (value, limit = 4096) => {
        let text = String(value ?? "");
        for (const secret of sensitive) text = text.replaceAll(secret, "[redacted]");
        return JSON.stringify(text.length > limit ? "[truncated] " + text.slice(-limit) : text);
      };
      const output = ["stderr", "stdout"]
        .filter(stream => streams[stream])
        .map(stream => `${stream}: ${diagnostic(streams[stream])}`);
      throw new Error(
        `Guest initialization failed during ${diagnostic(stage, 256)} (exit ${result.exitCode}; no host fallback).${output.length ? "\n" + output.join("\n") : ""}`,
      );
    }
    return result;
  };
  const marker = JSON.parse(await vm.fs.readFile("/etc/agent-image.json", { encoding: "utf8" }));
  if (marker.fingerprint !== fingerprint)
    throw new Error("Guest image is stale; run agent-vm build on the Mac.");
  // Gondolin backdates its TLS interception certificates by only five minutes,
  // and krun lacks QMP idle pause so it never re-syncs the guest clock on resume.
  // Mac sleep leaves the guest behind, failing HTTPS to newly seen hosts and apt's date checks.
  await checked("guest clock sync", setClock(clock.now));
  // Everything else the guest needs before an agent starts is guest/boot.ts,
  // run as root by the image's Node. It names the stage that fails.
  const plan = {
    timezone,
    ...(project && {
      project: {
        agent,
        hostname: `${agent}-vm`,
        home: HOME,
        workspace: project.workspace,
        mounts: Object.keys(mounts).sort((a, b) => a.length - b.length),
        // The `name` in agy-themes/<scheme>.json.
        ...(agent === "agy" && {
          colorScheme: theme === "nord" ? "nord" : "gruvbox-dark-hard",
        }),
      },
    }),
    ...(!project &&
      authOnly && {
        auth: {
          hostname: "agy-vm",
          home: HOME,
          mounts: Object.keys(mounts).sort((a, b) => a.length - b.length),
        },
      }),
  };
  let script;
  try {
    script = fs.readFileSync(path.join(CONFIG_DIR, "guest/boot.ts"));
  } catch {
    throw new Error("Agent VM boot script is missing; run just stowall on the Mac.");
  }
  await checked(
    "guest boot",
    ["/usr/local/bin/node", "--input-type=module-typescript", "-", "boot", JSON.stringify(plan)],
    { stdin: script },
  );
}

// What the agent's side holds: the VM, its optional host-only preview control,
// and the only ways to run or write anything, all as the guest's user.
async function openSession(vm, { agent, project, env, state, clipboard, preview, control, clock }) {
  // krun lacks QMP idle pause, so no agent gets automatic clock re-sync after
  // Mac sleep. Compare wall and monotonic time on a host interval and only sync
  // the guest clock when they diverge by more than five seconds.
  let lastWall = clock.now();
  let lastMono = clock.monotonic();
  const clockTimer = setInterval(() => {
    const wall = clock.now();
    const mono = clock.monotonic();
    const drift = Math.abs(wall - lastWall - (mono - lastMono));
    lastWall = wall;
    lastMono = mono;
    if (drift > 5_000) {
      Promise.resolve()
        .then(() => vm.exec(setClock(clock.now)))
        .catch(() => {});
    }
  }, 15_000);
  clockTimer.unref();
  let closed = false;
  return {
    vm,
    project,
    env,
    state,
    preview,
    controlSocket: control?.socketPath,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(clockTimer);
      try {
        await control?.close();
      } finally {
        try {
          await vm.close();
        } finally {
          await clipboard?.close();
        }
      }
    },
    // The SDK merges VM defaults (including its CA bundle variables) with this
    // allowlisted environment. Never pass options.env supplied by Pi's host Bash tool.
    exec(command, opts: Record<string, any> = {}) {
      return vm.exec(["/usr/local/bin/agent-enter", ...command], {
        ...opts,
        env,
        cwd: opts.cwd ?? project?.cwd ?? HOME,
      });
    },
    // Pi's write/edit tools create files as the same non-root user as its bash
    // tool. The SDK's vm.fs runs as root and would leave root-owned guest files.
    async writeFile(file, content, { signal }: Abortable = {}) {
      const result = await vm.exec(
        ["/usr/local/bin/agent-enter", "/bin/sh", "-c", 'cat > "$1"', "sh", file],
        { env, signal, cwd: project?.cwd ?? HOME, stdin: Buffer.from(content) },
      );
      if (result.exitCode !== 0)
        throw new Error(
          `Guest write failed: ${String(result.stderr ?? "").trim() || "exit " + result.exitCode}`,
        );
    },
    async mkdir(directory, { signal }: Abortable = {}) {
      const result = await vm.exec(
        ["/usr/local/bin/agent-enter", "/bin/mkdir", "-p", "--", directory],
        { env, signal, cwd: project?.cwd ?? HOME },
      );
      if (result.exitCode !== 0)
        throw new Error(
          `Guest mkdir failed: ${String(result.stderr ?? "").trim() || "exit " + result.exitCode}`,
        );
    },
    async bash(
      command,
      directory,
      {
        onData,
        signal,
        timeout,
      }: Abortable & { onData?: (chunk: Buffer) => void; timeout?: number } = {},
    ) {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = timeout > 0 ? setTimeout(abort, timeout * 1000) : null;
      try {
        const proc = vm.exec(
          ["/usr/local/bin/agent-enter", "/bin/bash", "--noprofile", "--norc", "-c", command],
          { cwd: directory, env, signal: controller.signal, stdout: "pipe", stderr: "pipe" },
        );
        for await (const chunk of proc.output()) onData?.(chunk.data);
        const result = await proc;
        if (controller.signal.aborted)
          throw new Error(signal?.aborted ? "aborted" : `timeout:${timeout}`);
        return { exitCode: result.exitCode };
      } catch (error) {
        if (controller.signal.aborted)
          throw new Error(signal?.aborted ? "aborted" : `timeout:${timeout}`);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    },
  };
}
