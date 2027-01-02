# Changelog

Workflow changes worth remembering, newest first. Older implementation details,
test transcripts and intermediate fixes live in `git log`; entries through
[1.0.0] remain one baseline block.

## 202701

- 20270102: In Rex (`1.1.0-preview`), **Cmd+Shift+E** toggles a File Browser
  split rooted at the current worktree, Delete allows local File Browser and
  Viewer companion panes in the same tab, and **Clean Merged Worktrees** (from
  the palette) safely removes merged worktrees and their gone-upstream branches.
- 20270101: In Rex, **Cmd+Shift+V** toggles, switches or opens a running
  Gondolin VM's preview port; `j`/`k` navigates switcher, palette and activity
  lists; and **Apply Appearance Preferences** turns on automatic close
  confirmation.
- 20270101: `main` requires up-to-date rebase-only pull requests with linear
  history, `check (ubuntu-24.04)` passing, and no admin bypass; the repo
  settings enable branch update suggestions, auto-merge, and automatic branch
  deletion. Apply the ruleset and settings from the Mac after merging.

## 202612

- 20261231: `agent-vm preview [PORT | off] [--vm ID]` replaces `--preview PORT`
  for `claude`, `agy` and `pi`. VMs start with no Mac listener until you toggle
  a guest port on from the Mac (or `!agent-vm preview PORT` in Pi).
- 20261231: Agent VM images now include pinned `just` plus `zsh`, `stow` and
  `luajit` so `just check` and `just test` run in full inside VMs. Rebuild the
  image before launching.
- 20261228: Hex records every call it detects, without asking, and saves the
  Markdown to `hexmeet/` in the worklog vault. A dictation in Obsidian starts
  with the time. In every app, "new line" and "new paragraph" dictate line breaks,
  and "stop dictation" ends a hands-free dictation.
- 20261228: `agy` follows `just theme` at each start, as `claude` does: Nord
  is a tracked colour scheme, and Gruvbox stays the terminal's own palette.
- 20261228: Hex's settings and vocabulary are tracked in
  `_scripts/hex-settings.ts`: `preview` shows what differs and `apply` writes
  it. Meetings is on, so Hex offers to record a call and keeps the transcript
  on the Mac.
- 20261228: `agent-vm build` returns at once when the image for the current
  pins is already built; delete its folder to build it again. Bumping one
  tool's pin repeats only that tool's download. Rebuild the image before
  launching.
- 20261228: Claude and `agy` say when an agent VM's memory, CPUs or disk should
  change, or when the image lacks a tool: `node /etc/agent-config/vm-report.ts`
  in the VM shows what the session used. They know the setup is this
  repository, recommend, and change it only when asked.
- 20261227: Added `antigravity-cli` to `Brewfile`; typed `agy` now runs
  Antigravity CLI inside Gondolin in bypass mode with isolated `agy login` /
  `agy logout` auth state and read-only `.gemini` protection. Rebuild the image
  before launching.
- 20261227: Handy, the local voice-to-text app, is no longer installed.
- 20261226: Selecting text with the mouse in a Rex terminal copies it to the
  clipboard, once **Apply Appearance Preferences** has run from the palette.
- 20261226: `gbclean` also deletes local branches that were merged by rebase,
  and says why it keeps any other branch whose upstream is gone.
- 20261220: Agent VMs run under krun instead of QEMU, on Gondolin 0.15.0: the
  project is served over virtio-fs, and Gondolin's native daemon handles the
  VMs' TLS, so Claude and Pi no longer need the OpenSSL settings file. Homebrew's
  `qemu` is no longer used. Rebuild the image before launching.
- 20261219: The Mac stays awake while Claude works in its VM, as it does for Pi,
  when `claude` runs in Rex (background tasks count too) or Ghostty. It may
  sleep again 30 seconds after the work stops; the display may sleep throughout.
- 20261205: The rules for `main` are tracked in `.github/rulesets/main.json` and
  applied from the Mac. A repository admin can merge a pull request past a
  stuck check.
