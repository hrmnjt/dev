// theme.ts links Ghostty's overlay into ~/.config/ghostty. These tests run the
// real script against a throwaway HOME and check the two cases where it must
// refuse: the overlay would replace a file of the user's, or land in the
// repository through a folded Stow link.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

const script = path.resolve(import.meta.dirname, "../../_scripts/theme.ts");

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home with spaces");
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: path.join(home, "state") };
  fs.mkdirSync(path.join(home, ".config"), { recursive: true });
  return {
    root,
    ghostty: path.join(home, ".config/ghostty"),
    switchTo: (name: string) =>
      spawnSync(process.execPath, [script, name], { env, encoding: "utf8" }),
    selection: () => fs.existsSync(path.join(env.XDG_STATE_HOME, "hrmnjt-dev/theme")),
  };
}

test("a real file where the overlay goes is left alone and nothing is switched", t => {
  const f = fixture(t);
  fs.mkdirSync(f.ghostty);
  fs.writeFileSync(path.join(f.ghostty, "nord.conf"), "");
  fs.writeFileSync(path.join(f.ghostty, "theme.local"), "font-size = 20\n");
  assert.notEqual(f.switchTo("nord").status, 0);
  assert.equal(fs.readFileSync(path.join(f.ghostty, "theme.local"), "utf8"), "font-size = 20\n");
  assert.equal(f.selection(), false);
});

test("a Ghostty directory that is a folded Stow link gets nothing written through it", t => {
  const f = fixture(t);
  const repository = path.join(f.root, "repository-ghostty");
  fs.mkdirSync(repository);
  fs.writeFileSync(path.join(repository, "nord.conf"), "");
  fs.symlinkSync(repository, f.ghostty);
  assert.notEqual(f.switchTo("nord").status, 0);
  assert.deepEqual(fs.readdirSync(repository), ["nord.conf"]);
  assert.equal(f.selection(), false);
});
