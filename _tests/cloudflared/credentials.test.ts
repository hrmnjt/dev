// The tunnel's credentials live beside its config at home: cert.pem and
// <tunnel id>.json. This repository is public, so adding everything in the
// package must take config.yml and leave those two. The check runs in a
// throwaway repository that has this repository's ignore rules, with an
// environment built from nothing, so that no other ignore file answers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const rules = path.resolve(import.meta.dirname, "../../.gitignore");

test("adding everything takes the tunnel's config and leaves its credentials", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cloudflared-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, "repo");
  const folder = path.join(repo, "cloudflared/.cloudflared");
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(rules, path.join(repo, ".gitignore"));
  for (const file of ["config.yml", "cert.pem", "00000000-0000-4000-8000-000000000000.json"]) {
    fs.writeFileSync(path.join(folder, file), "");
  }
  const env = { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
  git("init", "--quiet");
  git("add", "--all");
  assert.deepEqual(git("ls-files").trim().split("\n"), [
    ".gitignore",
    "cloudflared/.cloudflared/config.yml",
  ]);
});
