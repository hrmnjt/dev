// Runs the Rex worktree suite (worktrees.lua): real Git in disposable
// fixtures, with Rex's sessions, tabs and palette mocked. Inside a Rex
// terminal it runs through Rex itself; elsewhere through LuaJIT and the
// stand-in runtime beside this file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");
const suite = path.join(here, "worktrees.lua");

function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* Keep looking. */
    }
  }
}

test("Rex worktree lifecycle suite", t => {
  // Rex needs its server, so use it where one is known to be running: in a
  // Rex terminal, or when REX_BIN_DIR names a CLI on purpose.
  const insideRex = Boolean(process.env.REX_BLOCK || process.env.REX_BIN_DIR);
  const cli = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : onPath("rex");
  const luajit = onPath("luajit");
  const rex = cli && (insideRex || !luajit) ? cli : undefined;
  if (!rex && !luajit) return t.skip("needs the Rex CLI or LuaJIT");
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "rex-worktrees-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const inputs = [`root=${root}`, `fixture=${fixture}`];
  const command = rex
    ? [rex, "--autostart=false", "do", suite, ...inputs, "--json"]
    : [luajit!, path.join(here, "runtime.lua"), `test=${suite}`, ...inputs];
  t.diagnostic(rex ? "running inside Rex" : "running under LuaJIT with the stand-in runtime");
  const result = spawnSync(command[0], command.slice(1), {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  assert.equal(
    result.status,
    0,
    output
      .split("\n")
      .filter(line => !line.startsWith("PASS "))
      .slice(-20)
      .join("\n"),
  );
});
