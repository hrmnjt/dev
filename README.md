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

The Gondolin migration is currently a **candidate**, not host-accepted. Use the
[branch trial and acceptance guide](gondolin/README.md) before merging/deploying;
Stow links in the primary checkout are live source. The steps below describe
the target setup, not host operations already performed.

```bash
# 1. Sign in to iCloud.

# 2. Install all available updates from System Settings → General → Software Update.

# 3. Set the Mac hostname, replacing xxx when needed:
sudo scutil --set ComputerName "Ghost XXX"
sudo scutil --set LocalHostName "ghost-xxx"
sudo scutil --set HostName "ghost-xxx"

# 4. Install Homebrew and the bootstrap tools
# Install Homebrew from https://brew.sh/

# Make it available in the current shell
eval "$(/opt/homebrew/bin/brew shellenv)"

# 5. Install tools to bootstrap the repo
brew install just stow

# 6. Clone the repository
mkdir -p ~/code/github.com/hrmnjt
git clone https://github.com/hrmnjt/dev.git ~/code/github.com/hrmnjt/dev
cd ~/code/github.com/hrmnjt/dev

# Create the repository-local, Git-ignored model cache
mkdir -p _models

# 7. Install everything tracked in Brewfile
brew bundle install

# 8. Deploy the dotfiles
# For migration, inspect retired links and existing agent files first; see pi/README.md
just stowall

# 9. Install and configure Pi
# 9.1. Install Pi: https://pi.dev/docs/latest/quickstart#install
# Pi's installer owns the pi command; Stow deploys the Gondolin extension.
# 9.2. Reconcile Pi package metadata and remove retired backend dependencies
npm install --prefix ~/.pi/agent
# 9.3. Initialize Pi's intentional settings
if [[ ! -f ~/.pi/agent/settings.json ]]; then
  cp ~/.pi/agent/settings.template.json ~/.pi/agent/settings.json
fi
# 9.4. Shared Gondolin runtime for Pi tools and Claude Code
npm ci --prefix ~/.config/gondolin
# Start a Docker or Podman engine first; Apple's container cannot build this image.
agent-vm build podman  # or: agent-vm build docker
# See gondolin/README.md for acceptance and pi/README.md for safe migration.
# Restart the login shell, then continue with step 10
exec zsh -l

# 10. Configure Git and GitHub SSH
mkdir -p ~/code/work/doh
./_scripts/sshsetup.sh
# Add the copied public key at https://github.com/settings/keys
ssh -T git@github.com
# After SSH authentication succeeds, update this checkout:
git remote set-url origin git@github.com:hrmnjt/dev.git

# 10.1. Authenticate the GitHub CLI over SSH; see gh/README.md
gh auth login

# 10.2. Configure guest credentials through Mac Keychain Access; see gondolin/README.md.
# This setup command runs in a throwaway VM with nothing mounted:
claude setup-token
# Store its token/expiry and a scoped GitHub fine-grained token
# in the documented Keychain entries; never log in inside a work VM.
# Configure/verify main-branch GitHub rulesets yourself, including private-repo support.
agent-vm doctor
# 10.3. Claude cloud execution remains complementary; see claude/README.md.
# The Mac Claude Code CLI keeps its own settings; see claude/README.md#mac-cli.

# 11. Complete required app permissions
# 11.1. Grant AeroSpace Accessibility permission; see the aerospace/README.md
# 11.2. Grant Ghostty or the active terminal Accessibility and Automation
# permissions when using the Ivanti VPN commands; see the ivanti/README.md
# 11.3. Sign in to required browser, email, messaging, and work applications

# 12. Theme: Gruvbox by default; `just theme nord` switches (see NORD.md)
just theme gruvbox

# 12.1. Review and apply intentional behavioral defaults
./_scripts/macos-defaults.sh preview
./_scripts/macos-defaults.sh apply

# 13. Local models
# 13.1. Deploy the llama.cpp package based on llama/README.md
llm start
# 13.2. On first use in Pi, run /login llama.cpp
# 13.3. Use /llama to download or load a model, then select it with /model

# 14. Enable optional integrations
# 14.1. Pi/Claude status reaches Rex natively; no host command hooks are needed.
# 14.2. Brave configuration
# - Brave extensions: Bitwarden, Readwise Highlighter, and Dark Reader.
# - Install the Gruvbox Slate Brave theme.
# 14.3. Bitwarden desktop
# - Sign in, then enable Settings → Security → Unlock with Touch ID.
# - Optionally enable Ask for Touch ID on app start.
# - Keep the Brave extension; use Apple Passwords when a master password is needed.
```