- 20261204: Review is two global skills, `/review-data` and `/review-general`,
  in Claude Code (VM and Mac CLI) and as `/skill:review-data` in Pi; a base
  branch may follow. Pi's `/review-summary` extension and its rubrics are gone.
  A repository can also carry its own skill in `.agents/skills/`, linked from
  `.claude/skills/`.
- 20261203: `claude --preview PORT` shows its Mac port on the status line and
  sets the address in the guest as `AGENT_PREVIEW_URL`.
- 20261202: Claude Code starts on Fable 5.2 at `xhigh` effort, in the VM and in
  the Mac CLI. Opus keeps its saved `xhigh` for `/model opus`.
- 20261201: Agent VMs take their identity rules and Git settings from
  `git/.config/git/config`: a new identity is one more
  `includeIf "gitdir:<directory>/"` entry there, and a Git setting added on the
  Mac applies in the guest too.
- 20261202: Zed follows `just theme`: Gruvbox Dark Hard or Nord Dark. Its
  settings are now Zed's own file in `~/.config/zed`, started from the tracked
  `settings.template.json`, so changing a setting in Zed no longer edits the
  repository.

## 202611

- 20261129: Rex Open (Cmd+Shift+O) lists each worktree with its branch and
  directory, then the branches without one. Activity times, next steps, agent
  states and the `tab open` marks are gone.
- 20261129: `just check` type-checks the TypeScript with `tsc`.
- 20261129: Added the Steam cask to the Brewfile.
- 20261129: The macOS defaults helper is now `./_scripts/macos-defaults.ts`, ported
  to TypeScript. Its commands and its backups are unchanged.
- 20261129: Pi's `/review-summary` takes a rubric name. `data`, for
  data-engineering reviews, is the default; `/review-summary general` gives the
  earlier one. Rubrics are Markdown files in `extensions/lib/rubrics/`.
- 20261129: The GitHub SSH setup is now `./_scripts/sshsetup.ts`, ported to
  TypeScript. It behaves as before.
- 20261129: Claude Code shows a status line in the VM and in the Mac CLI:
  `model | effort | folder | branch | ctx N%`.
- 20261128: `just doctor` inspects the Mac only and is TypeScript now.
  `just check` is the two formatters plus a zsh syntax check; the whitespace,
  conflict-marker, shell-syntax, TOML and Git-config checks are gone.
- 20261128: Removed Pi's `/review`, the WAL writer and the tldraw bridge; `/review-summary` is the one review
  command. No Pi tool runs on the Mac any more.
- 20261128: `just fmt` formats TypeScript, JavaScript, JSON and Lua with Biome
  and StyLua, and `just check` fails on unformatted code.
- 20261128: `just check` and `just test` replace the separate test commands.
  Every suite now runs in the agent VM as well.
- 20261128: Rex Delete refuses a worktree with an unfinished rebase, merge or
  bisect, or a detached HEAD no branch keeps, and its confirmation names the
  ignored files that go with the checkout.
- 20261128: Added Pi's Nord theme, `pi/.pi/agent/themes/nord.json`, which the
  Nord entry promised but never shipped: VM agents can't write `.pi` paths.
  It sets the Gruvbox theme's 51 colors to Nord values; pick `nord` in Pi's
  `/settings`.
- 20261128: Typed `claude` now follows `just theme`: the launcher reads the
  selection at each start and serves `custom:nord` as the managed theme when
  Nord is selected; restart open sessions after a switch. The Mac CLI stays
  Gruvbox, and the docs no longer claim a Mac copy of the Nord theme. The Nord
  wallpaper is now a Dota 2 collage recoloured to the Nord palette instead of
  the generated aurora.
  Lazygit 0.66 moved `authorColors` under `gui.theme` and rewrote both configs
  through their Stow links; that migration is committed. lazy.nvim's install
  screen uses the selected theme.
