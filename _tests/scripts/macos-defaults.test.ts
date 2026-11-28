// macos-defaults.ts rewrites macOS preferences. These tests run the real script
// against stand-ins for `defaults` and `plutil` that keep their data in files,
// and check that a restore puts back exactly what apply replaced.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

const script = path.resolve(import.meta.dirname, "../../_scripts/macos-defaults.ts");

// `defaults` keeps { "domain key": { type, value } } in $DEFAULTS_STORE and
// prints a boolean as 1 or 0, as macOS does. `plutil` keeps each file as JSON.
const STUBS = {
  defaults: `const [action, domain, key, type, value] = process.argv.slice(2);
if (!action) process.exit(1);
const store = JSON.parse(fs.readFileSync(process.env.DEFAULTS_STORE, "utf8"));
const name = domain + " " + key;
if (action !== "write" && !(name in store)) process.exit(1);
if (action === "read") {
  const entry = store[name];
  console.log(entry.type === "bool" ? (entry.value === "true" ? "1" : "0") : entry.value);
} else if (action === "write") store[name] = { type: type.slice(1), value };
else delete store[name];
fs.writeFileSync(process.env.DEFAULTS_STORE, JSON.stringify(store));`,
  plutil: `const args = process.argv.slice(2);
const file = args.at(-1);
if (args[0] === "-create") fs.writeFileSync(file, "{}");
else if (args[0] === "-insert" || args[0] === "-extract") {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (args[0] === "-extract") {
    if (!(args[1] in data)) process.exit(1);
    console.log(String(data[args[1]]));
  } else {
    data[args[1]] = args[2] === "-bool" ? args[3] === "true" : args[3];
    fs.writeFileSync(file, JSON.stringify(data));
  }
} else process.exit(1);`,
};

// One key that already has its desired value, three that differ, twelve unset.
const BEFORE = {
  "NSGlobalDomain AppleShowAllExtensions": { type: "bool", value: "true" },
  "NSGlobalDomain KeyRepeat": { type: "int", value: "6" },
  "com.apple.dock autohide": { type: "bool", value: "false" },
  "com.apple.screencapture location": { type: "string", value: "/Users/someone/Screen Shots" },
};

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "macos-defaults-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "bin"));
  for (const [name, body] of Object.entries(STUBS)) {
    const source = `#!/usr/bin/env node\nconst fs = require("node:fs");\n${body}\n`;
    fs.writeFileSync(path.join(root, "bin", name), source, { mode: 0o755 });
  }
  const env = {
    ...process.env,
    PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
    XDG_STATE_HOME: path.join(root, "state"),
    DEFAULTS_STORE: path.join(root, "defaults.json"),
  };
  fs.writeFileSync(env.DEFAULTS_STORE, JSON.stringify(BEFORE));
  const backups = path.join(env.XDG_STATE_HOME, "hrmnjt-dev/macos-defaults");
  return {
    backups,
    run: (...args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" }),
    settings: () => JSON.parse(fs.readFileSync(env.DEFAULTS_STORE, "utf8")),
    saved: () => fs.readdirSync(backups).filter(name => name !== "latest"),
  };
}

test("restore puts every key back as apply found it, set or unset", t => {
  const f = fixture(t);
  const applied = f.run("apply");
  assert.equal(applied.status, 0, applied.stderr);
  const after = f.settings();
  assert.equal(Object.keys(after).length, 16);
  assert.deepEqual(after["NSGlobalDomain KeyRepeat"], { type: "int", value: "2" });
  assert.deepEqual(after["com.apple.dock autohide"], { type: "bool", value: "true" });

  const restored = f.run("restore", "latest");
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(f.settings(), BEFORE);
  assert.equal(f.saved().length, 2, "the state before the restore is backed up as well");
});

test("a backup that does not match today's list is refused before anything changes", t => {
  const f = fixture(t);
  assert.equal(f.run("backup").status, 0);
  const [only] = f.saved();
  const entry = path.join(f.backups, only, "002.plist");
  fs.writeFileSync(entry, fs.readFileSync(entry, "utf8").replace("KeyRepeat", "SomethingElse"));
  assert.notEqual(f.run("restore", "latest").status, 0);
  assert.deepEqual(f.settings(), BEFORE);
  assert.deepEqual(f.saved(), [only]);
});
