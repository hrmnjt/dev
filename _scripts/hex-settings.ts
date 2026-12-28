#!/usr/bin/env node
// Previews and applies the Hex settings and vocabulary this setup wants. Hex
// owns and rewrites its settings.json, which also holds this Mac's own state,
// so the tables here are the tracked copy, written through the running app's
// `hex` command. Run it on the Mac. Nothing here starts Hex or removes a
// vocabulary term.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const USAGE = `usage: ${process.argv[1]} [preview|apply]

  preview   show current and desired values without changing them
  apply     write the config and settings that differ, then add the vocabulary`;

// key|desired value|why. `hex settings list` names every key and its choices.
const SETTINGS = `
dictation_hotkey|fn|Hex's own default, holding Option, is AeroSpace's modifier
labs.cancel_any_mode|true|Escape discards a held or locked dictation, not only a toggled one
labs.tech_words|true|API, PRs and GitHub are written the usual way in prompts to agents
meetings.enabled|true|Offer to record calls; audio stays on this Mac, Markdown goes to the folder below
meetings.summaries|mac|Titles and summaries are written here; opencode would send the transcript out
labs.stop_any_call_recording|true|An offered recording ends with its call instead of running on
labs.meeting_exclude_dictation|true|A prompt dictated during a call stays out of its transcript
meetings.output_folder|/Users/hrmnjt/code/github.com/hrmnjt/worklog/hexmeet|Meeting Markdown lands in the Obsidian vault
meetings.export.descriptive_filenames|true|The file is renamed to the meeting's title, keeping its date and time
labs.spoken_formatting|true|"new line" and "new paragraph" become line breaks, in every app
labs.stop_phrase|true|Saying "stop dictation" ends a hands-free dictation
labs.smart_spacing|true|Dictating right after a word adds the missing space
meetings.default_policy|always_record|Every detected call is recorded without asking; tell the others yourself
meetings.stop_when_call_ends|true|An automatic recording ends with its call; the labs row above covers the others
meetings.show_recording_indicator|false|The menu bar icon alone shows that a call is being recorded
dictation_processing.modes|[{"name":"Obsidian","applications":["Obsidian"],"transformations":["journal-time"]}]|A dictation in Obsidian starts with the time`
  .trim()
  .split("\n")
  .map(line => {
    const [key, desired, why] = line.split("|");
    return { key, desired, why };
  });
type Row = (typeof SETTINGS)[number];
type Listed = {
  key: string;
  value: unknown;
  writable: boolean;
  available: boolean;
  choices?: string[];
};

// term|misheard spellings, comma-separated. Names a speech model cannot know.
// Hex replaces a listed spelling wherever it hears it, so never list an
// ordinary word: add a spelling only for a mishearing that keeps coming back.
const VOCABULARY = `
Gondolin
AeroSpace
Ghostty
Neovim
lazygit
Databricks
DuckDB
Tailscale`
  .trim()
  .split("\n")
  .map(line => line.split("|"));

// Lowering a retention deletes history, meetings or captures, so those are
// chosen in Hex itself and refused here.
const RETENTION = /retention|_days$/;

// Hex's transforms, which the modes above name. The first line marks a copy as
// ours; a config without it was written by hand and is never replaced.
const CONFIG = path.join(os.homedir(), ".config/hex/hex.config.ts");
const CONFIG_SOURCE = fs.readFileSync(path.join(import.meta.dirname, "hex.config.ts"), "utf8");
export function configDiffers(current: string | null, source: string) {
  if (current === null) return true;
  if (current.split("\n")[0] !== source.split("\n")[0]) {
    throw new Error(`${CONFIG} was not written by this script; move it away first`);
  }
  return current !== source;
}

function fail(message: string): never {
  console.error(`hex-settings: ${message}`);
  process.exit(1);
}
function hex(...args: string[]): string {
  const result = spawnSync("hex", args, { encoding: "utf8" });
  if (result.error) fail("hex is not on PATH; open Hex once so that it links the command");
  if (result.status !== 0) {
    const said = (result.stderr || result.stdout).trim();
    fail(`hex ${args.join(" ")} exited ${result.status}: ${said}`);
  }
  return result.stdout;
}

// Whether Hex's value has everything a JSON row asks for. Hex reports a mode
// with every field filled in, so the fields a row leaves out are ignored.
function covers(value: unknown, desired: unknown): boolean {
  if (Array.isArray(desired)) {
    return (
      Array.isArray(value) &&
      value.length === desired.length &&
      desired.every((each, index) => covers(value[index], each))
    );
  }
  if (desired === null || typeof desired !== "object") return isDeepStrictEqual(value, desired);
  return Object.entries(desired).every(([key, each]) => covers(value?.[key], each));
}

// The rows that differ from what Hex reports. Throws, before anything is
// written, when one row cannot or must not be applied.
export function plan(rows: Row[], listed: Listed[]) {
  return rows.flatMap(row => {
    const entry = listed.find(each => each.key === row.key);
    if (RETENTION.test(row.key)) throw new Error(`${row.key}: retention is chosen in Hex`);
    if (!entry) throw new Error(`${row.key}: this Hex has no such setting`);
    if (!entry.writable || !entry.available) {
      throw new Error(`${row.key}: locked or not offered on this Mac`);
    }
    if (entry.choices && !entry.choices.includes(row.desired)) {
      throw new Error(`${row.key}: ${row.desired} is not one of ${entry.choices.join(", ")}`);
    }
    const current = typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value);
    const json = entry.value !== null && typeof entry.value === "object";
    const same = json ? covers(entry.value, JSON.parse(row.desired)) : current === row.desired;
    return same ? [] : [{ ...row, current }];
  });
}

// Nothing runs when a test imports this file for plan().
if (import.meta.main) {
  const [command = "preview"] = process.argv.slice(2);
  if (command !== "preview" && command !== "apply") {
    const help = ["help", "--help", "-h"].includes(command);
    (help ? console.log : console.error)(USAGE);
    process.exit(help ? 0 : 2);
  }
  const { settings } = JSON.parse(hex("settings", "list", "--json"));
  if (!Array.isArray(settings)) fail("hex settings list --json has no settings array");
  let changes: ReturnType<typeof plan>;
  let writeConfig: boolean;
  try {
    changes = plan(SETTINGS, settings);
    const current = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG, "utf8") : null;
    writeConfig = configDiffers(current, CONFIG_SOURCE);
  } catch (error) {
    fail(error.message);
  }
  if (command === "preview") {
    console.log(`${writeConfig ? "change " : "current"}  ${CONFIG}`);
    for (const row of SETTINGS) {
      const change = changes.find(each => each.key === row.key);
      const value = change ? `${change.current} -> ${row.desired}` : row.desired;
      console.log(
        `${change ? "change " : "current"}  ${row.key.padEnd(32)} ${value.padEnd(16)} ${row.why}`,
      );
    }
    console.log(`\n${changes.length} setting(s) would change.`);
    console.log(`${VOCABULARY.length} vocabulary term(s) would be added if missing.`);
  } else {
    if (writeConfig) {
      fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
      fs.writeFileSync(CONFIG, CONFIG_SOURCE);
      console.log(`Applied: ${CONFIG}`);
    }
    for (const change of changes) {
      hex("settings", "set", change.key, change.desired);
      console.log(`Applied: ${change.key}: ${change.current} -> ${change.desired}`);
    }
    for (const [term, misheard] of VOCABULARY) {
      hex("vocabulary", "add", term, ...(misheard ? ["--sounds-like", misheard] : []));
    }
    console.log(
      `Applied ${changes.length} setting(s); ${VOCABULARY.length} vocabulary term(s) present.`,
    );
  }
}