- 20261128: Added Nord as a secondary theme, switched with
  `just theme nord|gruvbox`; Gruvbox stays the default and the
  `macos-gruvbox`/`wallpaper` recipes are gone. The choice is one line in
  `~/.local/state/hrmnjt-dev/theme`. Zsh rereads it before each prompt for fzf,
  Glow, Lazygit and Starship, and Neovim reads it at start. The recipe links a
  Ghostty overlay and sets AeroSpace borders, the macOS accent and a generated
  Nord wallpaper. Rex's **Apply Appearance Preferences** imports the selected
  theme, and Pi switches in its settings. Zed and Claude Code stay Gruvbox;
  Claude's Nord theme is ready but unused. See `NORD.md`.
- 20261128: Agent VMs now use Asia/Dubai local time instead of UTC, set by
  `timezone` in Gondolin's `config.json` and applied at each boot, so changing
  it needs no rebuild. Bumped the image pins: Claude Code 2.1.332, Playwright
  1.65.1, uv 0.13.10, Node 24.22.3 (security release) and Alpine 3.23.8;
  Gondolin 0.14.0 is still the latest. Rebuild the image before launching.
- 20261128: Rex appearance now applies from the command palette with
  **Apply Appearance Preferences**: dark Gruvbox theme, font, colors, splits
  and notifications as Rex for Mac `client.setting.*` actions, listed in
  `init.lua`. It replaces the `defaults write` block that needed Rex quit, and
  the CLI theme import that needed Remote Control.
- 20261128: Rex Projects (Cmd+Shift+K) now asks in the command palette:
  choose a listed project or type a checkout path; `[all projects]`, the menu
  session and `fzf` prompts are gone, so no Rex action needs Remote Control.
  `init.lua` sets resume rules: after a Rex server restart, Session Restore
  brings back sessions, tabs and panes, Claude Code and Pi resume only under
  `~/code`, and other agents never do. Pi's rule is set in full because
  preview.25 ships none.
- 20261128: Rex Delete (Cmd+Shift+Backspace) now confirms in the command
  palette with Cancel first, naming the project, branch and path and the
  programs it will stop. Its tab closes before Git runs, and
  `git worktree remove` runs detached so it can't be cut off midway; a refused
  removal says why. Delete no longer needs Remote Control; only Projects still
  uses the `fzf` menu.
- 20261128: Rex New (Cmd+Shift+N) and Open (Cmd+Shift+O) now ask in the
  command palette with no menu session, `fzf` or Remote Control. New asks again
  for invalid or occupied names and offers Open for existing branches. Open
  lists worktrees by newest activity, marked `tab open`, `no tab` or
  `branch only`, with one next step (finish an operation, answer an agent,
  push, commit, close or rebase). It runs its Git reads in parallel and drops
  `[all worktrees]`. Prompt titles stay short because Rex shows them inside
  the text field. Delete and Projects keep the `fzf` menu for now.
- 20261125: Playwright's Chromium in agent VMs now trusts Gondolin's HTTPS
  interception CA, so external HTTPS works without `ignoreHTTPSErrors`. The
  image adds `libnss3-tools`, and each boot imports the CA into the guest
  home's `~/.pki/nssdb`; a failed import stops launch. Rebuild the image
  before launching.
- 20261125: Grew each agent VM's root disk from about 2.4 GiB (455 MiB free)
  to 16 GiB, set by `disk` in Gondolin's `config.json`. The image now installs
  `e2fsprogs` for the boot-time resize, so rebuild it before launching.
- 20261122: Retired Herdr's Brewfile entry, Stow package, Neovim integration
  and doctor checks. Existing Macs still need app/generated-integration cleanup
  and a host edit of the protected Claude hook. Doctor now skips unstaged TOML
  deletions, matching its JSON checks.
- 20261122: Pruned migration diaries, test transcripts, duplicate guidance and
  the sample-model tutorial; kept setup, recovery and pending acceptance checks.
  Corrected the GitHub CLI guide for Gondolin.
- 20261122: Pi's installer now owns `pi`, restoring `pi update`; retired the
  shell/Stow launchers and `agent-vm pi`. Pi discovers Gondolin globally:
  check for `VM <id>` before typing because a missing extension leaves Mac
  tools available. Sessions use Pi's native store.
