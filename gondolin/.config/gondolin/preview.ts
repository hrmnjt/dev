// Host-only on-demand preview control for running agent VMs (claude, agy, pi).
// Nothing listens on Mac loopback until the host explicitly enables a port.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { inside, parsePreview } from "./policy.ts";

const SOCKET_NAME = /^[a-f0-9]{8}\.sock$/;
const MAX_REQUEST_BYTES = 4096;
const SERVER_TIMEOUT_MS = 2000;
const CLIENT_TIMEOUT_MS = 1000;
const DEFAULT_STATE_ROOT = path.join(os.homedir(), ".local/state/agent-vm");

export type PreviewStatus = {
  active: boolean;
  port: number | null;
  url: string | null;
};

export type PreviewSession = PreviewStatus & {
  id: string;
  agent: string;
  workspace: string;
  cwd: string;
  pid: number;
  socketPath: string;
};

export type PreviewController = {
  status: () => PreviewStatus;
  set: (port: number | string) => Promise<PreviewStatus>;
  off: () => Promise<PreviewStatus>;
};

export function controlDirectory(stateRoot = DEFAULT_STATE_ROOT): string {
  return path.join(stateRoot, "ctl");
}

function ensureControlDirectory(stateRoot?: string): string {
  const dir = controlDirectory(stateRoot);
  const before = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (before?.isSymbolicLink())
    throw new Error("Agent control directory must not be a symlink; repair it on the Mac.");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const after = fs.lstatSync(dir);
  if (after.isSymbolicLink() || !after.isDirectory())
    throw new Error("Agent control directory must not be a symlink; repair it on the Mac.");
  return dir;
}

export function createPreviewController(vm: any): PreviewController {
  let activePort: number | null = null;
  let ingress: { host: string; port: number } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const status = (): PreviewStatus => ({
    active: activePort !== null,
    port: activePort,
    url: activePort !== null && ingress ? `http://${ingress.host}:${ingress.port}/` : null,
  });

  // Gondolin 0.15.0 caches ingressAccess inside vm.enableIngress() and never
  // clears it on close(), so off() clears routes and relies on isAllowed rather
  // than closing the listener; vm.close() tears it down when the session exits.
  const set = (portInput: number | string): Promise<PreviewStatus> =>
    serialize(async () => {
      const port = parsePreview(String(portInput));
      const previousPort = activePort;
      activePort = port;
      try {
        vm.setIngressRoutes([{ prefix: "/", port, stripPrefix: true }]);
        if (!ingress) {
          ingress = await vm.enableIngress({
            listenHost: "127.0.0.1",
            listenPort: 0,
            hooks: {
              isAllowed: ({ route }) => activePort !== null && route.port === activePort,
            },
          });
        }
        return status();
      } catch (error) {
        activePort = previousPort;
        try {
          vm.setIngressRoutes(
            previousPort !== null ? [{ prefix: "/", port: previousPort, stripPrefix: true }] : [],
          );
        } catch {
          // Best-effort rollback only.
        }
        throw error;
      }
    });

  const off = (): Promise<PreviewStatus> =>
    serialize(async () => {
      activePort = null;
      try {
        vm.setIngressRoutes([]);
      } catch (error) {
        if (ingress) throw error;
      }
      return status();
    });

  return { status, set, off };
}

export async function startPreviewControl({
  vm,
  agent,
  project,
  controller,
  stateRoot,
}: {
  vm: any;
  agent: string;
  project: { workspace: string; cwd: string };
  controller: PreviewController;
  stateRoot?: string;
}): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const dir = ensureControlDirectory(stateRoot);
  const socketPath = path.join(dir, randomBytes(4).toString("hex") + ".sock");
  const sockets = new Set<net.Socket>();
  let listening = false;
  let closed = false;

  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(SERVER_TIMEOUT_MS, () => socket.destroy());
    let buffer = "";
    let handled = false;

    const reply = (payload: Record<string, unknown>) => {
      if (handled) return;
      handled = true;
      socket.end(JSON.stringify(payload) + "\n");
    };

    const handle = async (line: string) => {
      let request: any;
      try {
        request = JSON.parse(line);
      } catch {
        reply({ ok: false, error: "Invalid preview request." });
        return;
      }
      try {
        let state: PreviewStatus;
        if (request?.action === "status") {
          state = controller.status();
        } else if (request?.action === "set") {
          state = await controller.set(request.port);
        } else if (request?.action === "off") {
          state = await controller.off();
        } else {
          reply({ ok: false, error: "Unknown preview action." });
          return;
        }
        reply({
          ok: true,
          session: {
            id: vm.id,
            agent,
            workspace: project.workspace,
            cwd: project.cwd,
            pid: process.pid,
            ...state,
          },
        });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };

    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      if (handled) return;
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        if (Buffer.byteLength(buffer) > MAX_REQUEST_BYTES)
          reply({ ok: false, error: "Request too large." });
        return;
      }
      const line = buffer.slice(0, newline);
      if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) {
        reply({ ok: false, error: "Request too large." });
        return;
      }
      void handle(line);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    listening = true;
    fs.chmodSync(socketPath, 0o600);
    server.unref();
  } catch (error) {
    if (listening) await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(socketPath, { force: true });
    throw error;
  }

  return {
    socketPath,
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      try {
        if (listening) await new Promise<void>(resolve => server.close(() => resolve()));
      } finally {
        fs.rmSync(socketPath, { force: true });
      }
    },
  };
}

