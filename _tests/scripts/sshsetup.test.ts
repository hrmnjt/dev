// sshsetup.ts rewrites ~/.ssh/config and may create a key. These tests run the
// real script against a throwaway HOME, with stand-ins for ssh-keygen, ssh-add,
// ssh-agent and pbcopy, and check that it loses nothing that was already there.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

const script = path.resolve(import.meta.dirname, "../../_scripts/sshsetup.ts");
const BLOCK_END = "# END hrmnjt-dev GitHub Keychain\n";
const USER_CONFIG =
  'Host *\n  AddKeysToAgent no\n  Port 2222\nHost example.com github.com\n  IdentityFile "existing-key"\n';

// ssh-keygen writes a key pair and counts its calls in $KEYGENS. ssh-agent
// fails, so no test can start a real one.
const STUB = '#!/usr/bin/env node\nconst fs = require("node:fs");\n';
const STUBS = {
  "ssh-keygen": `const key = process.argv[process.argv.indexOf("-f") + 1];
fs.writeFileSync(key, "private\\n"); fs.writeFileSync(key + ".pub", "public\\n");
fs.appendFileSync(process.env.KEYGENS, "called\\n");`,
  "ssh-add": "",
  "ssh-agent": "process.exit(1);",
  pbcopy: "fs.readFileSync(0);",
};

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sshsetup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home with spaces");
  for (const dir of [".ssh", "bin"]) fs.mkdirSync(path.join(home, dir), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    fs.writeFileSync(path.join(home, "bin", name), STUB + body, { mode: 0o755 });
  }
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${path.join(home, "bin")}${path.delimiter}${process.env.PATH}`,
    KEYGENS: path.join(root, "keygens"),
  };
  return {
    root,
    ssh: path.join(home, ".ssh"),
    config: path.join(home, ".ssh/config"),
    run: (...args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" }),
    keygens: () =>
      (fs.readFileSync(env.KEYGENS, { encoding: "utf8", flag: "a+" }).match(/called/g) ?? [])
        .length,
  };
}

for (const linked of [false, true]) {
  const kind = linked ? "symlinked" : "plain";
  test(`a ${kind} config keeps every line of the user's, and a second run changes nothing`, t => {
    const f = fixture(t);
    const target = linked ? path.join(f.root, "deployed-config") : f.config;
    fs.writeFileSync(target, USER_CONFIG);
    if (linked) fs.symlinkSync(target, f.config);
    const first = f.run();
    assert.equal(first.status, 0, first.stderr);
    const written = fs.readFileSync(target, "utf8");
    assert.equal(written.slice(written.indexOf(BLOCK_END) + BLOCK_END.length), USER_CONFIG);
    assert.equal(fs.lstatSync(f.config).isSymbolicLink(), linked);

    assert.equal(f.run().status, 0);
    assert.equal(fs.readFileSync(target, "utf8"), written, "no second managed block");
    assert.equal(f.keygens(), 1, "the key from the first run is reused, not regenerated");

    // ssh itself must still give github.com the user's own identity and port.
    const effective = spawnSync(
      "ssh",
      ["-G", "-F", f.config, "-o", "IgnoreUnknown=UseKeychain", "github.com"],
      { encoding: "utf8" },
    );
    if (effective.error) return t.diagnostic("ssh is missing; effective settings not checked");
    assert.match(effective.stdout, /^identityfile existing-key$/m);
    assert.match(effective.stdout, /^port 2222$/m);
  });
}

test("a key whose public half is missing is never replaced", t => {
  const f = fixture(t);
  const key = path.join(f.ssh, "chosen");
  fs.writeFileSync(key, "private\n");
  assert.notEqual(f.run(key).status, 0);
  assert.equal(f.keygens(), 0);
  assert.equal(fs.readFileSync(key, "utf8"), "private\n");
  assert.equal(fs.existsSync(f.config), false);
});

test("a config with a broken managed block is left as it was", t => {
  const f = fixture(t);
  const key = path.join(f.ssh, "chosen");
  fs.writeFileSync(key, "private\n");
  fs.writeFileSync(`${key}.pub`, "public\n");
  const broken = "# BEGIN hrmnjt-dev GitHub Keychain\nHost important.example\n  Port 2222\n";
  fs.writeFileSync(f.config, broken);
  assert.notEqual(f.run(key).status, 0);
  assert.equal(fs.readFileSync(f.config, "utf8"), broken);
});
