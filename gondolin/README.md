# Agent VMs

## What it is

One Gondolin VM policy shared by Pi and Claude Code. Nothing installs, logs in,
rebuilds, deploys or changes GitHub settings on its own.

- **Pi** keeps its interface, model connection and sign-in on the Mac. Its file
  and `bash` tools, nested and codemode calls included, run in one VM per Pi
  session. `!`/`!!` and clipboard attachments stay on the Mac.
- **Typed `claude`** is the VM launcher: one disposable VM per launch, Claude as
  UID 1000 with permission prompts bypassed ([Claude](../claude/README.md)).
- Every VM boots the fingerprinted image under krun with the CPUs, memory, disk
  and timezone in `config.json`. Stow supplies `~/.config/gondolin/` and the
  `agent-vm`, `claude` and `gondolin` commands; `npm ci --prefix
  ~/.config/gondolin` installs the SDK, daemon and krun runner there, never stowed.

## Use

```bash
pi                            # check the footer shows VM <id> before typing
claude                        # non-root, no approval prompts
claude --preview 3000 -- -c   # guest localhost:3000 on a Mac-only port; -- before agent flags
gondolin list                 # running VMs; gondolin attach <id> opens a shell in one
```

- **Preview** listens on the Mac's loopback, on a port chosen at launch and shown
  on Claude's status line. It cannot be added to a running session.
- **State** is `~/.local/state/agent-vm/<primary-hash>/<agent>/home/`, the guest
  home, shared by a project's worktrees and parallel sessions. Claude's history
  and memory are in `home/claude-state/`; Pi's sessions stay on the Mac
  ([Pi](../pi/README.md#sessions)). Everything else in the VM is gone on exit.
- **Packages:** guest system packages install with `sudo apt-get`; the image
  pins Playwright and Chromium. A Mac-built `.venv` cannot run in the VM, so `uv`
  uses `.venv-vm` beside it; pass `--python .venv-vm` to `uv pip`.

### Host credentials

In **Keychain Access → login keychain → New Password Item**, the account is your
Mac short username and the item name is the service below. Never put a token in
shell arguments, repository files, guest files or environment exports.

| Service/item | Password value | Used for |
| --- | --- | --- |
| `dev.agent-vm.claude` | `sk-ant-oat01-…` from `claude setup-token` | `api.anthropic.com` only |
| `dev.agent-vm.claude-expires` | token expiry as `YYYY-MM-DD` | doctor warning, 30 days ahead |
| `dev.agent-vm.github` | `github_pat_…` fine-grained token | `github.com`, `api.github.com` only |

Every launch needs the GitHub item, and Claude its own; a missing one stops
launch by name. `claude setup-token` runs in a throwaway VM with no mounts or
credentials: open its URL on the Mac and put the token and its expiry into
Keychain. Never run `claude login` or `gh auth login` in a work VM. Give the
GitHub token **Contents** and **Pull requests** write on chosen repositories, and
keep a ruleset on `main` that requires PRs and blocks deletion and force pushes,
with no admin bypass.

## Boundaries and persistence

The one description of what a VM can reach; other guides link here. The Mac
side enforces all of it, not the agent's instructions.

- **Mounted:** the whole worktree at its Mac path, and a linked worktree's common
  Git directory at its own. Launching from a subdirectory keeps that directory.
- **Never mounted:** the Mac home and its config and credential directories.
  Launching from the home, an ancestor or one of those directories is refused.
- **Read-only:** every `.pi` and `.claude` tree, Git hooks, the launcher and the
  tracked agent configuration, and the guest's global Git config. Writes through
  aliases or hard links and moves of a protected parent are refused. `_models`
  and any Pi or Claude sign-in file inside the checkout are hidden.
- **Git:** the global config is the Mac's settings without its includes,
  identity, credential helpers or URL rewrites. The identity is the one its
  `includeIf` rules select for the primary repository ([Git](../git/README.md));
  elsewhere there is none and commits are refused. The Mac's global ignore file
  applies. GitHub SSH remotes become HTTPS; other SSH hosts are not bridged.
- **Writable on purpose:** `.git/config` and ordinary worktree files; untracked
  `.env` files are readable too. An agent can point `core.hooksPath` at code that
  host Git later runs, and in the main `dev` checkout most files are live Stow
  sources. Review feature branches; do not run unattended there.
- **Credentials:** the Mac reads Keychain at launch and gives the guest
  placeholders, swapped for the real token only on requests to the hosts in the
  table. No SSH agent, host environment, provider key or proxy is forwarded.
- **Network:** public HTTP(S) is open under Gondolin's default policy. Private
  addresses and Mac services are blocked, except Claude's clipboard proxy: one
  random route that returns the clipboard's image as PNG. An agent can read that
  image while its session runs, so copy nothing private then.
- **User and disk:** agents are `agent` (UID 1000) with passwordless `sudo`; root
  in the VM gains nothing on the Mac. The root disk is discarded on exit.
- **Each boot** (`guest/boot.ts`) re-exports the mounts to the agent, proves that
  the read-only paths refuse a write, and trusts Gondolin's HTTPS interception CA
  in the agent's browser database. A failure stops the launch and names the
  stage; nothing falls back to the Mac.

## Change it

- **Versions** are pinned in `pins.json`. A change to it, the `Dockerfile` or a
  script baked into the image needs `agent-vm build podman` (or `docker`); the
  launcher, `config.json` and `guest/boot.ts` take effect at the next launch.
- **Building** needs Node 24+, `lz4`, `e2fsprogs` and Docker or Podman. Images
  live in `~/.local/share/agent-vm/images/<fingerprint>/`; a missing or stale one
  stops launch. Old images are not deleted for you.
- **Deploying:** quit running agents, then `just stowall` from the primary
  checkout. Stow links are live source, not copies.
- **Trying a branch without deploying**, in a host terminal in its worktree (for
  Pi, continue in the [Pi guide](../pi/README.md#extensions)):

```bash
config="$PWD/gondolin/.config/gondolin" && npm ci --prefix "$config"
node "$config/cli.ts" build podman && AGENT_VM_CONFIG="$config" gondolin/.local/bin/claude
```

### Checks

`just check` and `just test` cover the launcher with real providers, fake VMs
and synthetic tokens; `PI_TEST_SDK_ROOT` overrides the Pi SDK they install. They
cannot prove isolation or a real boot, so on the Mac, in a host terminal:

```bash
AGENT_VM_LIVE_TEST=1 node --test _tests/gondolin/live.test.ts
agent-vm doctor
```
