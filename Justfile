# Dotfiles management with GNU stow. See README.md for full documentation.

# --- Diagnostics ---

# Inspect this Mac's deployed setup. Use --verbose for commands and their
# output. This command never repairs or changes the setup.
[arg("verbose", long="verbose", short="v", value="true")]
@doctor verbose="false":
    DOCTOR_VERBOSE="{{verbose}}" node ./_scripts/doctor.ts

# --- Checks ---

tools := "_tests/.deps/tools/node_modules/.bin"

# Fail on TypeScript, JSON or Lua that is unformatted or does not parse, on a
# TypeScript type error, and on a zsh rc file that does not parse. Changes
# nothing.
check: _deps
    {{ tools }}/biome format --reporter=summary
    {{ tools }}/stylua --check --output-format=summary --allow-hidden .
    {{ tools }}/tsc
    zsh -n zsh/.zshenv
    zsh -n zsh/.zprofile
    zsh -n zsh/.zshrc

# Format TypeScript, JavaScript, JSON and Lua in place. StyLua runs twice: it
# settles a long one-line call only on its second pass.
fmt: _deps
    {{ tools }}/biome format --write
    {{ tools }}/stylua --allow-hidden .
    {{ tools }}/stylua --allow-hidden .

# Run every test suite.
test: _deps
    node --test "_tests/{cloudflared,git,gondolin,pi,rex,scripts}/*.test.ts"

# The formatters, the launcher's exact Gondolin SDK and a Pi SDK matching the
# installed Pi go into the Git-ignored _tests/.deps, never into the launcher's
# own directory. Run again after a pin bump.
# Install what the checks and tests use.
deps:
    mkdir -p _tests/.deps/gondolin
    cp gondolin/.config/gondolin/package.json gondolin/.config/gondolin/package-lock.json _tests/.deps/gondolin/
    npm ci --prefix _tests/.deps/gondolin
    npm install --ignore-scripts --no-save --prefix _tests/.deps/pi "@earendil-works/pi-coding-agent@$(~/.pi/agent/bin/pi --version 2>/dev/null || echo latest)"
    npm install --ignore-scripts --no-save --prefix _tests/.deps/tools @biomejs/biome@2.6.7 @johnnymorganz/stylua-bin@2.6.0 typescript@5.9.3 @types/node@24.19.4

# The first check, format or test run installs them.
_deps:
    @[ -x _tests/.deps/tools/node_modules/.bin/tsc ] && [ -d _tests/.deps/gondolin/node_modules ] && [ -d _tests/.deps/pi/node_modules ] || {{ just_executable() }} deps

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

# Switching records the choice for Zsh and Neovim, links Ghostty's overlay, sets
# Zed's theme and on macOS sets dark mode, the accent colour, the wallpaper and
# AeroSpace borders.
# Run on the host Mac after `just stowall`. See THEMES.md.
# Print the selected theme, or switch to gruvbox (the default) or nord.
theme name="":
    @node ./_scripts/theme.ts {{quote(name)}}
