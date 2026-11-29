# Claude Code in Gondolin

Typed `claude` starts Claude Code pinned **inside the guest image**. See
[shared setup and branch trials](../gondolin/README.md). The Homebrew Mac CLI and
desktop app stay installed with their own settings; see [Mac CLI](#mac-cli).

## Configuration

Stow deploys `claude/.config/agent-vm/claude/` to
`~/.config/agent-vm/claude/`. Bypass settings never reach the host's `~/.claude`,
so the Mac CLI cannot inherit this VM policy.

The shared launcher copies only tracked settings, instructions, the status line
script and theme bytes into a read-only guest provider. The script is the Mac's
`claude/.claude/statusline.ts`; the instructions are its `CLAUDE.md` followed by
the VM-only lines in `gondolin/.config/gondolin/claude-vm.md`. No Mac Claude
credentials, plugins, hooks, sessions or configuration directory are mounted.

- Runs as UID 1000 with `--dangerously-skip-permissions`.
- Permission mode `bypassPermissions`; nested Claude Bash sandboxing is off
  because Gondolin is the boundary.
- Opus and the saved `claude-opus-5-5/xhigh` preference are retained.
- Status line: `model | effort | folder | branch | ctx N%`, run by the guest's Node.
- The theme follows `just theme` at launch ([Themes](../THEMES.md)): the tracked
  settings name Gruvbox Dark Hard, and the launcher serves `custom:nord` instead
  when Nord is selected. Managed settings fix it, so `/theme` can't change it;
  restart `claude` after a switch.
- No Claude Git attribution. Remote Control and its push
  notifications need a full-scope `/login` token; `setup-token` tokens are
  inference-only, so they are not configured. Use Claude Code on the web instead.
- First-run onboarding and the bypass-mode confirmation are skipped. Claude's
  folder-trust dialog still appears once per new worktree path.
- Claude's built-in `--worktree` writes under `.claude/worktrees/`, which is
  read-only in the VM; create worktrees with the Rex shortcuts instead.
- Auto-updates disabled; upgrades mean pin bumps, an image rebuild and a host check.
- No host command hooks. Native OSC 7501 goes directly through the
  PTY to Rex; no host RPC/socket access is given to the guest.
- Global settings, instructions and themes are read-only, and so are workspace
  `.claude` trees. History and memory live in `claude-state`; see [Use](#use).

## Use

```bash
claude
claude --resume
claude --preview 3000
claude setup-token
```

`setup-token` is the one explicit exception for credential setup: a throwaway VM
with no host mounts or supplied tokens, not a login in the work VM. Open its URL on
the Mac yourself; put the resulting token and actual expiry into Keychain Access
as described in the shared guide. Never run `claude login` in a work VM.

Inside a session, edits, commits, branch pushes and PR creation operate on the
live worktree. GitHub uses the scoped placeholder token and HTTPS, with no SSH
agent. The user reviews and merges under an enforced main-branch ruleset.
`Ctrl+V` uses the images-only host proxy; Playwright/Chromium and opt-in ingress
are provided by the shared image.

Sessions and memory live in
`~/.local/state/agent-vm/<project key>/claude/home/claude-state`, shared by the
project's worktrees; `claude --resume` lists only those. A Mac CLI session
resumes on the Mac with `/opt/homebrew/bin/claude
--resume`. To continue one in the VM, copy it from its worktree; the worktree path,
and so Claude's project folder name, is the same in the VM. Try one session first;
the Mac copy is left unchanged:

```bash
enc=$(printf %s "$PWD" | sed 's/[^A-Za-z0-9]/-/g')
ls -t ~/.claude/projects/$enc/*.jsonl | head
key=$(printf %s "$(realpath "$(git rev-parse --path-format=absolute --git-common-dir)")" | shasum -a 256 | cut -c1-24)
dest=~/.local/state/agent-vm/$key/claude/home/claude-state/projects/$enc
mkdir -p "$dest" && cp ~/.claude/projects/$enc/<id>.jsonl "$dest"/
claude --resume <id>
```

The VM has no Mac MCP servers, plugins or hooks, files outside the worktree, or
Mac-built binaries such as `.venv`.

## Mac CLI

Homebrew still installs the Mac CLI (`claude-code`) and the desktop app
(`claude`). Stow deploys `claude/.claude/` to `~/.claude/` for that CLI; the VM
gets only the two files above. Typed `claude` runs the VM, so use the path:

```bash
/opt/homebrew/bin/claude
/opt/homebrew/bin/claude doctor
```

- Opus, with saved `xhigh` effort for `claude-opus-5-5`, and the VM's status line.
- Auto permission mode by default (`permissions.defaultMode: "auto"`), using
  Claude Code's classifier for approval decisions rather than bypassing checks.
- Native Gruvbox Dark Hard, even after `just theme nord`; Ghostty owns the
  terminal background. Its theme is a key in the tracked `settings.json`, so a
  switch would write through the Stow link; the Nord theme stays VM-only.
- Host personal/work Git identity with `user.useConfigOnly`, no attribution,
  Remote Control mobile notifications and Rex's `SessionStart` hook.
- Outside-read blocking and mandatory Bash sandboxing, without exclusions or
  unsandboxed retries. Hooks/plugins/MCP are outside the Bash sandbox.

## Web sessions

Claude Code on the web remains a complement for phone, browser and unattended
work. Configure reusable account-scoped environments at
[claude.ai/code](https://claude.ai/code), independently of this VM:

| Environment | Identity source |
| --- | --- |
| `hrmnjt-personal` | `git/.config/git/config.personal` |
| `hrmnjt-work` | `git/.config/git/config.work` |

Set `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and
`GIT_COMMITTER_EMAIL` explicitly there. Web environments do not inherit Mac
path-based identity or local VM settings/themes. Provide personal instructions in
the environment setup when needed; use the repository's shared `AGENTS.md`.
Check `git var GIT_AUTHOR_IDENT`/`GIT_COMMITTER_IDENT` rather than rewriting old
commits. An explicit branch name follows this repo's Conventional Commit-style
branch naming; names are not enforcement.

References: [devcontainer](https://code.claude.com/docs/en/devcontainer),
[settings](https://code.claude.com/docs/en/settings),
[terminal config](https://code.claude.com/docs/en/terminal-config),
[cloud environments](https://code.claude.com/docs/en/cloud-environments).
