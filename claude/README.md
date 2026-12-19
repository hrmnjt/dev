# Claude Code

## What it is

Typed `claude` starts Claude Code inside a [Gondolin VM](../gondolin/README.md),
at the version pinned in the image. The Homebrew Mac CLI and the desktop app
stay installed with settings of their own; see [Mac CLI](#mac-cli).

| Tracked folder | Deployed to | For |
| --- | --- | --- |
| `claude/.config/agent-vm/claude/` | `~/.config/agent-vm/claude/` | The VM: settings and themes |
| `claude/.claude/` | `~/.claude/` | The Mac CLI: settings, `CLAUDE.md`, `statusline.ts`, `skills/` |

The launcher serves the guest only tracked files, read-only: the VM settings
and themes, the Mac's `CLAUDE.md` followed by the VM-only lines in
`gondolin/.config/gondolin/claude-vm.md`, `statusline.ts` and the skills. The
VM's bypass settings never reach `~/.claude`, so the Mac CLI cannot inherit them.

## Use

```bash
claude                      # in the VM
claude --resume             # this project's sessions
claude --preview 3000       # a guest port on a Mac-only port
claude setup-token          # a throwaway VM, for the Keychain token
/opt/homebrew/bin/claude    # the Mac CLI
```

In the VM, Claude:

- starts on Fable 5.2 at `xhigh` effort; Opus keeps its saved `xhigh`;
- shows `model | effort | folder | branch | ctx N% | preview PORT` on its status line;
- follows `just theme` at launch ([Themes](../THEMES.md)). The theme is a
  managed setting, so `/theme` cannot change it: restart `claude` after a switch;
- skips first-run onboarding and the bypass-mode confirmation, but asks its
  folder-trust question once per new worktree path;
- pastes images with Ctrl+V and has Playwright and Chromium from the image;
- reviews a branch with `/review-data [base]` or `/review-general [base]`; the
  same two skills run in the Mac CLI and, as `/skill:<name>`, in Pi;
- adds no attribution to commits or PRs, and does not update itself.

Not available there: Remote Control, which needs a full `/login` token while
`setup-token` gives an inference-only one (use Claude Code on the web); the
built-in `--worktree`, which writes under the read-only `.claude/worktrees/`
(use the Rex shortcuts); and the Mac's MCP servers, plugins and hooks.

Sessions and memory are in
`~/.local/state/agent-vm/<project key>/claude/home/claude-state`, shared by the
project's worktrees; `claude --resume` lists only those. To continue a Mac CLI
session in the VM, copy it; the Mac copy stays as it is:

```bash
enc=$(printf %s "$PWD" | sed 's/[^A-Za-z0-9]/-/g')
ls -t ~/.claude/projects/$enc/*.jsonl | head
key=$(printf %s "$(realpath "$(git rev-parse --path-format=absolute --git-common-dir)")" | shasum -a 256 | cut -c1-24)
dest=~/.local/state/agent-vm/$key/claude/home/claude-state/projects/$enc
mkdir -p "$dest" && cp ~/.claude/projects/$enc/<id>.jsonl "$dest"/ && claude --resume <id>
```

## Boundaries

What a VM can reach is described once, in the [Gondolin
guide](../gondolin/README.md#boundaries-and-persistence). Specific to Claude:

- It runs as UID 1000 in `bypassPermissions` mode, with its own Bash sandbox
  off: the VM is the boundary.
- Its settings, instructions and themes are read-only in the guest, and so is
  every workspace `.claude` tree.
- A repository's own skills are the exception. Their files live in
  `.agents/skills/<name>/`, which Pi reads too, and `.claude/skills/<name>` is
  a link to that folder, so an agent can edit them. A Claude skill may carry
  hooks and commands that run when it loads: read a skill's diff before using
  it on that branch with the Mac CLI. A tracked skill of the same name wins.
- No Mac Claude credentials, plugins, hooks, sessions or configuration
  directory are mounted, and no host command hook runs. Status reaches Rex
  through the terminal alone. On the way, the launcher reads it for one thing:
  while it says working, `caffeinate` keeps the Mac, not its display, awake.
- Never run `claude login` in a work VM. `claude setup-token` is the one
  exception: a VM with no mounts and no tokens, whose URL you open on the Mac.

### Mac CLI

`/opt/homebrew/bin/claude` uses `~/.claude` and none of the above:

- auto permission mode, with Claude Code's classifier deciding approvals;
- a mandatory Bash sandbox without exclusions or unsandboxed retries, and no
  reads outside the working directories. Hooks, plugins and MCP run outside it;
- the Mac's Git identity by path, no attribution, Remote Control notifications
  and Rex's `SessionStart` hook;
- the same model, effort and status line as the VM, but Gruvbox whatever
  `just theme` says: its theme is a key in the tracked settings file.

## Change it

- **Settings** are the two `settings.json` files. Agent VMs cannot write
  either, so edit them on the Mac; the VM picks its file up at the next launch.
- **Model and effort** are `model` and the per-model `modelSettings` entry, in
  both files.
- **Claude's version in the VM** is a pin in `gondolin/.config/gondolin/pins.json`
  and an image rebuild ([Gondolin](../gondolin/README.md#change-it)).
- **The status line** is `claude/.claude/statusline.ts`, one copy for both.
- **Instructions:** `claude/.claude/CLAUDE.md` for both, `claude-vm.md` for what
  only applies in a VM.
- **Skills** are `claude/.claude/skills/<name>/SKILL.md`, one file each; Pi has
  them through the links in `pi/.pi/agent/skills/`. Keep
  `disable-model-invocation`: Pi's model, in a VM, cannot read a file on the Mac.

### Web sessions

Claude Code on the web complements the VM for phone, browser and unattended
work. Its environments at [claude.ai/code](https://claude.ai/code) inherit
nothing from the Mac, so each sets `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`,
`GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL` itself:

| Environment | Identity from |
| --- | --- |
| `hrmnjt-personal` | `git/.config/git/config.personal` |
| `hrmnjt-work` | `git/.config/git/config.work` |

Check `git var GIT_AUTHOR_IDENT` there instead of rewriting commits later.
