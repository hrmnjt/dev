# Agent VMs

## What it is

One Gondolin VM policy shared by Pi, Claude Code and Antigravity CLI (`agy`).
Nothing installs, logs in, rebuilds, deploys or changes GitHub settings alone.

- **Pi** keeps its UI, model connection and sign-in on the Mac; its file and
  `bash` tools (nested and codemode included) run in one VM per session.
  `!`/`!!` and clipboard attachments stay on the Mac.
- **Typed `claude` and `agy`** run in disposable session VMs as UID 1000 with
  permission prompts bypassed ([Claude](../claude/README.md)).
- Every VM boots the fingerprinted image under krun using `config.json`. Stow
  supplies `~/.config/gondolin/` and `agent-vm`, `claude`, `agy` and `gondolin`;
  `npm ci --prefix ~/.config/gondolin` installs the SDK and krun runner there.

## Use

```bash
pi                            # check the footer shows VM <id> before typing
claude                        # non-root, no approval prompts
agy                           # Antigravity CLI, non-root, no approval prompts
agent-vm preview 3000         # guest localhost:3000 on a Mac-only port (off, or blank to list; --vm ID)
agy login                     # VM-only Google OAuth, no workspace; agy logout clears it
/opt/homebrew/bin/agy         # Mac Antigravity CLI
gondolin list                 # running VMs; gondolin attach <id> opens a shell
```

- **Preview** stays off until toggled from the Mac with `agent-vm preview`
  (works for `claude`, `agy` and `pi`; loopback only, gated to that port).
- **State** is `~/.local/state/agent-vm/<primary-hash>/<agent>/home/`, shared by
  a project's worktrees and parallel sessions. Claude uses `home/claude-state/`,
  `agy` uses `home/.gemini/`, and Pi keeps sessions on the Mac
  ([Pi](../pi/README.md#sessions)). Everything else is gone on exit.
- **Packages:** guest system packages use `sudo apt-get`; Playwright and
  Chromium are pinned. A Mac `.venv` cannot run in Linux, so `uv` uses `.venv-vm`.
- **Size:** `config.json` sets memory, CPUs and disk. Claude and `agy` say when
  to change them, from `node /etc/agent-config/vm-report.ts` in the VM.

### Host credentials

In **Keychain Access → login keychain → New Password Item**, use your Mac short
username as account and the service below. Never put tokens in arguments, files
or exports.

| Service/item | Password value | Used for |
| --- | --- | --- |
| `dev.agent-vm.claude` | `sk-ant-oat01-…` from `claude setup-token` | `api.anthropic.com` only |
| `dev.agent-vm.claude-expires` | expiry `YYYY-MM-DD` | doctor warning, 30 days ahead |
| `dev.agent-vm.github` | `github_pat_…` fine-grained token | `github.com`, `api.github.com` only |

Every launch needs GitHub, and Claude its own; a missing item stops launch.
`claude setup-token` runs in a throwaway VM with no mounts or tokens: open its
URL on the Mac and store the token and expiry in Keychain. `agy` uses VM-only
Google OAuth in `~/.local/state/agent-vm/agy-auth/` via `agy login` (no
workspace mounted), seeded read-only into project homes on boot; Mac `~/.gemini`
is never mounted. Never run `claude login`, `gh auth login` or `agy login` in a
work VM. Scope the GitHub token to **Contents** and **Pull requests** write,
with a `main` ruleset requiring PRs and blocking force pushes/deletion.

## Boundaries and persistence

The one description of what a VM can reach; enforced on the Mac, not by prompts.

- **Mounted:** the worktree at its Mac path, and a linked worktree's common Git
  dir at its own. Launching from a subdirectory keeps that directory.
- **Never mounted:** Mac home, config and credential dirs (including `~/.gemini`).
  Launching from home, an ancestor or those dirs is refused.
- **Read-only:** every workspace `.pi`, `.claude` and `.gemini` tree, Git hooks,
  the launcher, tracked agent config and guest global Git config. Alias/hard-link
  writes and protected-parent moves are refused. `_models` and any checkout Pi,
  Claude or Gemini sign-in file are hidden. `agy` gets `agy-settings.json`
  (`--dangerously-skip-permissions`, sandbox off, usage indicators), its
  [theme](../THEMES.md), `CLAUDE.md`/`claude-vm.md` and tracked skills in
  `~/.gemini/config/`.
- **Git:** global config carries Mac settings without includes, identity,
  credential helpers or URL rewrites. Identity comes from `includeIf` for the
  primary repo ([Git](../git/README.md)); elsewhere commits are refused. Global
  ignores apply. GitHub SSH remotes become HTTPS; other SSH is unbridged.
- **Writable on purpose:** `.git/config`, worktree files and untracked `.env`
  files. An agent can set `core.hooksPath` for later host Git runs; in the main
  `dev` checkout most files are live Stow sources. Do not run unattended there.
- **Credentials:** Keychain values stay on the Mac; guests get placeholders
  swapped only for the hosts above. No SSH agent, host env or proxy is forwarded.
  A VM is told the Mac's core count and memory size and the launcher's commit.
- **Network:** public HTTP(S) is open under Gondolin's default policy. Private
  and Mac services are blocked except the clipboard proxy (Claude and `agy`):
  one random route returning the clipboard PNG. Copy nothing private while running.
- **User and disk:** agents are `agent` (UID 1000) with passwordless `sudo`;
  root in the VM gains nothing on the Mac. Root disk is discarded on exit.
- **Each boot** (`guest/boot.ts`) re-exports mounts, seeds `agy`'s auth and
  colour scheme, proves read-only paths refuse writes and trusts Gondolin's CA
  in Chromium's NSS db. Any failure stops launch with no fallback.

## Change it

- **Versions** live in `pins.json`. Changes to it, `Dockerfile` or baked scripts
  need `agent-vm build podman` (or `docker`). Launcher, `config.json`,
  `agy-settings.json`, `agy-themes/` and `guest/boot.ts` apply next launch.
- **Building** needs Node 24+, `lz4`, `e2fsprogs` and Docker or Podman. Images
  live in `~/.local/share/agent-vm/images/<fingerprint>/`; missing or stale ones
  stop launch, built ones are not rebuilt until deleted, and none is pruned.
- **Deploying:** quit running agents, then `just stowall` from the primary
  checkout. Stow links are live source.
- **Trying a branch without deploying** (for Pi, see [Pi](../pi/README.md#extensions)):

```bash
config="$PWD/gondolin/.config/gondolin" && npm ci --prefix "$config"
node "$config/cli.ts" build podman && AGENT_VM_CONFIG="$config" gondolin/.local/bin/claude
```

### Checks

`just check` and `just test` run with real providers, fake VMs and synthetic
tokens (`PI_TEST_SDK_ROOT` overrides the Pi SDK). On the Mac:

```bash
AGENT_VM_LIVE_TEST=1 node --test _tests/gondolin/live.test.ts
agent-vm doctor
```
