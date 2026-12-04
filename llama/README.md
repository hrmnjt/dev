# Local models

## What it is

Homebrew `llama.cpp` in router mode, serving Pi's built-in llama.cpp provider
on `127.0.0.1:8080`. Pi finds the router's models and does the downloading,
loading and unloading; this package only starts the service on the Mac.

| File | What it is |
| --- | --- |
| `~/.config/llama/com.hrmnjt.llama-server.plist` | The LaunchAgent |
| `~/.local/bin/llama-router.ts` | What it runs: `llama-server` with the defaults below |
| `~/.local/bin/llm.ts` | The `llm` command that starts, stops and inspects it |
| `_models/` in this checkout | The one model store, Git-ignored (`LLAMA_CACHE`) |

## Use

```bash
llm start        # once per login session: register the service and wait for it
llm restart      # register if needed, otherwise restart it
llm stop         # stop and unregister
llm status       # launchd state, health and the models found
llm models       # model IDs and whether each is loaded
llm logs [N]     # follow the log from its last N lines, 100 by default
```

In Pi, run `/login llama.cpp` once and accept the local URL. Then `/llama` →
**Download model…** takes an exact repository and quantization, such as
`unsloth/GLM-4.7-Flash-GGUF:Q8_0`; the same screen loads and unloads models,
and `/model` selects a loaded one. A download stays unloaded until you load it.

**Gated or faster downloads** need a Hugging Face token. Log in from a Mac
terminal, then `llm restart`:

```bash
uvx --from huggingface-hub hf auth login
chmod 600 "$HOME/.cache/huggingface/token"
```

The router reads that file and passes the token to the server, because launchd
does not inherit your shell's `HF_TOKEN`. `HF_TOKEN`, `HF_TOKEN_PATH`, `HF_HOME`
and `XDG_CACHE_HOME` are honoured when set.

**Trying a new model:** load only that one, select it and start with `/new`.
Check that it follows an exact instruction, reads files before answering a
question about a repository, makes a small change without touching other
files, and asks you to run `llm status` instead of inventing what the router
says. Compare candidates on the same prompts, and watch memory, not only speed.

**When something is slow or fails,** everything is in one log:

```bash
log="$HOME/Library/Logs/llama-server.log"
tail -F "$log" | rg --line-buffered 'prompt eval time|\| +eval time|total time'
rg -i 'error|failed|out of memory|metal' "$log" | tail -n 30
ps -axo pid,rss,%cpu,etime,command | rg '[l]lama-server'
memory_pressure -Q; sysctl vm.swapusage; du -sh _models
```

`prompt eval time` is input processing and `eval time` is generation, with
tokens per second. To judge whether a model fits, trust memory pressure and
swap growth over RSS: weights are the baseline, and the context and its cache
add several GiB. The log never rotates; to empty it, `llm stop`, truncate the
file, `llm start`.

## Boundaries

- **Local only:** the router listens on the Mac's loopback and has no web UI.
- **Not reachable from an agent VM:** VMs cannot open Mac services, and
  `_models/` is hidden from them. An agent has to ask you for `llm status`.
- **Not started at login:** the plist stays in `~/.config/llama`, outside
  `~/Library/LaunchAgents`, so no login-item permission is needed and you run
  `llm start` after each login. Once registered, launchd restarts the router if
  it exits. Idle, it loads no model weights.
- **One store:** `_models/` holds the models, their metadata and partial
  downloads. Add no second directory and do not rearrange it by hand.
- **The token** lives outside this repository, in Hugging Face's own file.

## Change it

```bash
brew bundle install
brew upgrade llama.cpp   # on a machine that already has it
just stowall
loadshell
```

The server's defaults are one line in `llama-router.ts`: no model loaded at
start, Jinja chat templates and tool calling, full Metal offload with Flash
Attention, a 32,768-token context and no web UI. A model that needs another
context size or other options gets a
[llama.cpp model preset](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#model-presets).
Pi reads each model's context from the loaded instance, so nothing has to be
kept in step on Pi's side ([Pi](../pi/README.md#local-models-and-themes)).
