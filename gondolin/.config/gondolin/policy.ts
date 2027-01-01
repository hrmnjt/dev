// Host policy shared by Pi, Claude Code and Antigravity CLI. No agent process runs here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const CONFIG_DIR = path.dirname(fileURLToPath(import.meta.url));
export const HOME = "/home/agent";
export const inside = (root, file) =>
  file === root || file.startsWith(root.endsWith("/") ? root : root + "/");
export const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
export const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));
export const pins = readJson(path.join(CONFIG_DIR, "pins.json"));
// `just theme` records one line, gruvbox or nord, in the Mac's state directory
// (THEMES.md). As in Zsh and Neovim, anything else or no file means Gruvbox.
export const themeFile = (env = process.env, home = os.homedir()) =>
  path.join(env.XDG_STATE_HOME || path.join(home, ".local/state"), "hrmnjt-dev/theme");
export function selectedTheme(file = themeFile()) {
  try {
    return fs.readFileSync(file, "utf8").split("\n")[0].trim() === "nord" ? "nord" : "gruvbox";
  } catch {
    return "gruvbox";
  }
}
const gitEnv = () => ({
  PATH: process.env.PATH,
  HOME: os.homedir(),
  LANG: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
});
function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, "-c", "core.fsmonitor=false", ...args], {
    env: gitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
// The commit of the checkout this launcher runs from, for the guest's report.
// Null when the launcher is not at its place in a Git checkout.
export function setupCommit(directory = CONFIG_DIR): string | null {
  try {
    const [prefix, commit] = git(directory, ["rev-parse", "--show-prefix", "HEAD"]).split("\n");
    return prefix === "gondolin/.config/gondolin/" ? commit : null;
  } catch {
    return null;
  }
}
export function projectInfo(cwd, home = os.homedir()) {
  cwd = fs.realpathSync(cwd);
  home = fs.realpathSync(home);
  const privateRoots = [
    ".config",
    ".pi",
    ".claude",
    ".gemini",
    ".ssh",
    ".aws",
    ".azure",
    ".gnupg",
    ".kube",
    ".docker",
    "Library",
    ".local",
  ].map(name => {
    const file = path.join(home, name);
    try {
      return fs.realpathSync(file);
    } catch {
      return file;
    }
  });
  if (inside(cwd, home) || privateRoots.some(root => inside(root, cwd)))
    throw new Error(
      "Refusing a home/root/config workspace; start from a dedicated project directory on the Mac.",
    );
  let workspace = cwd,
    common = null;
  try {
    workspace = fs.realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]));
    common = fs.realpathSync(git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
  } catch (error) {
    // Only an ordinary non-repository directory is allowed to lack Git metadata.
    if (!String(error.stderr).includes("not a git repository"))
      throw new Error("Cannot inspect Git metadata; repair this checkout with host Git.");
  }
  if (
    inside(workspace, home) ||
    privateRoots.some(root => inside(root, workspace)) ||
    (common && inside(common, home))
  )
    throw new Error(
      "Refusing mounts that expose the host home; repair/select a dedicated project on the Mac.",
    );
  const primary = common ?? workspace;
  const gitSettings = hostGitSettings(home);
  const file = identityFile(gitSettings, primary, home);
  let identity = null;
  if (file) {
    try {
      const field = key =>
        execFileSync("git", ["config", "--file", file, "--get", key], {
          env: gitEnv(),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
      identity = { name: field("user.name"), email: field("user.email") };
      if (!identity.name || !identity.email || /[\r\n\0]/.test(identity.name + identity.email))
        throw new Error();
    } catch {
      throw new Error(
        `Git identity missing or invalid; repair ${file} on the Mac (no fallback identity).`,
      );
    }
  }
  return {
    cwd,
    workspace,
    common,
    primary,
    identity,
    gitSettings,
    key: createHash("sha256").update(primary).digest("hex").slice(0, 24),
  };
}

type Setting = [key: string, value: string | undefined];
// The Mac's Git config (git/.config/git/config, deployed by Stow) as settings
// in file order. Without the file there is no identity anywhere, and the
// guest's Git keeps its own defaults.
function hostGitSettings(home: string): Setting[] {
  const file = path.join(home, ".config/git/config");
  if (!fs.existsSync(file)) return [];
  let listed: string;
  try {
    listed = execFileSync("git", ["config", "--file", file, "--list", "-z"], {
      env: gitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(`Cannot read ${file}; repair it on the Mac (no fallback identity).`);
  }
  return listed
    .split("\0")
    .filter(Boolean)
    .map((entry): Setting => {
      const at = entry.indexOf("\n");
      return at < 0 ? [entry, undefined] : [entry.slice(0, at), entry.slice(at + 1)];
    });
}
// The file that holds a repository's identity, by the Mac's own rule: each
// `includeIf "gitdir:<directory>/"` names the file for the repositories under
// that directory. As in Git the last match wins, and no match means no
// identity. A condition this cannot apply stops the session; skipping it
// could select the wrong identity.
function identityFile(settings: Setting[], primary: string, home: string): string | null {
  const expand = (file: string) =>
    file.startsWith("~/")
      ? path.join(home, file.slice(2))
      : path.resolve(home, ".config/git", file);
  let selected: string | null = null;
  for (const [key, value] of settings) {
    const condition = /^includeif\.(.*)\.path$/.exec(key)?.[1];
    if (condition === undefined) continue;
    const directory = /^gitdir:((?:~\/|\/)[^*?[\\]*)\/$/.exec(condition)?.[1];
    if (!directory || !value)
      throw new Error(
        `Cannot apply includeIf "${condition}" from the Mac's Git config; write it as gitdir:<directory>/ (no fallback identity).`,
      );
    if (inside(expand(directory), primary)) selected = expand(value);
  }
  return selected;
}

// What never crosses from the Mac's Git config: what selects the identity, and
// what the guest sets for itself below. A setting that needs something only
// the Mac has belongs here too.
const GUEST_OWNED = /^(include|includeif|user|credential|url|safe)\.|^core\.excludesfile$/;
const quoted = (text: string) =>
  `"${text.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;
// One setting in Git's config syntax.
function configEntry([key, value]: Setting): string {
  const first = key.indexOf("."),
    last = key.lastIndexOf(".");
  const subsection = first === last ? "" : " " + quoted(key.slice(first + 1, last));
  const assigned = value === undefined ? "" : " = " + quoted(value);
  return `[${key.slice(0, first)}${subsection}]\n\t${key.slice(last + 1)}${assigned}\n`;
}
// The guest's global Git config: the Mac's settings, then what the guest owns,
// which wins. The session serves the excludes file read-only.
export function globalGitConfig(identity, settings: Setting[] = []) {
  const carried = settings.filter(([key]) => !GUEST_OWNED.test(key)).map(configEntry);
  const user = identity
    ? configEntry(["user.name", identity.name]) + configEntry(["user.email", identity.email])
    : "";
  return `${carried.join("")}[user]
\tuseConfigOnly = true
${user}[core]
\texcludesFile = /etc/agent-config/gitignore
[safe]
\tdirectory = *
[url "https://github.com/"]
\tinsteadOf = git@github.com:
\tinsteadOf = ssh://git@github.com/
[credential "https://github.com"]
\thelper =
\thelper = "!f() { echo username=x-access-token; echo \\"password=$GH_TOKEN\\"; }; f"
`;
}

// No host environment spread: no SSH agent, auth, Git identity overrides, proxy,
// startup injection, or CLI integration sockets cross into the guest.
export function guestEnv(secretEnv: Record<string, string> = {}, terminal = process.env) {
  const env: Record<string, string> = {
    HOME,
    USER: "agent",
    LOGNAME: "agent",
    PATH: "/usr/local/bin:/usr/bin:/bin",
    LANG: "C.UTF-8",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    XDG_CONFIG_HOME: HOME + "/.config",
    XDG_DATA_HOME: HOME + "/.local/share",
    XDG_CACHE_HOME: HOME + "/.cache",
    GIT_CONFIG_GLOBAL: "/etc/agent-config/gitconfig",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_VALUE_0: "true",
    CLAUDE_CONFIG_DIR: HOME + "/claude-state",
    DISABLE_AUTOUPDATER: "1",
    PLAYWRIGHT_BROWSERS_PATH: "/opt/playwright",
    DISPLAY: ":0",
    // A Mac-built .venv cannot run in Linux, and rebuilding it would break the
    // Mac's copy. uv keeps the guest's project environment beside it instead;
    // its cache is on another mount, so copy rather than hardlink.
    UV_PROJECT_ENVIRONMENT: ".venv-vm",
    UV_LINK_MODE: "copy",
    // Node reads Gondolin's CA from the runtime bundle curl uses (system CAs
    // plus that CA), a guest file that is world-readable.
    NODE_EXTRA_CA_CERTS: "/run/gondolin/ca-certificates.crt",
    ...secretEnv,
  };
  // Terminal detection only: never forward Rex's RPC socket or hook commands.
  for (const key of ["TERM_PROGRAM", "TERM_PROGRAM_VERSION", "PI_PROGRAM_STATUS"]) {
    if (typeof terminal[key] === "string") env[key] = terminal[key];
  }
  return env;
}

const denied = message => Object.assign(new Error(message), { code: "EROFS", errno: -30 });
const mutating = new Set([
  "mkdir",
  "rmdir",
  "unlink",
  "rename",
  "link",
  "symlink",
  "chmod",
  "chown",
  "utimes",
  "truncate",
  "write",
  "writeFile",
]);
const destructive = new Set(["rename", "rmdir", "unlink"]);
const noFollow = new Set(["lstat", "unlink", "rmdir", "rename", "symlink", "readlink"]);
export type GuardMount = {
  mountPath: string;
  root: string;
  readOnly?: string[];
  hidden?: string[];
  gitCommon?: string | null;
  protectedNames?: string[];
};
function canonicalize(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}
export function relativeHiddenPaths(root: string, hidden: string[]): string[] {
  const realRoot = fs.realpathSync(root);
  const paths = [];
  for (const entry of hidden) {
    const realEntry = canonicalize(entry);
    if (inside(realRoot, realEntry) && realEntry !== realRoot) {
      paths.push("/" + path.relative(realRoot, realEntry).split(path.sep).join("/"));
    }
  }
  return Array.from(new Set(paths));
}
// Top-level VFS before-hook receiving full guest paths. Dispatches each path
// by longest matching guarded mount prefix back to its host root so host mounts
// stay on Gondolin's native daemon path. RealFSProvider separately rejects symlink escapes.
export function vfsGuard(mounts: GuardMount[]) {
  const resolved = (file: string, depth = 0): string => {
    if (depth > 40) throw denied("Mount escape denied");
    let current = file;
    const suffix: string[] = [];
    while (true) {
      try {
        return path.join(fs.realpathSync(current), ...suffix);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const stat = fs.lstatSync(current, { throwIfNoEntry: false });
        if (stat?.isSymbolicLink()) {
          const target = path.resolve(path.dirname(current), fs.readlinkSync(current));
          return resolved(path.join(target, ...suffix), depth + 1);
        }
        const parent = path.dirname(current);
        if (parent === current) throw error;
        suffix.unshift(path.basename(current));
        current = parent;
      }
    }
  };
  const entries = mounts
    .map(mount => {
      const mountPath = path.posix.resolve("/", mount.mountPath);
      const root = fs.realpathSync(mount.root);
      const readOnly = (mount.readOnly ?? []).map(canonicalize);
      const hidden = (mount.hidden ?? []).map(canonicalize);
      const gitCommon = mount.gitCommon ? canonicalize(mount.gitCommon) : null;
      const protectedSet = new Set(mount.protectedNames ?? [".pi", ".claude", ".gemini"]);
      const isProtected = absolute =>
        absolute.split("/").some(part => protectedSet.has(part)) ||
        readOnly.some(p => inside(p, absolute)) ||
        (gitCommon && inside(path.join(gitCommon, "hooks"), absolute)) ||
        /(^|\/)\.git\/hooks(\/|$)/.test(absolute);
      const hasProtectedDescendant = file => {
        if (
          readOnly.some(p => inside(file, p)) ||
          (gitCommon && inside(file, path.join(gitCommon, "hooks")))
        )
          return true;
        let stat;
        try {
          stat = fs.lstatSync(file);
        } catch (error) {
          if (error.code === "ENOENT") return false;
          throw error;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
        for (const entry of fs.readdirSync(file)) {
          const child = path.join(file, entry);
          if (isProtected(child) || hasProtectedDescendant(child)) return true;
        }
        return false;
      };
      return { mountPath, root, hidden, isProtected, hasProtectedDescendant };
    })
    .sort((a, b) => b.mountPath.length - a.mountPath.length);
  const isWorktreePointer = file => {
    if (path.basename(file) !== ".git") return false;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return Boolean(stat && !stat.isDirectory());
  };
  return ({ op, path: file, oldPath, newPath, flags }) => {
    const writing =
      mutating.has(op) ||
      (op === "open" &&
        (typeof flags === "number"
          ? (flags & 3) !== 0 || (flags & 0x640) !== 0
          : /[wa+]/.test(flags ?? "")));
    const targets: [unknown, boolean][] = [];
    if (file !== undefined) targets.push([file, !noFollow.has(op)]);
    if (oldPath !== undefined) targets.push([oldPath, op === "link"]);
    if (newPath !== undefined) targets.push([newPath, false]);
    for (const [input, follow] of targets) {
      if (typeof input !== "string" || input.includes("\0")) throw denied("Mount escape denied");
      const guestPath = path.posix.resolve("/", input);
      const mount = entries.find(entry => inside(entry.mountPath, guestPath));
      if (!mount) {
        if (destructive.has(op) && entries.some(entry => inside(guestPath, entry.mountPath)))
          throw denied("Cannot move/remove a protected ancestor");
        continue;
      }
      const relative =
        guestPath === mount.mountPath
          ? "/"
          : mount.mountPath === "/"
            ? guestPath
            : guestPath.slice(mount.mountPath.length);
      const absolute = path.resolve(mount.root, "." + relative);
      if (!inside(mount.root, absolute)) throw denied("Mount escape denied");
      const real = follow
        ? resolved(absolute)
        : absolute === mount.root
          ? mount.root
          : path.join(resolved(path.dirname(absolute)), path.basename(absolute));
      if (!inside(mount.root, real)) throw denied("Mount escape denied");
      // Let reads on hidden paths reach the native ShadowProvider/hide layer
      // so they return ENOENT and stay omitted from readdir.
      if (!writing) continue;
      if (mount.hidden.some(p => inside(p, absolute) || inside(p, real)))
        throw denied("Path is not exposed to the VM");
      if (mount.isProtected(absolute) || mount.isProtected(real))
        throw denied("Agent configuration and Git hooks are read-only");
      // Never replace the linked-worktree pointer itself.
      if (isWorktreePointer(absolute) || isWorktreePointer(real))
        throw denied("Git worktree pointer is read-only");
      if (
        destructive.has(op) &&
        (mount.hasProtectedDescendant(absolute) || mount.hidden.some(p => inside(absolute, p)))
      )
        throw denied("Cannot move/remove a protected ancestor");
      if (!["unlink", "rename", "mkdir", "symlink"].includes(op)) {
        try {
          const stat = fs.statSync(real);
          if (stat.isFile() && stat.nlink > 1)
            throw denied("Hard-linked files cannot be mutated through a host mount");
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
  };
}

export function parsePreview(value) {
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535)
    throw new Error("Preview needs a guest port between 1 and 65535.");
  return Number(value);
}
export function agyAuthDirectory(stateRoot = path.join(os.homedir(), ".local/state/agent-vm")) {
  return path.join(stateRoot, "agy-auth");
}
const AGY_AUTH_SKIP_DIRS = new Set(["brain", "cache", "conversations", "logs"]);
const isAgyAuthFile = name =>
  name !== "settings.json" && name !== ".DS_Store" && !name.endsWith(".log");
// True only when dir is a real directory holding at least one credential-like
// regular file (not settings, logs or conversation state).
export function hasAgyAuth(dir) {
  const rootStat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return false;
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!AGY_AUTH_SKIP_DIRS.has(entry.name) && walk(path.join(current, entry.name)))
          return true;
      } else if (entry.isFile() && isAgyAuthFile(entry.name)) {
        return true;
      }
    }
    return false;
  };
  return walk(dir);
}
export function agentCommand(agent, args = []) {
  if (agent === "claude") {
    if (
      args.some(a => /^(login|logout|auth|setup-token|update|upgrade|install|uninstall)$/.test(a))
    )
      throw new Error(
        "Login/update/install commands are disabled; use the documented host setup-token flow or rebuild the pinned image.",
      );
    return [
      "/usr/local/bin/claude",
      "--dangerously-skip-permissions",
      "--settings",
      "/etc/agent-config/claude/settings.json",
      ...args,
    ];
  }
  if (agent === "agy") {
    if (args.some(a => /^(login|logout|update|install)$/.test(a)))
      throw new Error(
        "Login/logout/update/install commands are disabled in work sessions; run agy login/logout or rebuild the pinned image.",
      );
    return [
      "/usr/local/bin/agy",
      "--dangerously-skip-permissions",
      "--settings",
      "/etc/agent-config/agy/settings.json",
      ...args,
    ];
  }
  throw new Error("Expected claude or agy.");
}
