// Runs the llama.cpp router for launchd: llama-server with this setup's model
// store and flags, logging to ~/Library/Logs/llama-server.log. The LaunchAgent
// in ~/.config/llama starts it, and `llm` controls it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const binary = process.env.LLAMA_SERVER_BINARY || "/opt/homebrew/bin/llama-server";
const models = path.join(os.homedir(), "code/github.com/hrmnjt/dev/_models");
const logFile = path.join(os.homedir(), "Library/Logs/llama-server.log");

fs.mkdirSync(path.dirname(logFile), { recursive: true });
const log = fs.openSync(logFile, "a");
function fail(...lines: string[]): never {
  for (const line of lines) fs.writeSync(log, `llama-router: ${line}\n`);
  process.exit(1);
}
try {
  fs.accessSync(binary, fs.constants.X_OK);
} catch {
  fail(`llama-server not found at ${binary}`, "install it with: brew install llama.cpp");
}

fs.mkdirSync(models, { recursive: true });
const env: NodeJS.ProcessEnv = { ...process.env, LLAMA_CACHE: models };
// launchd does not inherit the interactive shell environment. Reuse the token
// written by `hf auth login`, which is also one of the locations Pi searches.
if (!env.HF_TOKEN) {
  const { HF_TOKEN_PATH, HF_HOME, XDG_CACHE_HOME } = process.env;
  const candidates = [
    HF_TOKEN_PATH,
    HF_HOME && path.join(HF_HOME, "token"),
    XDG_CACHE_HOME && path.join(XDG_CACHE_HOME, "huggingface/token"),
    path.join(os.homedir(), ".cache/huggingface/token"),
  ];
  for (const file of candidates) {
    let token = "";
    try {
      if (file) token = fs.readFileSync(file, "utf8").split("\n")[0];
    } catch {
      // Not there, or not readable: try the next place.
    }
    if (token) {
      env.HF_TOKEN = token;
      break;
    }
  }
}

// Node cannot replace itself with llama-server, so it stays as the parent:
// it passes on the signals launchd sends and exits with the server's status.
const flags =
  "--no-models-autoload --jinja --host 127.0.0.1 --port 8080 --n-gpu-layers 999 --ctx-size 32768 --flash-attn on --no-webui";
const server = spawn(binary, flags.split(" "), { env, stdio: ["ignore", log, log] });
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => server.kill(signal));
}
server.on("error", error => fail(error.message));
server.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