#### Setup references

- [Gruvbox Dark Hard palette and application map](GRUVBOX.md)
- [Nord palette and theme switch](NORD.md)
- [AeroSpace](aerospace/README.md)
- [Ghostty](ghostty/README.md)
- [Glow](glow/README.md)
- [Shared Gondolin agent VMs](gondolin/README.md)
- [Claude Code (VM and web sessions)](claude/README.md)
- [Gh](gh/README.md)
- [Git](git/README.md)
- [Ivanti VPN](ivanti/README.md)
- [Lazygit](lazygit/README.md)
- [Local llama.cpp inference](llama/README.md)
- [Neovim](nvim/README.md)
- [Pi agent package](pi/README.md)
- [Podman](podman/README.md)
- [Rex configuration](rex/README.md)
- [Starship](starship/README.md)
- [Wallpapers](wallpapers/README.md)
- [Zed](zed/README.md)
- [Zsh](zsh/README.md)

### frequently performed operations

#### Checking repository and host health

All doctor modes are non-mutating:

```bash
just doctor --only-check  # portable repository checks
just doctor               # also inspect the deployed Mac setup
just doctor --verbose     # include commands and captured integration output
```

Repository checks cover shell syntax, JSON/TOML, Git/Just configuration,
whitespace/conflict markers and fail-closed Git identity. Missing tools produce
warnings. Host checks also inspect packages, Stow links, Pi/Gondolin setup,
Keychain expiry and app integrations; they do not boot a VM, prove isolation or
test a push/PR. Add `--verbose` to either mode for diagnostics.

Run focused script regressions separately; doctor does not run them:

```bash
./_scripts/tests/doctor-stow.sh
./_scripts/tests/doctor-repository.sh
./_scripts/tests/sshsetup.sh
./_scripts/tests/rex-worktrees.sh
./_scripts/tests/theme.sh
```

These use disposable fixtures rather than changing your real home or sessions.
See [VM/Pi tests and host acceptance](gondolin/README.md#checks-and-remaining-acceptance)
for SDK/dependency setup and the opt-in live VM test, and
[Rex checks](rex/README.md#checks) for its server requirement and interactive checks.

#### Managing macOS defaults

Preview the tracked behavioral defaults before changing the host:

```bash
./_scripts/macos-defaults.sh preview
```

`apply` creates a timestamped backup of every managed key that would change,
then writes only those changes. Backups live under
`~/.local/state/hrmnjt-dev/macos-defaults/` and record whether each key existed,
so restoration can either write its previous typed value or remove an override
that was previously absent.

```bash
./_scripts/macos-defaults.sh apply
./_scripts/macos-defaults.sh backups
./_scripts/macos-defaults.sh restore latest
./_scripts/macos-defaults.sh restore <backup-directory>
```

A restore first captures the current state as another backup. The script does
not restart Dock or Finder, move existing screenshots, or apply settings
silently; log out and back in after applying or restoring when necessary.

#### Switching themes

Gruvbox Dark Hard is the default and Nord the alternative:

```bash
just theme          # print the selected theme
just theme nord     # or: just theme gruvbox
```

Then reload Ghostty with Cmd+Shift+, and run **Apply Appearance Preferences**
in Rex's command palette; open shells and new Neovim and `claude` sessions
follow on their own, and Pi switches in its settings. See [Nord](NORD.md) for
what each app does.

#### Managing packages

Use Homebrew's native commands directly; the Justfile deliberately avoids thin
wrappers around standard CLI operations:

```bash
brew install <package>       # then add it to Brewfile with a descriptive comment
brew bundle check            # verify every tracked package is installed
brew bundle cleanup          # preview installed packages absent from Brewfile
brew bundle cleanup --force  # remove them only after reviewing the preview
```

#### Local models

Run `llm start` in a host terminal. In Pi, use `/login llama.cpp` once,
`/llama` to download/load/unload models, then `/model` to select a loaded ID.
See the [llama.cpp guide](llama/README.md) for authentication, storage and
service diagnostics.

#### Add a top-level package or repository-local directory

Top-level names determine whether `just stowall` deploys a directory:

| Form | Meaning |
|---|---|
| `<name>/` | Stow package whose contents are symlinked into `$HOME` |
| `_<name>/` | Repository-local data or helpers that must not be Stowed |

The `[!_]*/` glob in `Justfile` enforces this convention. For example,
`llama/` is deployed, while `_scripts/` and `_models/` remain in the repository.
Prefix new repository-local top-level directories with `_`.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).
