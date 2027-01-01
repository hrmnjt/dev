# Themes

Classic [Gruvbox](https://github.com/morhetz/gruvbox) Dark Hard is the default
theme and [Nord](https://www.nordtheme.com/) the second one. With nothing
selected (a new Mac, a VM, a missing state file) every surface is Gruvbox.

This is two palettes and a map of where each app keeps its colours, not a
generated theme framework. Apps use their native themes where they have one, and
each keeps one small hand-written file per theme. Reconsider if a third theme
arrives.

## Switching

Run on the host Mac after `just stowall`:

```bash
just theme          # print the selected theme
just theme nord     # switch to Nord
just theme gruvbox  # switch back
```

The choice is one line in `~/.local/state/hrmnjt-dev/theme`, or under
`$XDG_STATE_HOME` when that is set. AeroSpace always reads the default path.
`just theme <name>` runs `_scripts/theme.ts`, which writes the selection and then:

- links `~/.config/ghostty/theme.local` to `nord.conf`, or removes it for Gruvbox;
- sets the dark theme in Zed's own settings, creating them from the tracked template;
- on macOS, keeps dark mode and sets the accent colour (orange or blue), the
  wallpaper and any running AeroSpace borders.

It refuses to change anything if `~/.config/ghostty` is a folded Stow link or
`theme.local` is a real file. Afterwards, reload Ghostty with Cmd+Shift+,.
Open shells switch at their next prompt, and Neovim, `claude` and `agy` when
they next start. In Rex, run **Apply Appearance Preferences** from the command
palette. Pi and Brave switch by hand; the Mac Claude CLI stays Gruvbox.

Zsh owns `FZF_DEFAULT_OPTS`, `GLOW_STYLE`, `LG_CONFIG_FILE` and
`STARSHIP_CONFIG`, and uses each Nord file only once Stow has deployed it.

## Palettes

Each palette is a reference for choosing colours, not a rule that every role
must be one hex value.

### Gruvbox Dark Hard

| Role | Color | Usage |
|---|---|---|
| Background | `#1d2021` | Hard editor and terminal background |
| Raised background | `#282828` | Panels and cards |
| Selection | `#3c3836` | Selected rows and secondary surfaces |
| Foreground | `#ebdbb2` | Main text |
| Bright foreground | `#fbf1c7` | Emphasis |
| Accent | `#fabd2f` | Focused-window border and active Lazygit border |
| Subdued border | `#665c54` | Inactive borders |
| Success | `#98971a` | Status and prompts; `#8ec07c` for brighter emphasis |
| Warning | `#d79921` | Status; `#fabd2f` for brighter emphasis |
| Error | `#cc241d` | Status; `#fb4934` for brighter emphasis |
| Orange | `#fe8019` | Highlights; macOS uses its native orange accent |

### Nord

| Role | Color | Usage |
|---|---|---|
| Background | `#2e3440` | nord0; editor and terminal background |
| Raised background | `#3b4252` | nord1; panels, the current fzf line, message backgrounds |
| Selection | `#434c5e` | nord2; selected rows and secondary surfaces |
| Subdued border | `#4c566a` | nord3; inactive borders and rules |
| Comment | `#616e88` | Nord's brightened nord3; comments and Starship timings |
| Muted text | `#7b88a1` | Secondary text that must stay readable in Pi and Claude Code |
| Foreground | `#d8dee9` | nord4; main text |
| Bright foreground | `#eceff4` | nord6; emphasis and selected text |
| Accent | `#88c0d0` | nord8; cursor, focused-window border and active Lazygit border |
| Frost | `#8fbcbb` `#81a1c1` `#5e81ac` | nord7, nord9, nord10; types, keywords and secondary accents |
| Success | `#a3be8c` | nord14 |
| Warning | `#ebcb8b` | nord13 |
| Error | `#bf616a` | nord11 |
| Orange | `#d08770` | nord12; Claude's colour and inline code; macOS uses its native blue accent |
| Purple | `#b48ead` | nord15; numbers and highlights |

Nord has one shade per hue, so Gruvbox's dim and bright pairs become one
colour. Its background is lighter than Gruvbox's hard `#1d2021`, so Ghostty's
`0.9` opacity shows more wallpaper. nord3 is too dim for text on nord0; use
Comment or Muted text instead. Ghostty's Nord bright black, used by Zsh
autosuggestions, is `#596377`; override `palette = 8=` in `nord.conf` and the
Rex theme if it is too faint.

## Surfaces

App UI chrome may differ even when its editor and terminal surfaces match.

| Surface | Gruvbox (default) | Nord |
|---|---|---|
| Ghostty | `ghostty/.config/ghostty/config`: built-in Gruvbox Dark Hard, background opacity `0.9`. | `nord.conf` beside it: built-in `Nord` with the accent cursor and nord2 selection, linked as `theme.local`, which the main config includes last. |
| Rex | `rex/.config/rex/themes/gruvbox-dark-hard`: Ghostty-format import with matching cursor and selection; app-owned chrome. | `themes/nord`. **Apply Appearance Preferences** in `init.lua` reads the selection, then imports and selects the theme; see `rex/README.md`. |
| Neovim | `nvim/.config/nvim/lua/plugins/theme.lua`: classic `gruvbox.nvim`, `contrast = "hard"`; transparency lets Ghostty draw the background. | Same file: `gbprod/nord.nvim`, also transparent; reads the selection at start. LazyVim's Lazygit takes its colours from the colorscheme. |
| Starship | `starship/.config/starship.toml`: hand-picked classic foreground and accent colours. | `[palettes.nord]` in the same file, with Gruvbox's key names. Zsh points `STARSHIP_CONFIG` at a copy in the state directory whose palette line selects it. |
| `fzf` | `zsh/.zshrc`: classic Dark Hard background and selection. | Nord `FZF_DEFAULT_OPTS`, set by the same theme block. |
| Glow | `glow/.config/glow/themes/gruvbox-dark-hard.json`, through `GLOW_STYLE`. Glow's browser chrome is app-owned. | `themes/nord.json`: the same structure with Nord colours. |
| Lazygit | `lazygit/.config/lazygit/config.yml`: classic colours, brighter shades for focus and changes. | `nord.yml`: theme keys only, merged after `config.yml` through `LG_CONFIG_FILE`. |
| AeroSpace borders | `aerospace/.config/aerospace/aerospace.toml`: bright yellow active, subdued gray inactive. | Frost active, translucent nord3 inactive. Startup reads the selection and `_scripts/theme.ts` updates running borders; keep both colour pairs in sync. |
| macOS and wallpaper | `_scripts/theme.ts`, `wallpapers/`: dark mode, native orange accent, Pink Floyd wallpaper. | Dark mode, blue accent and a Dota 2 collage ([source](https://images4.alphacoders.com/101/1019606.jpg)) recoloured by lightness to the palette. |
| Pi | `pi/.pi/agent/themes/gruvbox-dark.json`: Dark Hard background and status colours, dimmer shades for a few message surfaces. | `themes/nord.json`; pick `nord` in Pi's settings, which are host-local. |
| Claude Code | `claude/.config/agent-vm/claude/themes/gruvbox-dark-hard.json`: classic foreground and accent, Dark Hard surfaces, muted diff backgrounds. | `themes/nord.json`. The VM launcher reads the selection at each `claude` start and serves it as the managed theme; restart open sessions. The Mac CLI stays Gruvbox, since its theme is a key in the tracked `settings.json`. |
| Antigravity CLI | `gondolin/.config/gondolin/agy-themes/gruvbox-dark-hard.json`: a custom scheme with the Gruvbox Dark Hard palette and Claude's diff backgrounds. The VM launcher copies both schemes into agy's themes folder and selects the active one in agy's saved settings on every start (`--settings` takes built-in names only). The Mac CLI keeps its own settings. | `agy-themes/nord.json` beside it: Nord palette with warm yellow prompts, teal links, Nord2 hover/inline-code chips and Claude's Nord diff backgrounds. |
| Zed | `~/.config/zed/settings.json`, started from `zed/.config/zed/settings.template.json`: built-in `Gruvbox Dark Hard`; the UI chrome has app-specific shades. | `Nord Dark` from the `nord` extension, which the template installs. `_scripts/theme.ts` sets the name. |
| Brave | Gruvbox Slate browser theme, set by hand (`README.md`). | Any Nord browser theme, set by hand. |
| Obsidian | Not themed here. | Not themed here. |
