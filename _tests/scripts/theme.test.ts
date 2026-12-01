// theme.ts links Ghostty's overlay into ~/.config/ghostty and sets the theme
// in Zed's own settings. These tests use a throwaway HOME and check what it
// must not do: replace a file of the user's, write into the repository through
// a link, or change anything in Zed's settings but the theme's name.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { zed } from "../../_scripts/theme.ts";

const script = path.resolve(import.meta.dirname, "../../_scripts/theme.ts");

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home with spaces");
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: path.join(home, "state") };
  fs.mkdirSync(path.join(home, ".config"), { recursive: true });
  return {
    root,
    home,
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

test("Zed's own settings change in the theme's name only, and a link is not written through", t => {
  const f = fixture(t);
  const settings = path.join(f.home, ".config/zed/settings.json");
  const own = `{
  // Zed keeps comments and trailing commas.
  "theme": {
    "mode": "dark",
    "light": "One Light",
    "dark": "One Dark",
  },
  "terminal": { "dark": "not a theme" },
  "vim_mode": true,
}
`;
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, own);
  // The template only starts settings that do not exist yet.
  fs.writeFileSync(path.join(path.dirname(settings), "settings.template.json"), "{}\n");
  zed("nord", f.home);
  assert.equal(fs.readFileSync(settings, "utf8"), own.replace('"One Dark"', '"Nord Dark"'));

  // A link to another file, such as the settings an older checkout still tracks.
  const tracked = path.join(f.root, "tracked-settings.json");
  fs.writeFileSync(tracked, own);
  fs.rmSync(settings);
  fs.symlinkSync(tracked, settings);
  zed("nord", f.home);
  assert.equal(fs.readFileSync(tracked, "utf8"), own);
  assert.equal(fs.lstatSync(settings).isSymbolicLink(), true);
});
