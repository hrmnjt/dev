// What this VM has and what the session has used of it, for an agent to judge
// whether the setup should change. Runs in the guest, as the agent:
//
//   node /etc/agent-config/vm-report.ts
//
// The launcher serves this file at each launch, so changing it needs no image
// rebuild. Beside it is vm.json: what only the Mac knows. Everything else is
// read here, and whatever cannot be read is reported as unknown.
import fs from "node:fs";
import os from "node:os";

type Facts = {
  host?: { cpus?: number; memory?: number };
  // The commit of the checkout the launcher ran from.
  commit?: string | null;
};

const text = (file: string): string => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const json = (file: string | URL): Record<string, any> => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};
const size = (bytes: number): string =>
  Number.isFinite(bytes)
    ? bytes >= 2 ** 30
      ? `${(bytes / 2 ** 30).toFixed(1)}G`
      : `${Math.round(bytes / 2 ** 20)}M`
    : "unknown";
const ofMac = (value?: string | number): string =>
  value === undefined ? "" : ` of the Mac's ${value}`;

const uptime = os.uptime();
const meminfo = text("/proc/meminfo");
const memory = (field: string): number =>
  Number(new RegExp(`^${field}:\\s+(\\d+) kB`, "m").exec(meminfo)?.[1]) * 1024;

// Pressure stall information: the share of time in which at least one task
// waited for the resource. The kernel averages the last minute and the last
// five; its running total, in microseconds, gives the share since boot.
function stalled(resource: string): string {
  const some = /^some avg10=\S+ avg60=(\S+) avg300=(\S+) total=(\d+)/m.exec(
    text(`/proc/pressure/${resource}`),
  );
  if (!some) return "tasks waiting: unknown";
  const boot = (Number(some[3]) / 1e4 / uptime).toFixed(2);
  return `tasks waiting ${some[1]}% of the last minute, ${some[2]}% of the last five, ${boot}% since boot`;
}

// All CPUs together since boot: the first line of /proc/stat counts ticks as
// user, nice, system, idle, iowait and the rest.
function busy(): string {
  const ticks = text("/proc/stat").split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
  const all = ticks.reduce((sum, value) => sum + value, 0);
  return all > 0 ? `${Math.round((1 - (ticks[3] + ticks[4]) / all) * 100)}%` : "unknown";
}

function filesystem(directory: string): string {
  try {
    const { type, bsize, blocks, bfree } = fs.statfsSync(directory);
    // tmpfs keeps its files in memory, so they count against the VM's memory.
    const where = type === 0x01021994 ? ", held in memory" : "";
    return `${directory} ${size((blocks - bfree) * bsize)} of ${size(blocks * bsize)} used${where}`;
  } catch {
    return `${directory} unknown`;
  }
}

const duration = (seconds: number): string =>
  seconds >= 3600
    ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
    : `${Math.floor(seconds / 60)}m`;

const facts: Facts = json(new URL("./vm.json", import.meta.url));
const image = json("/etc/agent-image.json");
// The pinned versions; digests and build numbers stay in the image's own file.
const versions = Object.entries(image.pins ?? {})
  .filter(([, value]) => typeof value === "string" && /^\d+(\.\d+)+$/.test(value))
  .map(([name, value]) => `${name} ${value}`);
const load = os
  .loadavg()
  .map(value => value.toFixed(2))
  .join(" ");
const killed = /^oom_kill (\d+)/m.exec(text("/proc/vmstat"))?.[1] ?? "unknown";
const rows: [string, string][] = [
  [os.hostname(), `Linux ${os.release()} on ${os.arch()}, up ${duration(uptime)}`],
  [
    "image",
    `${String(image.fingerprint ?? "unknown").slice(0, 12)}, Node ${process.versions.node}`,
  ],
  ["", versions.join(", ") || "pins unknown"],
  ["setup", `commit ${facts.commit ?? "unknown"}`],
  [
    "memory",
    `${size(memory("MemTotal"))}${ofMac(facts.host?.memory && size(facts.host.memory))}; ${size(memory("MemTotal") - memory("MemAvailable"))} in use now; processes killed for memory: ${killed}`,
  ],
  ["", stalled("memory")],
  [
    "cpus",
    `${os.availableParallelism()}${ofMac(facts.host?.cpus)}; busy ${busy()} of the time since boot; load ${load} over 1, 5 and 15 minutes`,
  ],
  ["", stalled("cpu")],
  ["disk", filesystem("/")],
  ["", filesystem("/tmp")],
  ["", stalled("io")],
  ["change", "memory, cpus and disk in the setup's config.json; they apply at the next launch"],
];
const width = Math.max(...rows.map(([label]) => label.length)) + 2;
console.log(rows.map(([label, value]) => label.padEnd(width) + value).join("\n"));
