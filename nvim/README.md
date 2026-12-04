# Neovim

[LazyVim](https://www.lazyvim.org/) with a few changes; the `lua/` files say why
each is there. Run `brew bundle install`, `just stowall`, then `nvim`: the first
launch installs the plugins, so let it finish and start again.

On top of LazyVim:

- Gruvbox Dark Hard or Nord, following `just theme` at start
  ([Themes](../THEMES.md)), on a transparent background so Ghostty shows through.
- Hidden and Git-ignored files show in the explorer and the pickers; `H` and
  `I` toggle them in the explorer, `Alt-h` and `Alt-i` elsewhere.
- Markdown stays plain source: no rendering and no concealed code fences.
- No spell checking, guides at 80 and 120 columns, the mouse and the macOS
  clipboard.
- hledger journals get highlighting, completion and `:LedgerAlign`. Whole-file
  formatting stays off, because `hledger print` loses directives and comments.
- `Space g g` opens Lazygit, themed by the `lazygit/` package.

`lazy-lock.json` is Git-ignored and stays on the Mac, so a plugin update never
changes a tracked file. If an older Neovim gets in the way, move
`~/.local/share/nvim`, `~/.local/state/nvim` and `~/.cache/nvim` aside and
start again. Press `Space` and wait to see the keys.
