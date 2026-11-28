# Dotfiles management with GNU stow. See README.md for full documentation.

# --- Diagnostics ---

# Validate tracked configuration, then inspect the host installation unless
# --only-check is passed. Use --verbose for command output and diagnostics. This
# command never repairs or changes the setup.
[arg("only_check", long="only-check", value="true")]
[arg("verbose", long="verbose", short="v", value="true")]
@doctor only_check="false" verbose="false":
    DOCTOR_ONLY_CHECK="{{only_check}}" DOCTOR_VERBOSE="{{verbose}}" /bin/sh ./_scripts/doctor.sh

# --- Checks ---

# Lint the tracked files with the doctor's repository checks. Changes nothing.
check:
    @/bin/sh ./_scripts/doctor.sh --only-check

# The launcher's exact Gondolin SDK and a Pi SDK matching the installed Pi go
# into the Git-ignored _tests/.deps, never into the launcher's own directory.
# Install what the tests import.
test-deps:
    mkdir -p _tests/.deps/gondolin
    cp gondolin/.config/gondolin/package.json gondolin/.config/gondolin/package-lock.json _tests/.deps/gondolin/
    npm ci --prefix _tests/.deps/gondolin
    npm install --ignore-scripts --no-save --prefix _tests/.deps/pi "@earendil-works/pi-coding-agent@$(~/.pi/agent/bin/pi --version 2>/dev/null || echo latest)"

# Run every test suite. The first run installs what the tests import; run
# `just test-deps` again after a pin bump.
test:
    @[ -d _tests/.deps/gondolin/node_modules ] && [ -d _tests/.deps/pi/node_modules ] || {{ just_executable() }} test-deps
    node --test "_tests/{git,gondolin,pi,rex,scripts}/*.test.{mjs,ts}"

# --- Stow commands ---

# Top-level directory nomenclature:
#   <name>/  = Stow package deployed into $HOME
#   _<name>/ = repo-local data or helpers that must not be Stowed
# The [!_]*/ glob enforces this convention. --no-folding keeps writable targets real.
stowall:
    stow --no-folding -t ~ [!_]*/

# Remove all symlinks created by stowall (safe: only removes symlinks, not actual files)
unstowall:
    stow --no-folding -t ~ -D [!_]*/

# --- Theme ---

# Switching records the choice for Zsh and Neovim, links Ghostty's overlay, and
# on macOS sets dark mode, the accent colour, the wallpaper and AeroSpace borders.
# Run on the host Mac after `just stowall`. See NORD.md.
# Print the selected theme, or switch to gruvbox (the default) or nord.
theme name="":
    @/bin/sh ./_scripts/theme.sh {{quote(name)}}
