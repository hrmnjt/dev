#!/usr/bin/env node
// Previews, backs up, applies and restores the macOS defaults this setup wants.
// A backup holds only the keys managed here and records whether each one was
// set at all, so a restore can remove what apply added. Nothing here restarts
// an application.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.umask(0o077);
const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state");
const BACKUP_ROOT = path.join(STATE_HOME, "hrmnjt-dev/macos-defaults");
const USAGE = `usage: ${process.argv[1]} [preview|backup|apply|backups|restore <backup|latest>]

  preview                 show current and desired values without changing them
  backup                  capture the managed keys without applying changes
  apply                   back up changed keys, then apply desired values
  backups                 list available backup directories
  restore <path|latest>   back up current values, then restore a prior snapshot`;

// id|domain|key|type|desired value|description
const SETTINGS = `
001|NSGlobalDomain|AppleShowAllExtensions|bool|true|Show all filename extensions
002|NSGlobalDomain|KeyRepeat|int|2|Use a fast key-repeat rate
003|NSGlobalDomain|InitialKeyRepeat|int|15|Reduce the key-repeat delay
004|NSGlobalDomain|NSAutomaticQuoteSubstitutionEnabled|bool|false|Disable smart quotes
005|NSGlobalDomain|NSAutomaticDashSubstitutionEnabled|bool|false|Disable smart dashes
006|NSGlobalDomain|NSNavPanelExpandedStateForSaveMode|bool|true|Expand save dialogs
007|NSGlobalDomain|NSNavPanelExpandedStateForSaveMode2|bool|true|Expand modern save dialogs
008|NSGlobalDomain|PMPrintingExpandedStateForPrint|bool|true|Expand print dialogs
009|NSGlobalDomain|PMPrintingExpandedStateForPrint2|bool|true|Expand modern print dialogs
010|com.apple.dock|autohide|bool|true|Auto-hide the Dock
011|com.apple.dock|show-recents|bool|false|Hide recent applications from the Dock
012|com.apple.dock|mru-spaces|bool|false|Keep Mission Control Spaces in a stable order
013|com.apple.finder|ShowPathbar|bool|true|Show Finder's path bar
014|com.apple.finder|ShowStatusBar|bool|true|Show Finder's status bar
015|com.apple.screencapture|location|string|~/Downloads|Keep screenshots in the Downloads dump folder
016|com.apple.WindowManager|EnableStandardClickToShowDesktop|bool|false|Do not reveal the desktop when clicking wallpaper`
  .trim()
  .split("\n")
  .map(line => {
    const [id, domain, key, type, desired, description] = line.split("|");
    return { id, domain, key, type, desired, description };
  });
type Setting = (typeof SETTINGS)[number];

function fail(message: string): never {
  console.error(`macos-defaults: ${message}`);
  process.exit(1);
}
// Runs defaults or plutil. Returns what it printed, or undefined if it failed.
function tool(command: string, args: string[]): string | undefined {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.replace(/\n+$/, "") : undefined;
}
// The same, for a step the rest depends on.
function must(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout.replace(/\n+$/, "");
}
const kind = (file: string) => fs.statSync(file, { throwIfNoEntry: false });

// A key's value as `defaults read` prints it; undefined when the key is unset.
const current = (setting: Setting) => tool("defaults", ["read", setting.domain, setting.key]);
function matches(setting: Setting, value: string | undefined): boolean {
  if (setting.type === "bool" && (value === "1" || value === "true"))
    return setting.desired === "true";
  if (setting.type === "bool" && (value === "0" || value === "false"))
    return setting.desired === "false";
  return value === setting.desired;
}
function write(setting: Setting, value: string): void {
  let typed = value;
  if (setting.type === "bool") {
    if (["1", "true", "TRUE", "yes", "YES"].includes(value)) typed = "true";
    else if (["0", "false", "FALSE", "no", "NO"].includes(value)) typed = "false";
    else fail(`invalid backed-up boolean for ${setting.domain}.${setting.key}: ${value}`);
  }
  must("defaults", ["write", setting.domain, setting.key, `-${setting.type}`, typed]);
}

function preview(): void {
  const row = (status: string, setting: string, value: string) =>
    console.log(`${status.padEnd(8)} ${setting.padEnd(68)} ${value}`);
  row("STATUS", "SETTING", "VALUE");
  row("-".repeat(8), "-".repeat(68), "-----");
  let changes = 0;
  for (const setting of SETTINGS) {
    const value = current(setting);
    const same = matches(setting, value);
    if (!same) changes++;
    row(
      same ? "current" : "change",
      setting.description,
      `${value ?? "<unset>"} -> ${setting.desired}`,
    );
  }
  console.log(`\n${changes} setting(s) would change.`);
}