function formatSession(s: PreviewSession): string {
  const preview = s.active ? `${s.url} (guest :${s.port})` : "off";
  return `${s.id.slice(0, 8)}  ${s.agent}  ${s.workspace}  ${preview}`;
}

function sendControl(socketPath: string, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };
    socket.setTimeout(CLIENT_TIMEOUT_MS, () =>
      finish(() => reject(new Error("Preview control socket timed out."))),
    );
    socket.on("error", error => finish(() => reject(error)));
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(JSON.stringify(payload) + "\n");
    });
    socket.on("data", chunk => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        const parsed = JSON.parse(buffer.slice(0, newline));
        finish(() => resolve(parsed));
      } catch {
        finish(() => reject(new Error("Invalid preview response.")));
      }
    });
    socket.on("end", () => {
      if (!settled) finish(() => reject(new Error("Preview control connection closed.")));
    });
  });
}

export function parsePreviewArgs(
  argv: string[],
):
  | { help: true }
  | { help?: false; action: "list"; vm?: string }
  | { help?: false; action: "off"; vm?: string }
  | { help?: false; action: "set"; port: number; vm?: string } {
  let vm: string | undefined;
  let target: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--vm") {
      const value = argv[++i];
      if (!value) throw new Error("--vm needs a VM ID or prefix.");
      vm = value;
      continue;
    }
    if (arg.startsWith("--vm=")) {
      const value = arg.slice(5);
      if (!value) throw new Error("--vm needs a VM ID or prefix.");
      vm = value;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`Unknown preview option: ${arg}`);
    if (target !== undefined) throw new Error(`Unexpected preview argument: ${arg}`);
    target = arg;
  }
  if (target === undefined) return { action: "list", vm };
  if (target === "off") return { action: "off", vm };
  return { action: "set", port: parsePreview(target), vm };
}

export async function listPreviewSessions(stateRoot?: string): Promise<PreviewSession[]> {
  const dir = controlDirectory(stateRoot);
  const dirStat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!dirStat) return [];
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory())
    throw new Error("Agent control directory must not be a symlink; repair it on the Mac.");
  const sessions: PreviewSession[] = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!SOCKET_NAME.test(entry)) continue;
    const socketPath = path.join(dir, entry);
    const stat = fs.lstatSync(socketPath, { throwIfNoEntry: false });
    if (!stat || !stat.isSocket()) continue;
    try {
      const response = await sendControl(socketPath, { action: "status" });
      if (response?.ok && response.session) sessions.push({ ...response.session, socketPath });
    } catch (error: any) {
      if (error?.code === "ECONNREFUSED" || error?.code === "ENOENT")
        fs.rmSync(socketPath, { force: true });
    }
  }
  return sessions.sort(
    (a, b) =>
      a.workspace.localeCompare(b.workspace) ||
      a.agent.localeCompare(b.agent) ||
      a.id.localeCompare(b.id),
  );
}

export function selectPreviewSession(
  sessions: PreviewSession[],
  { cwd = process.cwd(), vm }: { cwd?: string; vm?: string },
): PreviewSession {
  if (vm) {
    const matches = sessions.filter(s => s.id === vm || s.id.startsWith(vm));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1)
      throw new Error(
        `Several agent VMs match --vm ${vm}:\n${matches.map(s => "  " + formatSession(s)).join("\n")}`,
      );
    throw new Error(
      sessions.length
        ? `No running agent VM matches --vm ${vm}.\n${sessions.map(s => "  " + formatSession(s)).join("\n")}`
        : `No running agent VM matches --vm ${vm}.`,
    );
  }
  let canonicalCwd: string;
  try {
    canonicalCwd = fs.realpathSync(cwd);
  } catch {
    canonicalCwd = path.resolve(cwd);
  }
  const matches = sessions.filter(s => inside(s.workspace, canonicalCwd));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1)
    throw new Error(
      `Several agent VMs match this directory; pass --vm <id>:\n${matches.map(s => "  " + formatSession(s)).join("\n")}`,
    );
  throw new Error(
    sessions.length
      ? `No running agent VM matches this directory; pass --vm <id>:\n${sessions.map(s => "  " + formatSession(s)).join("\n")}`
      : "No running agent VM matches this directory.",
  );
}

export async function runPreview(
  argv: string[],
  {
    cwd = process.cwd(),
    stateRoot,
    log = console.log,
  }: { cwd?: string; stateRoot?: string; log?: (line: string) => void } = {},
): Promise<void> {
  const parsed = parsePreviewArgs(argv);
  if (!("action" in parsed)) {
    log("agent-vm preview [PORT | off] [--vm ID]");
    return;
  }
  const sessions = await listPreviewSessions(stateRoot);
  if (parsed.action === "list") {
    if (parsed.vm) {
      log(formatSession(selectPreviewSession(sessions, { cwd, vm: parsed.vm })));
      return;
    }
    if (!sessions.length) {
      log("No running agent VMs.");
      return;
    }
    for (const s of sessions) log(formatSession(s));
    return;
  }
  const target = selectPreviewSession(sessions, { cwd, vm: parsed.vm });
  const response = await sendControl(
    target.socketPath,
    parsed.action === "set" ? { action: "set", port: parsed.port } : { action: "off" },
  );
  if (!response?.ok || !response.session)
    throw new Error(response?.error ?? "Preview command failed.");
  const s: PreviewSession = { ...response.session, socketPath: target.socketPath };
  if (parsed.action === "set") {
    log(`${s.url} (guest :${s.port}; vm ${s.id.slice(0, 8)} ${s.agent})`);
  } else {
    log(`Preview off (vm ${s.id.slice(0, 8)} ${s.agent})`);
  }
}
