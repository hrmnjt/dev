# Pi

## What it is

Pi runs on the Mac. Its Gondolin extension sends the model's file and shell
tools into a [Gondolin VM](../gondolin/README.md); `!` and `!!` stay on the Mac.

`pi/.pi/agent/` tracks a settings template, seven extensions and the Gruvbox
and Nord themes. Settings, sign-in, sessions and dependencies are Pi's own
files on the Mac, never Stow sources; `--no-folding` keeps `~/.pi` a real
directory. Plain `pi` comes from Pi's installer and discovers the extensions.

**Before typing anything, also after an update, check that the footer shows
`VM <id>`.** The extension sets it once the VM is ready. If it is missing, quit
without typing: Pi starts with Mac tools when the extension did not load. Once
loaded, a VM that fails to start shuts Pi down; nothing falls back to the Mac.

## Use

| Extension | What it adds |
| --- | --- |
| `gondolin.ts` | `read`, `write`, `edit` and `bash` in the VM; `/gondolin` reports the VM and workspace |
| `uv.ts` | Refuses `pip`, `poetry` and `python -m pip`, `venv` or `py_compile`, also behind `sudo` or `env`; `/uv-help` |
| `review-summary.ts` | `/review-summary [rubric] [base]` |
| `answer.ts` | `/answer`: a form for the questions in the last reply |
| `clipboard-image.ts` | Ctrl+V attaches the clipboard image; pick a model that reads images |
| `caffeinate.ts` | Keeps the Mac awake while work is active; not the display |
| `exit.ts` | `/exit` shuts down through `ctx.shutdown()`, so the VM is cleaned up |

- **Review:** `/review-summary` sends the commits, changed files and diff stat
  from the merge base to `HEAD` (base `main` unless named), then one rubric from
  `extensions/lib/rubrics/`, `data` by default. A rubric is a Markdown file
  named by what you type; edit it or add one. The folder is read on every run.
- **Large output:** read the whole of a long Bash result at the `/pi-output/...`
  path it returns. Filter large codemode results inside the script.
- **Codemode** is `on`, not `only`: batch independent calls with
  `Promise.allSettled`. A write that completed is not rolled back when a later
  step fails.
- **Docs:** Pi's own documentation and examples are in the VM at `/pi/docs` and
  `/pi/examples`.
- **Rex:** Pi reports its status natively; see [Rex](../rex/README.md).

### Sessions

`pi -c`, `pi -r` and `/resume` use Pi's own store on the Mac,
`~/.pi/agent/sessions/`, grouped by working directory.

### Local models and themes

Run `llm start` on the Mac, then `/login llama.cpp` once in Pi and accept the
local URL. `/llama` downloads, loads and unloads models; loaded ones appear in
`/model` ([llama.cpp](../llama/README.md)). After `just theme nord`, pick `nord`
in Pi's settings: the choice is in Pi's own `settings.json`
([Themes](../THEMES.md)).

## Boundaries

What a VM can reach is described once, in the
[Gondolin guide](../gondolin/README.md#boundaries-and-persistence). Specific to Pi:

- **One VM per session**, closed on shutdown, reload or replacement. Direct,
  nested and codemode calls all go through it; codemode is not a shell escape.
- **Reads** are streamed and limited to regular files up to 64 MiB. `~` is the
  guest home, not the Mac's. Files outside the worktree and Mac-built binaries
  such as `.venv` are not there.
- **Other tools are blocked:** host `powershell`, `grep`, `find`, `ls` and every
  MCP tool. Use `rg`, `find` and `ls` through guest Bash. MCP servers in
  `mcp.json` still run on the Mac; opening them to the model is a separate
  decision.
- **`/pi-output`** shows only this session's Bash logs, read-only, not the Mac's
  temp directory. A crash can leave logs behind.
- **Clipboard:** only image files Pi itself created for a paste are attached,
  then removed. Nothing is mounted for it.
- **Kept on the Mac:** the llama.cpp router and model cache, Pi's sign-in, and
  `caffeinate`, which offers the model no tool.
- **The `uv` guard is a nudge, not a boundary:** `bash -c "pip …"` gets past it.
- **Pi's own sources** under `.pi` are read-only in every VM. Changing an
  extension, theme or the template is an edit on the Mac. Session material
  stays local unless you approve a cloud handoff.

## Change it

### Deploy

Quit all Pi and Claude sessions, then on the Mac, from the primary checkout:

```bash
just stowall
npm ci --prefix ~/.config/gondolin
agent-vm build podman   # only when the image is not already built
cp -n ~/.pi/agent/settings.template.json ~/.pi/agent/settings.json   # first time only
```

Start `pi` in a project and check the footer. `just doctor` warns about an
auto-discovered extension that is not a Stow link into this checkout and about
a `pi` on `PATH` that is not the installer's; it cannot see zsh functions, so
run `type -a pi` if in doubt. `pi update` needs neither Stow nor a rebuild.

### Extensions

Read the installed Pi documentation before changing one, exit with
`ctx.shutdown()` and keep every model tool in the VM (`AGENTS.md`). After an
edit, `/reload` or restart Pi. The briefing added to every system prompt is
`extensions/lib/gondolin-prompt.md`. The [checks](../gondolin/README.md#checks)
are shared with the launcher.

To try a branch's extensions without deploying, prepare `config` and the image
as in the [Gondolin guide](../gondolin/README.md#change-it), then in that shell:

```bash
profile=$(mktemp -d) && agent="$PWD/pi/.pi/agent" && mkdir "$profile/extensions"
cp "$agent/settings.template.json" "$profile/settings.json"
ln -s "$agent"/extensions/*.ts "$profile/extensions/" && ln -s "$agent/themes" "$profile/"
AGENT_VM_CONFIG="$config" PI_CODING_AGENT_DIR="$profile" \
  PI_CODING_AGENT_SESSION_DIR="$profile/sessions" ~/.pi/agent/bin/pi --no-approve
rm -r "$profile"   # after checking the footer shows VM <id>, without sending a prompt
```
