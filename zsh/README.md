# Zsh

`.zshenv`, `.zprofile` and `.zshrc`: the XDG environment, Homebrew, history,
completion, fzf, the prompt, aliases and the theme variables. The files are
commented; this is what they cannot show.

- **Reload with `loadshell`,** which starts a fresh login shell. Sourcing
  `.zshrc` breaks Ghostty's shell integration.
- **Keep a command out of history** by starting it with a space, then run any
  other command. That is a convenience, not protection: give secrets to a
  tool's own prompt, and rotate one that reached a command line.
- **Remove a recorded command** with `histedit`, after closing every other
  shell, since their copies would bring it back.
- **`claude` is a function** that always runs the VM launcher, whatever is on
  `PATH`. `pi` is the installer's own command ([Pi](../pi/README.md#deploy)).
- **A new Mac still gets a shell:** fzf and the two plugins load only once
  Homebrew has installed them.

| Command | Purpose |
|---|---|
| `l` | An `eza` listing with hidden files and Git state |
| `cdp`, `cdw` | Go to the personal or the work repositories |
| `gbclean` | Delete merged local branches whose upstream is gone |
| `ghclean` | Delete local branches whose GitHub pull request was merged into `main` |
| `llm` | The local model router ([llama](../llama/README.md)) |
