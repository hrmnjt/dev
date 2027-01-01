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
  "truncate",
  "write",
  "writeFile",
]);
const destructive = new Set(["rename", "rmdir", "unlink"]);
// Hook paths are provider-relative, checked before every operation including
// open/truncate/rename/link. RealFSProvider separately rejects symlink escapes.
export function providerGuard(
  root,
  {
    readOnly = [],
    hidden = [],
    gitCommon = null,
    protectedNames = [".pi", ".claude", ".gemini"],
  } = {},
) {
  root = fs.realpathSync(root);
  const protectedSet = new Set(protectedNames);
  const isProtected = absolute =>
    absolute.split("/").some(part => protectedSet.has(part)) ||
    readOnly.some(p => inside(p, absolute)) ||
    (gitCommon && inside(path.join(gitCommon, "hooks"), absolute)) ||
    /(^|\/)\.git\/hooks(\/|$)/.test(absolute);
  const resolved = file => {
    let current = file,
      suffix = [];
    while (true) {
      try {
        return path.join(fs.realpathSync(current), ...suffix);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const parent = path.dirname(current);
        if (parent === current) throw error;
        suffix.unshift(path.basename(current));
        current = parent;
      }
    }
  };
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
  return ({ op, path: file, oldPath, newPath, flags }) => {
    const writing =
      mutating.has(op) ||
      (op === "open" &&
        (typeof flags === "number"
          ? (flags & 3) !== 0 || (flags & 0x600) !== 0
          : /[wa+]/.test(flags ?? "")));
    for (const input of [file, oldPath, newPath].filter(Boolean)) {
      const absolute = path.resolve(root, "." + (input.startsWith("/") ? input : "/" + input));
      const real = resolved(absolute);
      if (!inside(root, absolute) || !inside(root, real)) throw denied("Mount escape denied");
      if (hidden.some(p => inside(p, absolute) || inside(p, real)))
        throw denied("Path is not exposed to the VM");
      if (!writing) continue;
      if (isProtected(absolute) || isProtected(real))
        throw denied("Agent configuration and Git hooks are read-only");
      // Never replace the linked-worktree pointer itself.
      if (
        path.basename(absolute) === ".git" &&
        fs.existsSync(absolute) &&
        !fs.lstatSync(absolute).isDirectory()
      )
        throw denied("Git worktree pointer is read-only");
      if (
        destructive.has(op) &&
        (hasProtectedDescendant(absolute) || hidden.some(p => inside(absolute, p)))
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
    throw new Error("--preview needs a guest port between 1 and 65535.");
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
