#!/usr/bin/env node
// Shows or switches the setup's theme: gruvbox (the default) or nord.
//
// The choice is one line in $XDG_STATE_HOME/hrmnjt-dev/theme. Zsh rereads it
// at each prompt (fzf, Glow, Lazygit, Starship); Neovim and the Claude VM
// launcher read it at start. Switching also links Ghostty's overlay, sets
// Zed's theme and, on macOS, sets dark mode, the accent colour, the wallpaper
// and live AeroSpace borders. See THEMES.md.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state");
const SELECTION = path.join(STATE_HOME, "hrmnjt-dev/theme");
const GHOSTTY = path.join(os.homedir(), ".config/ghostty");
const OVERLAY = path.join(GHOSTTY, "theme.local");
const WALLPAPERS = path.join(os.homedir(), ".local/share/wallpapers");
// The accent is macOS's own numbering: 1 is orange, 4 is blue.
const THEMES = {
  gruvbox: {
    accent: "1",
    active: "0xfffabd2f",
    inactive: "0x80665c54",
    wallpaper: "pink-floyd-gruvbox-dark.jpg",
    zed: "Gruvbox Dark Hard",
  },
  nord: {
    accent: "4",
    active: "0xff88c0d0",
    inactive: "0x804c566a",
    wallpaper: "dota-2-nord-dark.jpg",
    zed: "Nord Dark",
  },
};
type Theme = keyof typeof THEMES;
const isTheme = (name: string): name is Theme => Object.hasOwn(THEMES, name);
const USAGE = `usage: ${process.argv[1]} [gruvbox|nord]

  (no argument)   print the selected theme
  gruvbox         switch to Gruvbox Dark Hard, the default
  nord            switch to Nord`;

function die(message: string): never {
  console.error(`theme: ${message}`);
  process.exit(1);
}
// Runs a macOS command on this terminal and stops the switch if it fails.
function run(command: string, ...args: string[]): void {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const lstat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

function selected(): Theme {
  let name = "";
  try {
    name = fs.readFileSync(SELECTION, "utf8").split("\n")[0];
  } catch {
    // Nothing selected yet.
  }
  if (isTheme(name)) return name;
  if (name) console.error(`theme: ignoring unknown theme '${name}' in ${SELECTION}`);
  return "gruvbox";
}

function apply(theme: Theme): void {
  // Check before changing anything. A folded Stow link would put the overlay
  // inside the repository, and a real file there isn't ours to replace.
  if (lstat(GHOSTTY)?.isSymbolicLink()) {
    die(`${GHOSTTY} is a folded Stow link; run 'just stowall' to make it a real directory`);
  }
  if (fs.existsSync(OVERLAY) && !lstat(OVERLAY)?.isSymbolicLink()) {
    die(`${OVERLAY} is not a symlink this script made; move it aside first`);
  }

  fs.mkdirSync(path.dirname(SELECTION), { recursive: true });
  fs.writeFileSync(`${SELECTION}.${process.pid}`, `${theme}\n`);
  fs.renameSync(`${SELECTION}.${process.pid}`, SELECTION);
  console.log(`Selected ${theme} in ${SELECTION}`);

  // Gruvbox lives in Ghostty's tracked config; Nord is an optional overlay.
  if (!fs.statSync(GHOSTTY, { throwIfNoEntry: false })?.isDirectory()) {
    console.log(`Ghostty: skipped (${GHOSTTY} missing; run 'just stowall')`);
  } else if (theme === "nord" && !fs.existsSync(path.join(GHOSTTY, "nord.conf"))) {
    console.log(`Ghostty: skipped (${GHOSTTY}/nord.conf missing; run 'just stowall')`);
  } else {
    fs.rmSync(OVERLAY, { force: true });
    if (theme === "nord") {
      fs.symlinkSync("nord.conf", OVERLAY);
      console.log(`Ghostty: linked ${OVERLAY} -> nord.conf`);
    } else console.log("Ghostty: removed the Nord overlay");
  }

  console.log(`Zed: ${zed(theme)}`);
  if (process.platform === "darwin") appearance(theme);
  else console.log("macOS appearance: skipped (not macOS)");

  console.log(`
Next: reload Ghostty (Cmd+Shift+,) and run Apply Appearance Preferences in
Rex's command palette. Open shells switch at their next prompt, and Neovim,
claude and agy when they next start; pick the theme in Pi's settings.`);
}

// Zed rewrites its settings itself, so they are a file of its own in
// ~/.config/zed, started from the tracked template, and only the dark theme's
// name is changed here. A link there that still leads to a file is not Zed's
// own settings and is left alone. Returns what happened.
export function zed(theme: Theme, home = os.homedir()): string {
  const settings = path.join(home, ".config/zed/settings.json");
  const template = path.join(home, ".config/zed/settings.template.json");
  if (!fs.existsSync(settings)) {
    if (!fs.existsSync(template)) return `skipped (${template} missing; run 'just stowall')`;
    fs.rmSync(settings, { force: true }); // a dead link, from when the settings were tracked
    fs.copyFileSync(template, settings);
  } else if (lstat(settings)?.isSymbolicLink()) {
    return `skipped (${settings} is a link, not Zed's own file; remove it and run this again)`;
  }
  const before = fs.readFileSync(settings, "utf8");
  const name = JSON.stringify(THEMES[theme].zed);
  const after = before.replace(
    /("theme"\s*:\s*\{[^{}]*?"dark"\s*:\s*)"(?:[^"\\]|\\.)*"/,
    (_, start) => start + name,
  );
  if (after === before && !before.includes(`"dark": ${name}`))
    return `skipped (no "theme": { "dark": ... } entry in ${settings}; pick ${name} in Zed)`;
  if (after !== before) fs.writeFileSync(settings, after);
  return `${THEMES[theme].zed} in ${settings}`;
}

function appearance(theme: Theme): void {
  const { accent, active, inactive } = THEMES[theme];
  const wallpaper = path.join(WALLPAPERS, THEMES[theme].wallpaper);
  const events = 'tell application "System Events" to tell';
  run("osascript", "-e", `${events} appearance preferences to set dark mode to true`);
  run("defaults", "write", "-g", "AppleAccentColor", "-int", accent);
  console.log("macOS: dark mode and accent colour set; some apps update after a restart or logout");
  if (fs.statSync(wallpaper, { throwIfNoEntry: false })?.isFile()) {
    const quoted = wallpaper.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    run("osascript", "-e", `${events} every desktop to set picture to POSIX file "${quoted}"`);
    console.log(`Wallpaper: ${wallpaper}`);
  } else console.log(`Wallpaper: skipped (${wallpaper} missing; run 'just stowall')`);
  // With arguments, borders updates a running instance; without one it would
  // start a new instance in the foreground, so leave that to AeroSpace.
  if (spawnSync("pgrep", ["-x", "borders"], { stdio: "ignore" }).status === 0) {
    run("borders", `active_color=${active}`, `inactive_color=${inactive}`);
    console.log("Borders: updated");
  } else console.log("Borders: not running; AeroSpace starts them with this theme");
}

// Nothing runs when a test imports this file for one of its functions.
if (import.meta.main) {
  const name = process.argv[2] ?? "";
  if (name === "") console.log(selected());
  else if (isTheme(name)) apply(name);
  else if (name === "-h" || name === "--help") console.log(USAGE);
  else {
    console.error(USAGE);
    process.exit(2);
  }
}
