// The tunnel publishes mono to the internet, and mono only checks that a
// sign-in token is present: verifying it is cloudflared's job, switched on by
// the `access` block of each ingress rule. These tests run the real script
// against a throwaway HOME, with stand-ins for cloudflared and launchctl, and
// check that the tunnel never starts without that block, and that nothing
// monoctl prints or logs names the public host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

const script = path.resolve(import.meta.dirname, "../../mono/.local/bin/monoctl.ts");
const HOST = "mono.example.com";
const HEAD =
  "tunnel: 00000000-0000-4000-8000-000000000000\ncredentials-file: /nowhere/tunnel.json\n";
const ACCESS = `    originRequest:
      access:
        required: true
        teamName: example-team
        audTag:
          - 0123456789abcdef
`;
const PUBLISHED = `  - hostname: ${HOST}\n    service: http://127.0.0.1:8321\n`;
const LAST = "  - service: http_status:404\n";
// The config mono's README gives.
const CHECKED = `${HEAD}ingress:\n${PUBLISHED}${ACCESS}${LAST}`;

// Each stand-in records its name and arguments in $CALLS. launchctl then
// fails, as it does for a service it does not know, so no test reaches a real one.
const STUB = `#!/usr/bin/env node
const [, self, ...args] = process.argv;
const line = [require("node:path").basename(self), ...args].join(" ");
require("node:fs").appendFileSync(process.env.CALLS, line + "\\n");
`;
const STUBS = { cloudflared: "", launchctl: "process.exit(113);" };
const AGENT = "Library/LaunchAgents/com.hrmnjt.mono-tunnel.plist";

function fixture(t: TestContext, config?: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "monoctl-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home with spaces");
  for (const dir of ["bin", ".cloudflared", path.dirname(AGENT)]) {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(home, AGENT), "deployed\n");
  for (const [name, body] of Object.entries(STUBS)) {
    fs.writeFileSync(path.join(home, "bin", name), STUB + body, { mode: 0o755 });
  }
  const file = path.join(home, ".cloudflared/config.yml");
  if (config !== undefined) fs.writeFileSync(file, config);
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${path.join(home, "bin")}${path.delimiter}${process.env.PATH}`,
    CALLS: path.join(root, "calls"),
  };
  return {
    file,
    run: (...args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" }),
    calls: () =>
      fs.readFileSync(env.CALLS, { encoding: "utf8", flag: "a+" }).split("\n").filter(Boolean),
    log: () =>
      fs.readFileSync(path.join(home, "Library/Logs/mono-tunnel.log"), {
        encoding: "utf8",
        flag: "a+",
      }),
  };
}

test("the tunnel starts when every published rule makes cloudflared check the sign-in", t => {
  const f = fixture(t, CHECKED);
  assert.equal(f.run("run", "tunnel").status, 0);
  const calls = f.calls();
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^cloudflared /);
  assert.ok(calls[0].includes(f.file), "cloudflared reads the file that was checked");
});

const UNCHECKED: Record<string, string | undefined> = {
  "there is no config file": undefined,
  "the file is not YAML": "\u0000\u0001 not a config\n",
  "the rule has no access block": `${HEAD}ingress:\n${PUBLISHED}${LAST}`,
  "required is false": CHECKED.replace("required: true", "required: false"),
  "required is written twice": CHECKED.replace(
    "required: true",
    "required: true\n        required: false",
  ),
  "the access block is a comment": CHECKED.replace(
    /^( +)(access:|required:|teamName:)/gm,
    "$1# $2",
  ),
  "the access block sits outside originRequest": CHECKED.replace("    originRequest:\n", ""),
  "there is no team name": CHECKED.replace("        teamName: example-team\n", ""),
  "there is no audience tag": CHECKED.replace("          - 0123456789abcdef\n", ""),
  "a second published name has no access block": `${HEAD}ingress:\n${PUBLISHED}${ACCESS}${PUBLISHED.replace(HOST, `other.${HOST}`)}${LAST}`,
  "the last rule publishes a service to every name": `${HEAD}ingress:\n${PUBLISHED}${ACCESS}  - service: http://127.0.0.1:8321\n`,
  "the access block is in flow style": `${HEAD}ingress:\n${PUBLISHED}    originRequest: {access: {required: true, teamName: example-team, audTag: [0123456789abcdef]}}\n${LAST}`,
  "the service is given without ingress rules": `${HEAD}url: http://127.0.0.1:8321\n`,
};
for (const [name, config] of Object.entries(UNCHECKED)) {
  test(`the tunnel never starts when ${name}`, t => {
    const f = fixture(t, config);
    // Success, so that launchd does not start it over and over.
    assert.equal(f.run("run", "tunnel").status, 0);
    assert.deepEqual(f.calls(), []);
    assert.notEqual(f.log(), "", "the log says why");
  });
}

test("a config that is a folder starts no tunnel", t => {
  const f = fixture(t);
  fs.mkdirSync(f.file);
  assert.equal(f.run("run", "tunnel").status, 0);
  assert.deepEqual(f.calls(), []);
});

test("turning the tunnel on is refused before launchd hears of it", t => {
  const f = fixture(t, `${HEAD}ingress:\n${PUBLISHED}${LAST}`);
  const result = f.run("start", "tunnel");
  assert.notEqual(result.status, 0);
  assert.deepEqual(f.calls(), []);
});

test("nothing monoctl prints or logs names the public host", t => {
  // A name that resolves nowhere, so that `status` asks no one about it.
  const quiet = "mono.example.invalid";
  for (const config of [CHECKED, `${HEAD}ingress:\n${PUBLISHED}${LAST}`]) {
    const f = fixture(t, config.replaceAll(HOST, quiet));
    const said = [f.run("run", "tunnel"), f.run("start", "tunnel"), f.run("status")]
      .map(result => result.stdout + result.stderr)
      .join("");
    assert.equal((said + f.log()).includes(quiet), false);
  }
});
