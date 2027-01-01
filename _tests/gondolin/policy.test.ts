import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  projectInfo,
  globalGitConfig,
  guestEnv,
  vfsGuard,
  relativeHiddenPaths,
  agentCommand,
  parsePreview,
  themeFile,
  selectedTheme,
} from "../../gondolin/.config/gondolin/policy.ts";
import {
  secretDefinitions,
  credentialStatus,
} from "../../gondolin/.config/gondolin/credentials.ts";
import { gondolinInternals, gondolinSdk } from "./fixtures/sdk.ts";
const { createHttpHooks, MemoryProvider, SandboxVfsProvider, nativeMounts } = await gondolinSdk();
const { MountRouterProvider } = await gondolinInternals();

function fixture(t) {
  // macOS TMPDIR (/var/folders) is a symlink; the policy compares canonical paths.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-policy-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

test("the Mac's includeIf rules select the identity, by common directory, with no fallback", t => {
  const home = fixture(t);
  const hostConfig = path.join(home, ".config/git/config");
  fs.mkdirSync(path.join(home, ".config/git"), { recursive: true });
  // The tracked rules, then a third identity for a folder inside the work one
  // (the later rule wins, as in Git), and a global identity that must not
  // become anyone's fallback.
  fs.writeFileSync(
    hostConfig,
    fs.readFileSync("git/.config/git/config", "utf8") +
      '[includeIf "gitdir:~/code/work/third/"]\n\tpath = config.third\n' +
      "[user]\n\tname = Fallback Fixture\n\temail = fallback@example.invalid\n",
  );
  fs.writeFileSync(
    path.join(home, ".config/git/config.third"),
    "[user]\nname = Third Fixture\nemail = third@example.invalid\n",
  );
  fs.writeFileSync(
    path.join(home, ".config/git/config.personal"),
    "[user]\nname = Personal Fixture\nemail = personal@example.invalid\n",
  );
  fs.writeFileSync(
    path.join(home, ".config/git/config.work"),
    "[user]\nname = Work Fixture\nemail = work@example.invalid\n",
  );
  for (const [relative, name] of [
    ["code/github.com/hrmnjt/repo", "Personal Fixture"],
    ["code/work/repo", "Work Fixture"],
    ["code/work/third/repo", "Third Fixture"],
    ["unknown/repo", null],
  ]) {
    const repo = path.join(home, relative);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q");
    git(
      repo,
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const linked = path.join(home, "elsewhere", name ?? "unknown");
    git(repo, "worktree", "add", "-qb", "linked", linked);
    for (const cwd of [repo, linked]) {
      const info = projectInfo(cwd, home);
      assert.equal(info.identity?.name ?? null, name);
      assert.equal(info.primary, path.join(repo, ".git"));
      assert.equal(info.key, projectInfo(repo, home).key);
      const config = path.join(home, "guest-gitconfig");
      fs.writeFileSync(config, globalGitConfig(info.identity, info.gitSettings));
      // The Mac's Git settings carry into the guest; its includes and its paths do not.
      const setting = (from, key) =>
        execFileSync("git", ["config", "--file", from, "--get", key], { encoding: "utf8" });
      assert.equal(setting(config, "pull.ff"), setting(hostConfig, "pull.ff"));
      assert.equal(setting(config, "core.excludesFile"), "/etc/agent-config/gitignore\n");
      assert.doesNotMatch(
        execFileSync("git", ["config", "--file", config, "--list"], { encoding: "utf8" }),
        /^include/im,
      );
      const command = () =>
        execFileSync("git", ["-C", cwd, "var", "GIT_AUTHOR_IDENT"], {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: home,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: config,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
      if (name) assert.match(command(), new RegExp(name));
      else assert.throws(command, /no (name|email) was given/);
    }
  }
  const personal = path.join(home, "code/github.com/hrmnjt/repo");
  fs.unlinkSync(path.join(home, ".config/git/config.personal"));
  assert.throws(() => projectInfo(personal, home), /no fallback/);
  // A rule that cannot be applied exactly stops the session instead of being skipped.
  for (const condition of [
    "gitdir:**/hrmnjt/",
    "gitdir/i:~/code/",
    "onbranch:main",
    "gitdir:~/code",
  ]) {
    fs.writeFileSync(hostConfig, `[includeIf "${condition}"]\n\tpath = config.work\n`);
    assert.throws(() => projectInfo(personal, home), /Cannot apply includeIf/, condition);
  }
  fs.writeFileSync(hostConfig, "[user\n");
  assert.throws(() => projectInfo(personal, home), /Cannot read .*no fallback/);
  // Without the Mac's config no repository has an identity.
  fs.unlinkSync(hostConfig);
  assert.equal(projectInfo(personal, home).identity, null);
});

test("launching from home, its ancestors or credential directories is refused", t => {
  assert.throws(() => projectInfo(os.homedir()), /dedicated project/);
  assert.throws(() => projectInfo(path.parse(os.homedir()).root), /dedicated project/);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-vm-private-home-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".ssh"));
  assert.throws(() => projectInfo(path.join(home, ".ssh"), home), /dedicated project/);
  fs.mkdirSync(path.join(home, ".gemini"));
  assert.throws(() => projectInfo(path.join(home, ".gemini"), home), /dedicated project/);
});

test("guest env is an allowlist: no host tokens, SSH agent, proxies or identity overrides", () => {
  const env = guestEnv(
    { GH_TOKEN: "github_pat_fixture-placeholder" },
    {
      TERM: "xterm-test",
      TERM_PROGRAM: "rex",
      REX_SOCKET: "/private/socket",
      SSH_AUTH_SOCK: "private",
      ANTHROPIC_API_KEY: "private",
      GIT_AUTHOR_NAME: "wrong",
      BASH_ENV: "evil",
      HTTPS_PROXY: "evil",
    },
  );
  for (const key of [
    "SSH_AUTH_SOCK",
    "ANTHROPIC_API_KEY",
    "GIT_AUTHOR_NAME",
    "BASH_ENV",
    "HTTPS_PROXY",
    "REX_SOCKET",
  ])
    assert.equal(env[key], undefined);
  assert.equal(env.TERM_PROGRAM, "rex");
  assert.equal(env.GIT_CONFIG_VALUE_0, "true");
  // Node trusts Gondolin's CA through the world-readable runtime bundle.
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/run/gondolin/ca-certificates.crt");
  // uv never reuses or rebuilds a Mac-built .venv from the shared worktree.
  assert.equal(env.UV_PROJECT_ENVIRONMENT, ".venv-vm");
  assert.equal(env.UV_LINK_MODE, "copy");
  assert.match(globalGitConfig(null), /insteadOf = git@github.com:/);
  assert.match(globalGitConfig(null), /password=\$GH_TOKEN/);
});

test("guest credential helper survives Git config parsing and returns the placeholder", t => {
  // Unquoted `;` starts a Git config comment and bare quotes are stripped.
  const config = path.join(fixture(t), "guest-gitconfig");
  fs.writeFileSync(config, globalGitConfig(null));
  const output = execFileSync("git", ["credential", "fill"], {
    encoding: "utf8",
    input: "protocol=https\nhost=github.com\n\n",
    env: {
      PATH: process.env.PATH,
      HOME: path.dirname(config),
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GH_TOKEN: "github_pat_fixture-placeholder",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  assert.match(output, /^username=x-access-token$/m);
  assert.match(output, /^password=github_pat_fixture-placeholder$/m);
});

test("top-level vfsGuard routes guest paths across mounts, enforces protection and pairs with native hide", async t => {
  const root = fixture(t);
  const project = path.join(root, "project");
  const primary = path.join(root, "primary");
  const gitCommon = path.join(primary, ".git");
  const home = path.join(root, "home");
  const guestHome = "/home/agent";
  for (const dir of [
    "project/.pi",
    "project/.claude",
    "project/.gemini",
    "project/.git/hooks",
    "project/nested/sub/.pi",
    "project/a/b/.claude",
    "project/x/.gemini",
    "project/sub",
    "project/_models",
    "primary/.git/hooks",
    "home/.pi",
    "home/.claude",
    "home/.gemini",
  ])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of [
    "project/.pi/policy",
    "project/.claude/settings.json",
    "project/.gemini/config.json",
    "project/.git/hooks/pre-commit",
    "project/.git/config",
    "project/nested/sub/.pi/file",
    "project/a/b/.claude/settings.json",
    "project/x/.gemini/config.json",
    "project/_models/model",
    "project/normal",
    "primary/.git/hooks/pre-commit",
    "primary/.git/config",
    "home/.pi/policy",
    "home/.claude/settings.json",
    "home/normal",
  ])
    fs.writeFileSync(path.join(root, file), "before");
  fs.symlinkSync(".pi", path.join(project, "alias"));
  fs.symlinkSync(".gemini", path.join(project, "gemini-alias"));
  fs.symlinkSync(path.join(project, "_models/new"), path.join(project, "hidden-alias"));
  fs.symlinkSync("model", path.join(project, "_models/link"));
  fs.symlinkSync(path.join(root, "outside"), path.join(project, "outside-link"));
  fs.writeFileSync(path.join(root, "outside"), "secret");
  fs.symlinkSync(path.join(gitCommon, "config"), path.join(project, "cross-mount-link"));
  fs.linkSync(path.join(project, ".pi/policy"), path.join(project, "hardlink"));
  const hidden = [path.join(project, "_models")];
  const router = new MountRouterProvider({
    [project]: nativeMounts.host(project, { hide: relativeHiddenPaths(project, hidden) }),
    [gitCommon]: nativeMounts.host(gitCommon),
    [guestHome]: nativeMounts.host(home),
    "/etc/gondolin": new MemoryProvider(),
  });
  const guard = vfsGuard([
    { mountPath: project, root: project, hidden, gitCommon },
    { mountPath: gitCommon, root: gitCommon, hidden, gitCommon },
    { mountPath: guestHome, root: home, hidden, gitCommon, protectedNames: [".pi", ".claude"] },
  ]);
  const vfs = new SandboxVfsProvider(router, { before: guard });
  const write = async file => {
    const handle = await vfs.open(file, "w");
    await handle.writeFile("changed");
    await handle.close();
  };
  // Non-protected reads/writes across all mounts and unguarded mounts succeed.
  await write(path.posix.join(project, "normal"));
  await write(path.posix.join(project, ".git/config"));
  await write(path.posix.join(gitCommon, "config"));
  await write(path.posix.join(guestHome, "normal"));
  await write(path.posix.join(guestHome, ".gemini/state"));
  await write("/etc/gondolin/listeners");
  assert.equal(fs.readFileSync(path.join(project, "normal"), "utf8"), "changed");
  assert.equal(fs.readFileSync(path.join(gitCommon, "config"), "utf8"), "changed");
  assert.equal(fs.readFileSync(path.join(home, ".gemini/state"), "utf8"), "changed");
  // Protected names at root and arbitrary depth, hooks, symlink and hard-link aliases.
  for (const p of [
    path.posix.join(project, ".pi/policy"),
    path.posix.join(project, ".claude/settings.json"),
    path.posix.join(project, ".gemini/config.json"),
    path.posix.join(project, "nested/sub/.pi/file"),
    path.posix.join(project, "a/b/.claude/settings.json"),
    path.posix.join(project, "x/.gemini/config.json"),
    path.posix.join(project, ".git/hooks/pre-commit"),
    path.posix.join(project, "alias/policy"),
    path.posix.join(project, "gemini-alias/config.json"),
    path.posix.join(project, "hardlink"),
    path.posix.join(gitCommon, "hooks/pre-commit"),
    path.posix.join(guestHome, ".pi/policy"),
    path.posix.join(guestHome, ".claude/settings.json"),
  ])
    await assert.rejects(write(p), /read-only|Hard-linked/, p);
  // Ancestor renames/removals, including across mount roots and hidden ancestors.
  await assert.rejects(
    vfs.rename(path.posix.join(project, ".pi"), path.posix.join(project, "moved")),
    /read-only/,
  );
  await assert.rejects(
    vfs.rename(path.posix.join(project, ".gemini"), path.posix.join(project, "moved-gemini")),
    /read-only/,
  );
  await assert.rejects(
    vfs.rename(path.posix.join(project, "nested"), path.posix.join(project, "moved-nested")),
    /protected ancestor/,
  );
  await assert.rejects(
    vfs.rename(project, path.posix.join(root, "moved-project")),
    /protected ancestor/,
  );
  await assert.rejects(vfs.rename("/", "/moved-root"), /protected ancestor/);
  await assert.rejects(
    vfs.link(path.posix.join(project, ".pi/policy"), path.posix.join(project, "another")),
    /read-only/,
  );
  // Symlink escapes (outside host root and cross-mount) are denied on read and write.
  for (const escape of [
    path.posix.join(project, "outside-link"),
    path.posix.join(project, "cross-mount-link"),
  ]) {
    await assert.rejects(vfs.open(escape, "r"), /Mount escape/, escape);
    await assert.rejects(write(escape), /Mount escape/, escape);
  }
  // Hidden paths are omitted from readdir, return ENOENT on read/stat/lstat/readlink/access,
  // and deny writes including through symlinks to nonexistent hidden files.
  assert.ok(!(await vfs.readdir(project)).includes("_models"));
  for (const check of [
    () => vfs.open(path.posix.join(project, "_models/model"), "r"),
    () => vfs.stat(path.posix.join(project, "_models/model")),
    () => vfs.lstat(path.posix.join(project, "_models/model")),
    () => vfs.readlink(path.posix.join(project, "_models/link")),
    () => vfs.access(path.posix.join(project, "_models/model")),
  ])
    await assert.rejects(
      check,
      (error: any) => error.code === "ENOENT" || error.code === "ERRNO_2",
    );
  await assert.rejects(write(path.posix.join(project, "hidden-alias")), /not exposed/);
  assert.equal(fs.readFileSync(path.join(project, ".pi/policy"), "utf8"), "before");
  assert.equal(fs.readFileSync(path.join(project, ".gemini/config.json"), "utf8"), "before");
  assert.equal(fs.readFileSync(path.join(gitCommon, "hooks/pre-commit"), "utf8"), "before");
  // Linked-worktree .git pointer file is read-only on write, unlink, rename and symlink alias.
  const linked = path.join(root, "linked");
  fs.mkdirSync(linked);
  const pointer = path.join(linked, ".git");
  fs.writeFileSync(pointer, `gitdir: ${gitCommon}/worktrees/linked\n`);
  fs.symlinkSync(".git", path.join(linked, "git-pointer-alias"));
  const linkedVfs = new SandboxVfsProvider(
    new MountRouterProvider({ [linked]: nativeMounts.host(linked) }),
    { before: vfsGuard([{ mountPath: linked, root: linked, gitCommon }]) },
  );
  await assert.rejects(linkedVfs.open(pointer, "w"), /worktree pointer is read-only/);
  await assert.rejects(linkedVfs.unlink(pointer), /worktree pointer is read-only/);
  await assert.rejects(
    linkedVfs.rename(pointer, path.posix.join(linked, ".git-moved")),
    /worktree pointer is read-only/,
  );
  await assert.rejects(
    linkedVfs.open(path.posix.join(linked, "git-pointer-alias"), "w"),
    /worktree pointer is read-only/,
  );
  assert.equal(fs.readFileSync(pointer, "utf8"), `gitdir: ${gitCommon}/worktrees/linked\n`);
  // Non-following ops allow guest-absolute symlinks (e.g. boot.ts links into /etc/agent-config)
  // while following ops still block escapes and symlinked protected parents stay read-only.
  const guestLink = path.posix.join(guestHome, "claude-state/CLAUDE.md");
  const guestLinkMoved = path.posix.join(guestHome, "claude-state/CLAUDE.moved.md");
  await vfs.mkdir(path.posix.join(guestHome, "claude-state"));
  await vfs.symlink("/etc/agent-config/claude/CLAUDE.md", guestLink);
  assert.equal((await vfs.lstat(guestLink)).isSymbolicLink(), true);
  assert.equal(await vfs.readlink(guestLink), "/etc/agent-config/claude/CLAUDE.md");
  await vfs.rename(guestLink, guestLinkMoved);
  await vfs.unlink(guestLinkMoved);
  await assert.rejects(vfs.stat(path.posix.join(project, "outside-link")), /Mount escape/);
  await assert.rejects(vfs.unlink(path.posix.join(project, "alias/policy")), /read-only/);
  await assert.rejects(
    vfs.symlink("/tmp/x", path.posix.join(project, "alias/new-link")),
    /read-only/,
  );
});

test("secrets are host-scoped, including Basic auth and redirected real credentials", async () => {
  const definitions = secretDefinitions(
    "claude",
    name => ({ github: "github_pat_fake-real", claude: "sk-ant-oat01-fake-real" })[name],
  );
  assert.deepEqual(definitions.CLAUDE_CODE_OAUTH_TOKEN.hosts, ["api.anthropic.com"]);
  const { httpHooks, env } = createHttpHooks({
    secrets: {
      GH_TOKEN: {
        value: "github_pat_fake-real",
        hosts: ["github.com", "api.github.com"],
        placeholder: "github_pat_fake-placeholder",
      },
    },
    blockInternalRanges: true,
  });
  const request = url =>
    new Request(url, {
      headers: {
        Authorization: "Basic " + Buffer.from("x-access-token:" + env.GH_TOKEN).toString("base64"),
      },
    });
  const rewritten = await httpHooks.onRequest(request("https://github.com/fixture/repo.git"));
  assert.equal(
    Buffer.from(rewritten.headers.get("Authorization").slice(6), "base64").toString(),
    "x-access-token:github_pat_fake-real",
  );
  await assert.rejects(httpHooks.onRequest(request("https://example.com/")), /secret|allowed/i);
  await assert.rejects(
    httpHooks.onRequest(
      new Request("https://example.com/", {
        headers: { Authorization: "Bearer github_pat_fake-real" },
      }),
    ),
    /secret|allowed/i,
  );
  for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "::1"])
    assert.equal(
      await httpHooks.isIpAllowed({
        hostname: "example.com",
        ip,
        family: ip.includes(":") ? 6 : 4,
        port: 443,
        protocol: "https",
      }),
      false,
    );
  assert.equal(
    await httpHooks.isIpAllowed({
      hostname: "example.com",
      ip: "93.184.216.34",
      family: 4,
      port: 443,
      protocol: "https",
    }),
    true,
  );
});

test("launch flags and renewal diagnostics stay explicit without credentials in output", t => {
  assert.deepEqual(agentCommand("claude", ["-x", "fixture"]), [
    "/usr/local/bin/claude",
    "--dangerously-skip-permissions",
    "--settings",
    "/etc/agent-config/claude/settings.json",
    "-x",
    "fixture",
  ]);
  assert.deepEqual(agentCommand("agy", ["-c"]), [
    "/usr/local/bin/agy",
    "--dangerously-skip-permissions",
    "--settings",
    "/etc/agent-config/agy/settings.json",
    "-c",
  ]);
  assert.throws(() => agentCommand("amp"), /Expected claude or agy/);
  assert.throws(() => agentCommand("claude", ["login"]), /disabled/);
  for (const arg of ["login", "logout", "update", "install"])
    assert.throws(() => agentCommand("agy", [arg]), /disabled/);
  for (const value of ["0", "65536", "-1", "1;echo bad"]) assert.throws(() => parsePreview(value));
  assert.equal(parsePreview("3000"), 3000);
  const authDir = path.join(fixture(t), "agy-auth");
  const missingAgy = credentialStatus(
    Date.parse("2026-11-01"),
    () => "private-fixture-token",
    authDir,
  );
  assert.ok(missingAgy.some(s => s.level === "warn" && s.message.includes("agy login")));
  fs.mkdirSync(path.join(authDir, ".gemini/antigravity-cli"), { recursive: true });
  fs.writeFileSync(path.join(authDir, ".gemini/antigravity-cli/antigravity-oauth-token"), "tok");
  const messages = credentialStatus(
    Date.parse("2026-11-01"),
    name => (name === "claude-expires" ? "2026-11-20" : "private-fixture-token"),
    authDir,
  );
  assert.ok(messages.some(s => s.level === "pass" && s.message.includes("Antigravity VM login")));
  assert.ok(messages.some(s => s.level === "warn" && s.message.includes("19 days")));
  assert.ok(!JSON.stringify(messages).includes("private-fixture-token"));
});

test("the theme comes from `just theme`'s first line, like Zsh and Neovim, defaulting to Gruvbox", t => {
  assert.equal(themeFile({ XDG_STATE_HOME: "/state" }, "/home/user"), "/state/hrmnjt-dev/theme");
  for (const env of [{}, { XDG_STATE_HOME: "" }])
    assert.equal(themeFile(env, "/home/user"), "/home/user/.local/state/hrmnjt-dev/theme");
  const dir = fixture(t),
    file = path.join(dir, "theme");
  assert.equal(selectedTheme(file), "gruvbox", "no selection yet");
  for (const [content, theme] of [
    ["nord\n", "nord"],
    ["nord", "nord"],
    ["nord \n", "nord"],
    ["gruvbox\n", "gruvbox"],
    ["solarized\n", "gruvbox"],
    ["gruvbox\nnord\n", "gruvbox"],
    ["", "gruvbox"],
  ]) {
    fs.writeFileSync(file, content);
    assert.equal(selectedTheme(file), theme, JSON.stringify(content));
  }
  assert.equal(selectedTheme(dir), "gruvbox", "an unreadable selection is the default");
});
