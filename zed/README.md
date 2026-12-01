# Zed configuration

```text
zed/.config/zed/settings.template.json -> ~/.config/zed/settings.template.json
```

Zed rewrites its settings whenever you change one in the app, so
`~/.config/zed/settings.json` is a file of Zed's own and this package tracks
only the template it starts from: JetBrains Mono Nerd Font, Vim mode,
80/120-column wrap guides, matching editor and terminal font sizes, no
telemetry, new windows from the CLI, trusted worktrees, and the `nord`
extension installed automatically.

`just theme gruvbox` or `just theme nord` creates the settings from the
template when Zed has none, and sets the dark theme in them: built-in
Gruvbox Dark Hard, or Nord Dark from the extension ([Themes](../THEMES.md)).
It changes nothing else, and Zed reloads the file by itself.

```bash
brew bundle install
just stowall
just theme nord   # or gruvbox
```

A setting you want on every machine goes into the template by hand.
