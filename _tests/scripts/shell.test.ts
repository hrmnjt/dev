// Runs the shell regression scripts beside this file, one test each, until
// the scripts they cover are ported to TypeScript. Each uses disposable
// fixtures and exits non-zero on failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");

for (const name of fs
  .readdirSync(here)
  .filter(file => file.endsWith(".sh"))
  .sort()) {
  test(name, () => {
    const result = spawnSync(path.join(here, name), {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(
      result.status,
      0,
      `${result.stdout}${result.stderr}`.split("\n").slice(-20).join("\n"),
    );
  });
}