- 20261122: Kept Pi's uv guard, WAL host tool and enabled-but-blocked MCP.
  Added pinned uv 0.13.9 to the image and isolated guest Python in
  `.venv-vm`; requires an image rebuild. Doctor can use uv's Python for TOML.
  Added pre-migration Pi/Claude session recovery instructions.
- 20261116: Deferred Amp after unresolved image-upload TLS failures and frequent
  forced CLI upgrades; removed it from the image/launcher. Retry notes remain
  in `TODO.md`. Requires an image rebuild.
- 20261116: Added Podman with no default Mac-directory shares.
- 20261109: Fixed live VM bindfs access, sudo modes, guest HTTPS/clock handling
  and Git credentials; added guest Git defaults and Claude onboarding state.
  The live fixture passes; full real-agent acceptance remains pending.
- 20261108: Added bounded, escaped and credential-redacted startup diagnostics.
- 20261107: Corrected Amp bypass configuration and image interface/version checks.
- 20261106: Added the Hex desktop app cask.
- 20261102: Added the candidate shared Gondolin image/policy for Pi tools,
  non-root Claude and initially Amp; retired Pi's Seatbelt backend. Includes
  same-path worktrees, fail-closed identity, read-only agent config/hooks,
  Keychain placeholders, project state, image clipboard and opt-in previews.
  Host acceptance and deployment remain deliberate user steps.
- 20261101: Added the Tailscale desktop app cask.

## 202610

- 20261029: Added Rex's Claude `SessionStart` hook alongside Herdr's host hook.
- 20261028: Routed Claude, ChatGPT and Copilot to workspace 9, Zed to 10.
  Added the Claude desktop app and made Mac Claude auto permission mode default.
- 20261028: Grouped Rex worktrees as tabs in one session per project; deletion
  stops only the target tab and keeps branches and sibling programs.
- 20261026: Rex New tracks an exact fetched remote branch, otherwise local
  `main`, refusing ambiguous remotes. Routed Rex to workspace 1.
- 20261025: Added Rex project/all-project and worktree reopening pickers;
  documented native Pi activity reporting and trimmed the Rex guide.
- 20261023: Added Rex worktree create/open/delete actions with fzf prompts and
  safety checks, without consuming terminal Ctrl bindings.
- 20261022: Added the Rex Gruvbox import theme and native preference setup;
  globally ignored Claude `.cc-writes/` scratch output.
- 20261012: Routed Zed to workspace 10.
- 20261011: Made Pi review use a private Git index and merge-base comparisons.
  Expanded doctor shell/identity checks and hardened SSH setup; removed its
  thin Just wrapper. Documented host-local Neovim lock state.
- 20261009: Added Mac Claude settings, Gruvbox, fail-closed identity and web
  environment guidance while preserving Opus/xhigh, hooks and notifications.
  Moved Azure CLI to a cask.
- 20261007: Made review completion idempotent and fixed native startup probes
  for temporary paths. Verified answer submission/cancellation; remaining UI
  checks stayed pending. Moved Stow regression tests to standalone shell.
- 20261006: Set `openai/gpt-6.1-sol/high`, hardened answer extraction and UI
  guards, and persisted branch-aware review-summary requests/completions.
- 20261005: Added structured WAL/tldraw results and codemode alongside direct
  tools; simplified native Seatbelt policy.
- 20261002: Temporarily replaced Gondolin with native macOS Pi sandboxing;
  fixed doctor support for valid folded Stow links.
- 20261001: Moved Herdr Kitty graphics to `terminal.kitty_graphics`.

## 202609

- 20260929: Added the Bruno API client cask to the Brewfile.
- 20260926: Added a narrowly scoped Pi bridge to tldraw offline's host-local
  canvas API, including selected-canvas screenshot images for vision models;
  the app's skill stays host-installed and Gondolin gets no host shell access.
- 20260922: Restored Glow with its tracked config and classic Gruvbox Dark Hard
  Markdown style, using a portable Zsh style path instead of the old hard-coded
  home directory.