// One plist per managed key, in a new timestamped directory that `latest`
// then points to. Returns the directory.
function backup(reason: string): string {
  const now = new Date();
  const two = (part: number) => String(part).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(two);
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(two);
  const offset = -now.getTimezoneOffset();
  const zone = `${offset < 0 ? "-" : "+"}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`;
  let directory = path.join(BACKUP_ROOT, `${date.join("")}-${time.join("")}-${reason}`);
  if (fs.existsSync(directory)) directory += `-${process.pid}`;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "metadata"),
    `created_at=${date.join("-")}T${time.join(":")}${zone}\nreason=${reason}\nscript=${process.argv[1]}\n`,
  );
  for (const setting of SETTINGS) {
    const value = current(setting);
    const file = path.join(directory, `${setting.id}.plist`);
    const insert = (name: string, type: string, text: string) =>
      must("plutil", ["-insert", name, type, text, file]);
    must("plutil", ["-create", "xml1", file]);
    for (const name of ["id", "domain", "key", "type", "description"] as const) {
      insert(name, "-string", setting[name]);
    }
    insert("present", "-bool", String(value !== undefined));
    if (value !== undefined) insert("value", "-string", value);
  }
  const latest = path.join(BACKUP_ROOT, "latest");
  fs.rmSync(latest, { force: true });
  fs.symlinkSync(directory, latest);
  console.log(`Backup: ${directory}`);
  return directory;
}

function apply(): void {
  const changes = SETTINGS.filter(setting => !matches(setting, current(setting))).length;
  if (changes === 0) return console.log("All managed defaults already have their desired values.");
  backup("apply");
  for (const setting of SETTINGS) {
    if (matches(setting, current(setting))) continue;
    write(setting, setting.desired);
    console.log(`Applied: ${setting.description}`);
  }
  console.log(`\nApplied ${changes} setting(s). Log out and back in for every change to settle.`);
  console.log("To refresh common surfaces sooner, run: killall Dock Finder");
}

function backups(): void {
  if (!kind(BACKUP_ROOT)?.isDirectory())
    return console.log(`No backups found under ${BACKUP_ROOT}`);
  const names = fs.readdirSync(BACKUP_ROOT, { withFileTypes: true });
  for (const name of names
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()) {
    console.log(path.join(BACKUP_ROOT, name));
  }
}

function restore(argument: string): void {
  const latest = path.join(BACKUP_ROOT, "latest");
  let source = argument;
  if (argument === "latest") {
    if (!fs.lstatSync(latest, { throwIfNoEntry: false })?.isSymbolicLink()) {
      fail("no latest backup exists");
    }
    source = fs.readlinkSync(latest);
  } else if (!kind(argument)?.isDirectory()) {
    source = path.join(BACKUP_ROOT, argument);
    if (!kind(source)?.isDirectory()) fail(`backup not found: ${argument}`);
  }
  // Check the whole backup against today's list before changing anything.
  const stored = (setting: Setting, name: string) =>
    must("plutil", ["-extract", name, "raw", "-o", "-", path.join(source, `${setting.id}.plist`)]);
  if (!kind(path.join(source, "metadata"))?.isFile()) {
    fail(`invalid backup (metadata missing): ${source}`);
  }
  for (const setting of SETTINGS) {
    if (!kind(path.join(source, `${setting.id}.plist`))?.isFile()) {
      fail(`invalid backup (missing ${setting.id}.plist): ${source}`);
    }
    if (
      (["domain", "key", "type"] as const).some(name => stored(setting, name) !== setting[name])
    ) {
      fail(`backup entry ${setting.id} does not match the current manifest`);
    }
  }
  const saved = backup("pre-restore");
  for (const setting of SETTINGS) {
    if (stored(setting, "present") === "true") {
      write(setting, stored(setting, "value"));
      console.log(`Restored: ${setting.description}`);
    } else {
      tool("defaults", ["delete", setting.domain, setting.key]);
      console.log(`Removed override: ${setting.description}`);
    }
  }
  console.log(`\nRestored managed defaults from: ${source}`);
  console.log(`The pre-restore state was saved to: ${saved}`);
  console.log("Log out and back in for every change to settle.");
}

const [command = "preview", ...rest] = process.argv.slice(2);
if (["help", "--help", "-h"].includes(command)) {
  console.log(USAGE);
  process.exit(0);
}
// Only macOS has both tools, so this also refuses to run anywhere else.
for (const required of ["defaults", "plutil"]) {
  if (spawnSync(required, [], { stdio: "ignore" }).error)
    fail(`missing required command: ${required}`);
}
if (command === "preview") preview();
else if (command === "backup") backup("manual");
else if (command === "apply") apply();
else if (command === "backups") backups();
else if (command === "restore" && rest.length === 1) restore(rest[0]);
else {
  console.error(USAGE);
  process.exit(2);
}
