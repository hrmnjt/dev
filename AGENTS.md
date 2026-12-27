# Agent instructions

This is a personal macOS dotfiles repository. Before changing anything, read the
root `README.md` and the README for the relevant package. Keep this file focused
on instructions that add to those guides rather than repeating them.

## Execution environment

The target deployment uses Gondolin as the shared sandbox. Pi's interface and
provider/OAuth connection stay on the Mac; once its auto-discovered Gondolin
extension loads, its model filesystem/shell tools run only in the VM. Typed
`claude` and `agy` run Claude Code and Antigravity CLI in separate session VMs;
the Homebrew Mac CLIs keep their native sandbox settings. Pi's user `!`/`!!`
remain host commands. See `gondolin/README.md` and the agent package guides.

The complete worktree and linked common Git directory are mounted at the same
absolute paths. Use ordinary bash Git commands; identity is selected from the
primary repository, with no fallback. Host-backed `.pi`, `.claude`, `.gemini`, Git hooks,
VM launcher/config sources and guest global Git config are read-only. Never
bypass those protections; ask for a deliberate host edit when needed.
`.git/config` stays writable, with the documented host-hook/config execution risk.
Tokens are host Keychain values substituted for guest placeholders; no SSH agent
or arbitrary host environment is forwarded. The internet is open, but Mac/private
services are blocked except the narrow images-only clipboard bridge.

Homebrew, Stow, live npm installs, image builds, Keychain, GitHub rulesets,
launchd, VPN and local-model services remain deliberate user steps. Never route
blocked writes through host services. Claude cloud sessions remain separate;
see `claude/README.md` for web Git identity.

## Git workflow

Use Conventional Commits-style names when asked to create branches or commits:

- Branch: `<type>/<scope>/<short-kebab-description>`
- Commit: `<type>(<scope>): <short imperative summary>`

The scope is the package: `pi`, `gondolin`, `rex`, `nvim`, `zsh` and so on, or
`theme` for the theme switch. Use `meta` only when a change spans packages. For
example, `docs/pi/update-readme` and `docs(pi): update setup notes`.

Do not add a fallback Git identity. Identity selection must remain fail-closed,
and linked worktrees must inherit the identity of their primary repository.

## Rules for every change

This repository grew by addition. Prefer the change that removes something.

- **Two tiers.** Config packages (`aerospace`, `gh`, `ghostty`, `git`, `glow`,
  `lazygit`, `nvim`, `podman`, `starship`, `wallpapers`, `zed`, `zsh`) are
  declarative: no tests, and a guide of at most 25 lines. Tools (`gondolin`
  with `claude`, `pi`, `rex`, `llama`, `ivanti`, `_scripts`) are software:
  tests for safety, and one guide of at most 120 lines. A guide over its
  budget shrinks when touched and never grows.
- **One home per fact.** State a fact in one file and link to it from the
  others. Before describing the VM boundary, a palette, the theme selection or
  the Git identity rules, find where it already lives.
- **Guides describe the present.** No status, history, migration steps, trial
  results or test logs. Those belong in the pull request.
- **Tests guard harm.** Add a test only for data loss or the security
  boundary. Never assert colours, message text or config values. Tests live
  in `_tests/` and run from `just test`, which must pass inside the VM.
- **Two languages.** New logic is TypeScript, which Node 24 runs directly, or
  Lua where Neovim or Rex requires it. zsh is for the rc files only. Add no
  shell scripts and no embedded Python. Existing shell scripts may be fixed or
  shrunk, not extended; they are being ported. `just fmt` formats both
  languages, and `just check` fails on unformatted code and on TypeScript
  type errors.
- **Replace, do not layer.** A change that supersedes something deletes it in
  the same pull request, with its guide text, checks and tests. Host clean-up
  steps go in the pull request description. Experiments stay on a branch until
  adopted.

## Changelog

`CHANGELOG.md` records workflow changes worth remembering: something about how
the machine is used is different. Add one line for such a change. Fixes,
refactors, pin bumps, tests and guide edits get no entry.

## Pi development

Before modifying Pi extensions, themes, skills, prompts, keybindings, models,
SDK integrations, or TUI components, read the relevant installed Pi documentation
completely, follow its cross-references, and inspect applicable installed examples.
Inside the VM, installed Pi docs/examples are mounted at `/pi/docs` and
`/pi/examples`; `/gondolin` reports the active VM/workspace. Host SDK paths vary
with the Pi installation; use the actual harness paths when developing.

Design Pi changes toward these goals:

- Keep the configuration small, focused, terminal-native, and self-contained.
- Prefer official Pi APIs and focused extensions over parallel frameworks or
  external services.
- Keep model-facing filesystem/shell tools inside Gondolin, including nested
  and codemode calls. Once loaded, the extension must never fall back to host
  execution. Pi has no launcher, so if the extension is missing or fails to
  load, Pi starts with Mac tools; the user's footer check for `VM <id>` is the
  accepted safeguard, so keep that status set only once the VM is ready. Avoid
  new host-side escape hatches; any exception must be narrow, explicit and
  user-approved.
- Track intentional configuration while keeping mutable runtime state
  Git-ignored.
- Preserve host-shell separation, same-path worktree/common-Git mounts,
  fail-closed identity and normal guest Git/network operations. Do not add
  offline mode or read-only repository Git config. Protect host-executable
  agent configuration, Git hooks and global guest Git config at the provider
  boundary, not with model instructions alone. Keep the main checkout's live
  Stow effects explicit; protected Pi-source edits require a user host step.
- Use `ctx.shutdown()` for exit; never call `process.exit()`.
- Prefer imports from `@earendil-works/pi-coding-agent` and
  `@earendil-works/pi-tui` for new code.
- Ask the user to test interactive commands and TUI behavior that cannot be
  validated in the development sandbox.
