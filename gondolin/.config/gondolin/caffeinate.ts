// Keeps the Mac awake while Claude works in its VM, as Pi's caffeinate
// extension does for Pi. Claude Code's own keep-awake runs only on macOS; in
// the guest it can only tell its terminal that it is working: OSC 7501 program
// status to Rex, OSC 9;4 progress to Ghostty and iTerm2. The launcher reads
// those reports as the guest's output passes to the terminal. The guest decides
// only when: the command is fixed, at most one runs, it is let go 30 seconds
// after the work stops, and it exits with the launcher.
import { spawn } from "node:child_process";

// Whole reports only, within the protocol's 4096-byte limit.
const REPORT = /\x1b\](?:7501;([^\x07\x1b]{0,4090})|9;4;([^\x07\x1b]{0,16}))(?:\x07|\x1b\\)/g;
// An OSC cut at a chunk's end, or only its ESC, is read again with the next.
const UNFINISHED = /\x1b(?:\][^\x07\x1b]{0,4095}\x1b?)?$/;
const SETTLED = new Set(["idle", "done", "blocked", "error"]);
const RELEASE_AFTER = 30_000;

// A sleep assertion until the returned function runs or the launcher exits.
// The display may still sleep. Elsewhere than macOS, nothing.
function caffeinate(): () => void {
  if (process.platform !== "darwin") return () => {};
  try {
    const child = spawn("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], {
      stdio: "ignore",
    });
    child.on("error", () => {}); // Without it the Mac sleeps, as before.
    child.unref();
    return () => child.kill();
  } catch {
    return () => {};
  }
}

export function keepAwake(hold = caffeinate) {
  // Program status keeps a record per id: the session's own has none, and each
  // background task has one. Any of them working holds the Mac.
  const working = new Set<string>();
  let progress = false;
  let carry = "";
  let closed = false;
  let release: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    release?.();
    release = undefined;
  };
  const record = (report: string) => {
    const pairs = new Map(report.split(":").map(pair => pair.split("=", 2) as [string, string]));
    const state = pairs.get("state");
    const id = pairs.get("id") ?? "";
    if (state === "working") {
      if (working.size < 64) working.add(id);
    } else if (state === "clear") {
      for (const other of working)
        if (!id || other === id || other.startsWith(id + "/")) working.delete(other);
    } else if (SETTLED.has(state)) working.delete(id);
  };
  return {
    // Reads the guest's output on its way to the terminal; never changes it.
    read(chunk: Buffer) {
      if (closed) return;
      const text = carry + chunk.toString("latin1");
      for (const [, status, bar] of text.matchAll(REPORT)) {
        if (bar === undefined) record(status);
        else progress = /^[13](;|$)/.test(bar); // a percentage, or busy
      }
      carry = UNFINISHED.exec(text)?.[0] ?? "";
      if (working.size || progress) {
        clearTimeout(timer);
        timer = undefined;
        release ??= hold();
      } else if (release && !timer) timer = setTimeout(stop, RELEASE_AFTER);
    },
    close() {
      closed = true;
      stop();
    },
  };
}
