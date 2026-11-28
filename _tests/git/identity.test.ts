// Git identity must fail closed: the tracked config gives a repository an
// identity only under the personal or work path, and the Claude settings stop
// Git from inventing one anywhere else. Every Git call here gets an
// environment built from nothing, so the caller's global config, identity
// variables or repository variables cannot leak in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const tracked = path.join(root, "git/.config/git");

function git(
  home: string,
  cwd: string,
  args: string[],
  extra: Record<string, string> = {},
): string {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    LC_ALL: "C",
    ...extra,
  };
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args],
    { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
function attempt(run: () => string): { value?: string; stderr: string } {
  try {
    return { value: run(), stderr: "" };
  } catch (error) {
    return { stderr: String((error as { stderr?: unknown }).stderr ?? error) };
  }
}
// A home whose path has no symlinked ancestor: includeIf compares real paths.
function home(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "identity-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function repository(base: string, relative: string): string {
  const dir = path.join(base, relative);
  fs.mkdirSync(dir, { recursive: true });
  git(base, dir, ["init", "-q", "--template="]);
  return dir;
}
const emailIn = (base: string, dir: string) =>
  attempt(() => git(base, dir, ["config", "--includes", "--get", "user.email"])).value ?? "";
const trackedEmail = (file: string) =>
  execFileSync("git", ["config", "--file", path.join(tracked, file), "--get", "user.email"], {
    encoding: "utf8",
  }).trim();

test("the tracked Git config selects an identity by path and gives none elsewhere", t => {
  const base = home(t);
  fs.mkdirSync(path.join(base, ".config/git"), { recursive: true });
  for (const file of fs.readdirSync(tracked).filter(name => name.startsWith("config"))) {
    fs.copyFileSync(path.join(tracked, file), path.join(base, ".config/git", file));
  }
  const personal = repository(base, "code/github.com/hrmnjt/check");
  const work = repository(base, "code/work/doh/check");
  const unknown = repository(base, "code/unknown/check");
  assert.equal(emailIn(base, personal), trackedEmail("config.personal"));
  assert.equal(emailIn(base, work), trackedEmail("config.work"));
  assert.notEqual(trackedEmail("config.personal"), trackedEmail("config.work"));
  assert.equal(emailIn(base, unknown), "", "no identity outside the personal and work paths");

  // A linked worktree outside those paths still belongs to its primary repository.
  const linked = path.join(home(t), "linked");
  git(base, personal, ["commit", "-q", "--allow-empty", "-m", "fixture"]);
  git(base, personal, ["worktree", "add", "-q", "--detach", linked, "HEAD"]);
  assert.equal(emailIn(base, linked), trackedEmail("config.personal"));
});

for (const settings of [
  "claude/.claude/settings.json",
  "claude/.config/agent-vm/claude/settings.json",
]) {
  test(`${settings} stops Git from inventing an identity`, t => {
    const base = home(t);
    const repo = repository(base, "code/unknown/check");
    const env: Record<string, string> =
      JSON.parse(fs.readFileSync(path.join(root, settings), "utf8")).env ?? {};
    const forced = Object.fromEntries(
      Object.entries(env).filter(([key]) => /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)),
    );
    // A name is supplied and the address is left for Git to guess from EMAIL.
    const guessable = { GIT_AUTHOR_NAME: "Fixture", EMAIL: "guessed@fixture.invalid" };
    const ident = (extra: Record<string, string>) =>
      attempt(() => git(base, repo, ["var", "GIT_AUTHOR_IDENT"], { ...guessable, ...extra }));

    assert.match(
      ident({}).value ?? "",
      /guessed@fixture\.invalid/,
      "without the settings Git guesses, so the next check means something",
    );
    assert.equal(
      attempt(() =>
        git(base, repo, ["config", "--type=bool", "--get", "user.useConfigOnly"], forced),
      ).value,
      "true",
    );
    const refused = ident(forced);
    assert.equal(refused.value, undefined, "Git must refuse instead of guessing");
    assert.match(refused.stderr, /auto-detection is disabled/);
  });
}
