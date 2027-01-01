# sudo make me a sandwich!

## What is in this repo?

- Ingredients...
- ...prepared the way I like it...
- ...so that, I handcraft my sandwich...
- ...quickly, even in a new kitchen

It also reminds me how I like my sandwich, coz sometimes I forget.

Borrowed from [XKCD 149](https://xkcd.com/149/), BTW.

## What is this not?

- stuff that might not suit your workflow!
- might not work for anything other than macosx as of now.

## for future Harman

### Complete the macOS first-run tasks

```bash
# 1. Sign in to iCloud.
# 2. Install all available updates from System Settings → General → Software Update.
# 3. Set the Mac hostname, replacing xxx when needed:
sudo scutil --set ComputerName "Ghost XXX"
sudo scutil --set LocalHostName "ghost-xxx"
sudo scutil --set HostName "ghost-xxx"

# 4. Install Homebrew from https://brew.sh/ and make it available in this shell
eval "$(/opt/homebrew/bin/brew shellenv)"

# 5. Install tools to bootstrap the repo
brew install just stow

# 6. Clone the repository and create its Git-ignored model cache
mkdir -p ~/code/github.com/hrmnjt
git clone https://github.com/hrmnjt/dev.git ~/code/github.com/hrmnjt/dev
cd ~/code/github.com/hrmnjt/dev
mkdir -p _models

# 7. Install everything tracked in Brewfile
brew bundle install

# 8. Deploy the dotfiles
just stowall

# 9. Install and configure Pi
# 9.1. Install Pi: https://pi.dev/docs/latest/quickstart#install
# Pi's installer owns the pi command; Stow deploys the Gondolin extension.
# 9.2. Initialize Pi's intentional settings
if [[ ! -f ~/.pi/agent/settings.json ]]; then
  cp ~/.pi/agent/settings.template.json ~/.pi/agent/settings.json
fi
# 9.3. Shared Gondolin runtime for Pi tools, Claude Code and Antigravity CLI
npm ci --prefix ~/.config/gondolin
# The image needs a running Docker or Podman engine; Apple's container cannot
# build it. Create a Podman machine only now, after step 8, so that it shares no
# Mac folders: podman machine init && podman machine start
agent-vm build podman  # or: agent-vm build docker
# Restart the login shell, then continue with step 10
exec zsh -l

# 10. Configure Git and GitHub SSH
mkdir -p ~/code/work/doh
./_scripts/sshsetup.ts
# Add the copied public key at https://github.com/settings/keys
ssh -T git@github.com
# After SSH authentication succeeds, update this checkout:
git remote set-url origin git@github.com:hrmnjt/dev.git
# 10.1. Authenticate the GitHub CLI over SSH; it reuses the key above
gh auth login
gh auth status
# 10.2. Configure guest credentials through Mac Keychain Access; see gondolin/README.md.
# This setup command runs in a throwaway VM with nothing mounted:
claude setup-token
# For Antigravity CLI, sign in once in a throwaway VM with no workspace mounted:
agy login
# Store its token/expiry and a scoped GitHub fine-grained token
# in the documented Keychain entries; never log in inside a work VM.
# Apply the main-branch rules; see "Changing the main-branch rules" below.
agent-vm doctor
# 10.3. Claude cloud execution remains complementary; see claude/README.md.
# The Mac Claude Code CLI keeps its own settings; see claude/README.md#mac-cli.

# 11. Complete required app permissions
# 11.1. Grant AeroSpace Accessibility permission; see the aerospace/README.md
# 11.2. Grant Ghostty or the active terminal Accessibility and Automation
# permissions when using the Ivanti VPN commands; see the ivanti/README.md
# 11.3. Sign in to required browser, email, messaging, and work applications

# 12. Theme: Gruvbox by default; `just theme nord` switches (see THEMES.md).
# This also creates Zed's settings from the tracked template.
just theme gruvbox

# 12.1. Review and apply intentional behavioral defaults
./_scripts/macos-defaults.ts preview
./_scripts/macos-defaults.ts apply
# 12.2. Open Hex once and grant it Microphone and Accessibility, then review
# and apply its tracked settings and vocabulary
./_scripts/hex-settings.ts preview
./_scripts/hex-settings.ts apply

# 13. Local models
# 13.1. Deploy the llama.cpp package based on llama/README.md
llm start
# 13.2. In Pi: /login llama.cpp once, /llama to download, load or unload a
# model, then /model to select it

# 14. Enable optional integrations
# 14.1. Pi/Claude status reaches Rex natively; no host command hooks are needed.
# 14.2. Brave: Bitwarden, Readwise Highlighter and Dark Reader extensions, and
# the Gruvbox Slate theme.
# 14.3. Bitwarden desktop: sign in, then enable Settings → Security → Unlock
# with Touch ID, and optionally Ask for Touch ID on app start. Keep the Brave
# extension; use Apple Passwords when a master password is needed.
```

### Packages

A top-level `<name>/` is a Stow package, linked into `$HOME` by `just stowall`.
A `_<name>/` stays in the repository (`_scripts/`, `_tests/`, `_models/`); the
`[!_]*/` glob in `Justfile` enforces this, so prefix new local directories with
`_`. Small packages have no guide: what is not obvious is a comment in the
config itself.

| Package | What it sets up | Read |
|---|---|---|
| `aerospace` | Tiling, an app per workspace, window borders | [guide](aerospace/README.md) |
| `claude` | Claude Code in the agent VM, and the Mac CLI's settings | [guide](claude/README.md) |
| `gh` | GitHub CLI preferences; the login is never tracked | `gh/.config/gh/config.yml` |
| `ghostty` | The terminal: font, padding, cursor shader, theme overlay | `ghostty/.config/ghostty/config` |
| `git` | Git settings with the identity chosen by path | [guide](git/README.md) |
| `glow` | Markdown rendering styles for both themes | `glow/.config/glow/glow.yml` |
| `gondolin` | The VM that Pi's tools, Claude Code and Antigravity CLI run in | [guide](gondolin/README.md) |
| `ivanti` | The VPN from the terminal: `vc`, `vd`, `vs`, `vr`, `vst` | [guide](ivanti/README.md) |
| `lazygit` | Lazygit colours for both themes | `lazygit/.config/lazygit/config.yml` |
| `llama` | Local models: the llama.cpp router and `llm` | [guide](llama/README.md) |
| `nvim` | Neovim on LazyVim | [guide](nvim/README.md) |
| `pi` | Pi's extensions, themes and settings template | [guide](pi/README.md) |
| `podman` | Podman machines that share no Mac folders | `podman/.config/containers/containers.conf` |
| `rex` | Rex worktree actions, resume rules and appearance | [guide](rex/README.md) |
| `starship` | The two-line prompt, with a palette per theme | `starship/.config/starship.toml` |
| `wallpapers` | One wallpaper per theme | [Themes](THEMES.md) |
| `zed` | The template Zed's settings start from | `zed/.config/zed/settings.template.json` |
| `zsh` | Shell environment, aliases and the theme variables | [guide](zsh/README.md) |

[Themes](THEMES.md) covers both palettes, the switch and what each app does.
[CHANGELOG.md](CHANGELOG.md) records the workflow changes worth remembering.

### frequently performed operations

#### Checking repository and host health

```bash
just check             # formatting, types and syntax of the tracked files
just fmt               # format TypeScript, JavaScript, JSON and Lua in place
just test              # every test suite
just doctor            # inspect the deployed Mac setup
just doctor --verbose  # include commands and captured output
```

Only `just fmt` changes tracked files. The first run of `check`, `fmt` or
`test` installs what they need into the Git-ignored `_tests/.deps/`; run
`just deps` again after a pin bump. All three run in the agent VM and in CI as
well as on the Mac. The doctor is for the Mac only and boots no VM; see
[VM checks](gondolin/README.md#checks) for the opt-in live VM test.

#### Changing the main-branch rules

`main` requires up-to-date pull requests that pass `check (ubuntu-24.04)`
(with `macos-latest` non-blocking), merged by rebase with linear history. Force
pushes and deletion are blocked, and nobody is exempt. Under Settings → General
→ Pull Requests, rebase merging is used, with **Always suggest updating pull
request branches**, **Allow auto-merge**, and **Automatically delete head
branches** turned on.

The rules are `.github/rulesets/main.json`. GitHub does not read that file: after
a change to it merges, apply it from the Mac, which agent VMs cannot do:

```bash
id=$(gh api repos/hrmnjt/dev/rulesets --jq '.[] | select(.name == "no-direct-push-to-main").id')
gh api --method PUT "repos/hrmnjt/dev/rulesets/$id" --input .github/rulesets/main.json
gh api --method PATCH repos/hrmnjt/dev \
  -F allow_rebase_merge=true \
  -F allow_merge_commit=false \
  -F allow_squash_merge=false \
  -F allow_update_branch=true \
  -F allow_auto_merge=true \
  -F delete_branch_on_merge=true
```

#### Managing macOS defaults

```bash
./_scripts/macos-defaults.ts preview    # what would change
./_scripts/macos-defaults.ts apply      # back up, then write only those keys
./_scripts/macos-defaults.ts backups
./_scripts/macos-defaults.ts restore latest   # or: restore <backup-directory>
```

Backups live under `~/.local/state/hrmnjt-dev/macos-defaults/` and record
whether each key existed, so a restore can remove an override that was absent
before. A restore first backs up the current state. Nothing restarts Dock or
Finder; log out and back in when a setting needs it.

#### Managing Hex settings

```bash
./_scripts/hex-settings.ts preview    # what differs from the tracked tables
./_scripts/hex-settings.ts apply      # write those settings, add the vocabulary
```

Hex keeps its settings and vocabulary in its own data folder, so the tables in
the script are the tracked copy; Hex must be running. Change a setting in its
row, or `preview` reports it as a difference. Retention is chosen in Hex and
refused here, because lowering it deletes history and recordings. `apply` also
copies `_scripts/hex.config.ts`, Hex's text transforms, into `~/.config/hex`.

#### Switching themes

```bash
just theme          # print the selected theme
just theme nord     # or: just theme gruvbox, the default
```

Then reload Ghostty with Cmd+Shift+, and run **Apply Appearance Preferences**
in Rex's command palette. Open shells, Zed and new Neovim, `claude` and `agy`
sessions follow on their own; Pi switches in its settings.

#### Managing packages

Use Homebrew directly; the Justfile has no wrappers around standard commands:

```bash
brew install <package>       # then add it to Brewfile with a descriptive comment
brew bundle check            # verify every tracked package is installed
brew bundle cleanup          # preview installed packages absent from Brewfile
brew bundle cleanup --force  # remove them only after reviewing the preview
```