- 20260922: Tuned Ghostty padding and explicit Gruvbox cursor and selection
  colors; kept the preferred `0.9` opacity after a host comparison.
- 20260922: Chose classic Gruvbox Dark Hard as the palette reference, switched
  Zed to its built-in classic theme, and made Neovim's hard contrast explicit.
- 20260922: Added preview, typed backup, apply, and restore support for a focused
  set of intentional macOS behavioral defaults.
- 20260921: Pruned thin Just wrappers for standard Homebrew, directory, and npm
  commands; retained recipes that encode repository-specific behavior.
- 20260921: Added a non-mutating repository and host doctor with pytest-style
  results, verbose diagnostics, a portable check-only mode, and isolated Git
  identity regression tests.
- 20260921: Removed the retired `wt` shell helper after adopting Herdr's managed
  worktree workflow.
- 20260921: Added focused-window follow, monitor movement, and workspace balance
  actions to AeroSpace.
- 20260921: Added persistent deduplicated Zsh history, privacy controls, native
  completions, fzf shell search, autosuggestions, and syntax highlighting;
  expanded and pruned the setup backlog, including deferred shell-performance
  work.
- 20260918: Added the Bitwarden desktop app and Touch ID setup notes; floated
  Bitwarden and Apple Passwords in AeroSpace.
- 20260918: Removed duplicate Homebrew shell initialization and cleared stale
  shell and Herdr cleanup items from the backlog.
- 20260916: Split the Outlook and Teams PWAs across AeroSpace workspaces four
  and five.
- 20260915: Dropped the nvim tab from the Herdr default-tabs plugin.
- 20260914: Made the Pi review summary copy-friendly.
- 20260910: Integrated the herdr-nvim sidebar and annotations.
- 20260909: Added prev/next workspace-to-monitor AeroSpace bindings, and made
  Git require fast-forward pulls.
- 20260909: Enabled Herdr desktop agent notifications.
- 20260908: Set `JAVA_HOME` for local Spark via `openjdk@17`.
- 20260907: Added a Neovim-first review flow in Pi.
- 20260902: Added the GitHub CLI package, exported `GH_TOKEN` for Gondolin,
  and limited Pi's built-in tools to a minimal set.

## 202608

- 20260831: Switched to the native menu bar and removed custom status bars;
  added the `aerostatus` menu-bar workspace indicator and Handy.
- 20260830: Completed the Gruvbox SketchyBar status bar with scripting, then
  replaced it; added focused-window AeroSpace borders and Kitty graphics
  rendering in Herdr.
- 20260829: Documented the macOS setup backlog.
- 20260826: Added Postman to the Brewfile.
- 20260817: Added hledger journal support in Neovim.
- 20260814: Routed Safari and floated Windows App in AeroSpace; moved
  Obsidian to workspace two.
- 20260811: Opened Neovim worktree tabs in Herdr; added Lazygit and plain
  Markdown defaults in Neovim.
- 20260810: Replaced desktop apps with the Codex CLI; added a Ghostty cursor
  warp animation.
- 20260809: Reset Neovim to a minimal LazyVim config and made Neovim the
  default editor.
- 20260808: Added the Herdr default worktree tabs plugin and the tldraw cask.
- 20260807: Pruned stale Git refs on fetch; hid Herdr scrollbars and moved
  tabs to the bottom.
- 20260806: Enabled the Pi fullscreen TUI by default.
- 20260803: Excluded the model cache from Gondolin; increased Ghostty
  background opacity.
- 20260802: Added `caffeinate` while the Pi agent is working; removed the
  usage extension.

## 202607

- 20260731: Attached clipboard images before Gondolin in Pi.
- 20260730: Migrated the AeroSpace configuration to version 2.
- 20260729: Moved local model management to the Pi router — single model
  store, router service command, and a monitoring guide.
- 20260721/22: Built the Herdr worktree workflow (shortcuts, tab-name
  prompts, notifications) and did a large pass reorganizing repository docs
  and standardizing Stow guidance.
- 20260711/13/25: Added local llama.cpp inference with a model-agnostic
  switcher and launchd logging; dropped the unused Glow markdown renderer.
