#!/usr/bin/env node
// Controls the Ivanti Secure Access VPN from the terminal. Ivanti has no CLI on
// macOS, so this reads the state from the names of its menu bar items and
// presses Connect, Disconnect, Suspend or Resume through System Events, without
// opening the menu. Credentials stay with Ivanti's own window.
//
// Usage: vpn {connect|c|disconnect|d|suspend|s|resume|r|status|st}
// The links vc, vd, vs, vr and vst run one command each, and zsh/.zshenv sets
// IVANTI_VPN_NAME. The terminal app needs Accessibility permission.
import { spawnSync } from "node:child_process";
import path from "node:path";

const PROCESS = "Ivanti Secure Access";
const VPN = process.env.IVANTI_VPN_NAME ?? "";
const USAGE = "Usage: vpn {connect|c|disconnect|d|suspend|s|resume|r|status|st}";
const HELP = `
UI automation failed.
If this started after launching AeroSpace or switching terminals, the usual
cause is macOS Privacy permissions: Accessibility is granted per app. Grant it
to the app running this command (Ghostty, Terminal, etc.) — granting it to
AeroSpace alone is not enough.

Open:
  System Settings → Privacy & Security → Accessibility

Then enable the current terminal app. If macOS also shows an Automation entry,
allow it to control System Events / Ivanti Secure Access.`;

type State = "connected" | "suspended" | "disconnected";
type Clicks = Partial<Record<State, string>>;
// For each command: the submenu action to click in each state, what to say
// when the state needs no click, and what to say after a click.
const PLANS: Record<string, { click: Clicks; idle: Clicks; done: (action: string) => string[] }> = {
  connect: {
    click: { suspended: "Resume", disconnected: "Connect" },
    idle: { connected: "VPN is already connected" },
    done: action => [
      `${action === "Resume" ? "Resuming" : "Connecting to"} ${VPN}...`,
      "Connect triggered. GUI will prompt if credentials are needed.",
    ],
  },
  disconnect: {
    click: { connected: "Disconnect", suspended: "Disconnect" },
    idle: { disconnected: "VPN is already disconnected" },
    done: () => [`Disconnected from ${VPN}`],
  },
  suspend: {
    click: { connected: "Suspend" },
    idle: {
      suspended: "VPN is already suspended",
      disconnected: "VPN is not connected — nothing to suspend",
    },
    done: () => [`Suspending ${VPN}...`, "VPN suspended"],
  },
  resume: {
    click: { suspended: "Resume" },
    idle: {
      connected: "VPN is already connected",
      disconnected: "VPN is not suspended — nothing to resume",
    },
    done: () => [`Resuming ${VPN}...`, "VPN resumed"],
  },
  status: { click: {}, idle: {}, done: () => [] },
};

function fail(message: string, detail: string): never {
  console.error(`${message}\n${detail}\n${HELP}`);
  process.exit(10);
}
function osascript(args: string[]): string {
  const result = spawnSync("osascript", args, { encoding: "utf8" });
  if (result.status === 0) return result.stdout.trim();
  fail("Could not control the Ivanti menu.", (result.stderr || result.error?.message || "").trim());
}

declare const Application: (name: string) => any;
// Runs inside osascript as JavaScript for Automation, not in Node, so it may
// use nothing from this file. It reads the state from the item names, then
// presses the action for that state in the VPN's submenu, if there is one.
function drive(request: { process: string; vpn: string; click: Clicks }): string {
  const app = Application("System Events").processes.byName(request.process);
  if (!app.exists()) return JSON.stringify({ running: false });
  const menu = app.menuBars[1].menuBarItems[0].menus[0];
  const names: string[] = menu.menuItems
    .name()
    .map((name: string | null) => (name ?? "").toLowerCase());
  let state: State = "disconnected";
  if (names.some(name => name.includes("connected"))) state = "connected";
  else if (names.some(name => name.includes("suspended"))) state = "suspended";
  const action = request.click[state];
  if (action) {
    menu.menuItems.byName(request.vpn).menus.byName(request.vpn).menuItems.byName(action).click();
  }
  return JSON.stringify({ running: true, state, clicked: action ?? null });
}

if (!VPN) {
  console.log(
    'Set IVANTI_VPN_NAME to your VPN connection name.\n  export IVANTI_VPN_NAME="My VPN"',
  );
  process.exit(1);
}
const LINKS: Record<string, string> = { vc: "c", vd: "d", vs: "s", vr: "r", vst: "st" };
const SHORT: Record<string, string> = {
  c: "connect",
  d: "disconnect",
  s: "suspend",
  r: "resume",
  st: "status",
};
const given = process.argv[2] ?? LINKS[path.basename(process.argv[1])] ?? "";
const command = SHORT[given] ?? given;
const plan = Object.hasOwn(PLANS, command) ? PLANS[command] : undefined;
if (!plan) {
  console.log(USAGE);
  process.exit(1);
}
const request = { process: PROCESS, vpn: VPN, click: plan.click };
const { running, state, clicked } = JSON.parse(
  osascript(["-l", "JavaScript", "-e", `(${drive})(${JSON.stringify(request)})`]),
) as { running: boolean; state: State; clicked: string | null };
if (!running) {
  console.log("Ivanti Secure Access Client is not running.");
  console.log("Start it from /Applications and try again.");
  process.exit(1);
}
if (command === "status") {
  console.log(`VPN is ${state}`);
  process.exitCode = { connected: 0, disconnected: 1, suspended: 2 }[state];
} else for (const line of clicked ? plan.done(clicked) : [plan.idle[state]]) console.log(line);