- 20260708: Switched Starship to a pure-inspired prompt.
- 20260707: Improved the Pi review UI; fixed nerd font rendering in Zed.
- 20260706: Added the Pi WAL writer extension and documented agent package
  tools.
- 20260702/04: Added a merged-branch cleanup alias; briefly mapped
  command-tab to the previous workspace (reverted).

## 202606

- 20260630: Added the Codex cask and routed it to workspace 10.
- 20260628: Added Hugo to the Gondolin image.
- 20260622: Added a flexible monitor and mail workflow; switched Teams to a
  PWA instead of the standalone app.
- 20260618: Documented the Pi extensions in use.
- 20260615: Added the `dab` bundle helper.
- 20260606/08/13: Added work-app casks (Thunderbird, Copilot, Teams,
  WhatsApp, Gimp) and extended Gruvbox theming to fzf, Glow, Zed, and
  wallpapers.
- 20260606: Rebuilt the new-Mac setup docs, SSH remote setup, and
  Pi/Gondolin setup steps; fixed Stow folding of runtime directories;
  enabled terminal and Neovim transparency.
- 20260604: Allowed host VPN commands from Pi and improved Gondolin VM
  routing.
- 20260602/03/05: Updated AeroSpace workspaces for Ghostty, removed
  fallback placement, floated App Store/WhatsApp/Ivanti, and documented
  Git workflow conventions.

## 202605

The explosion month: Pi and Gondolin became the daily driver.

- 20260531/29/28: Fixed review-summary, added a no-fetch option to `wt`,
  and added an AeroSpace trial config.
- 20260524/25/26: Neovim dashboard-header iterations and snacks explorer;
  tried cmux as an experimental multiplexer; added the Pi terminal review
  extension; reorganized the Brewfile into personal vs. work sections.
- 20260522: Replaced kickstart with LazyVim (python/sql/markdown extras).
- 20260519: Added the Hunk review feedback workflow, universal usage
  tracking, and upgraded Gondolin to 0.12.0.
- 20260515/16: Canonicalized Gruvbox theme variables and switched Starship
  to gruvbox-rainbow; added Pi notify and uv extensions; dot-separated
  worktree paths; preserved Ghostty cwd integration.
- 20260514: Added the zsh Git worktree helper (`wt`).
- 20260509/10: Added the `/review` extension and PR-review skill for ADO
  reviews; tried a custom Pi footer (later removed).
- 20260508/09: Adopted Gruvbox across Pi, Ghostty, Starship, and Zed;
  aligned agent documentation.
- 20260507: Built a custom Gondolin VM image, fixed Git identity inside
  the VM, and enabled outbound SSH proxy for git push/pull.
- 20260506: Tried Zed again with the agent panel.
- 20260505: Tried the Helium browser; fixed out-of-box tools in Gondolin.
- 20260502/05: Added the Pi exit extension, mounted pi/docs in Gondolin,
  introduced the settings template, and made thinking mode print in dim
  colors.
- 20260501: Added the minimal Pi coding agent config with the krun Gondolin
  backend, then iterated through several Pi upgrades.

## 202602-04 (quiet stretch)

- 20260430: Unpinned node@22 and installed the latest Node.
- 20260331: Added the Databricks CLI and gh-cli to the Brewfile.
- 20260318: Brewfile sync — claude-code, a Brave-browser trial, and a fresh
  editor trial.
- 20260307/11: Added ivanti VPN aliases, published a sanitized script, and
  improved command performance with docs.
- 20260220/21: Tried out hledger, duckdb, and Obsidian as an experimental
  Excalidraw.
- 20260203: Added the opencode tap and cask.

## [1.0.0] — 20260202

The baseline setup, written up at
[hrmnjt.dev/2026/02/01/dev](https://hrmnjt.dev/2026/02/01/dev/). One block
covers the whole bootstrap period from the first commit (2025-04) through
the tag: tooling, Brewfile, Neovim, zsh, Ghostty, AeroSpace, and the
initial Pi experiments. See `git log 1.0.0` for the complete history.
