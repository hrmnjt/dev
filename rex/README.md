# Rex

## What it is

Rex is the terminal. This package gives it worktree and project actions, rules
for what resumes after a restart, and its appearance: `init.lua`, `worktrees.lua`
and a theme file each for Gruvbox and Nord, linked into `~/.config/rex/`.

The layout is **one session per project, one tab per worktree, panes for
programs**. Rex's CLI and API call tabs "windows"; they are not macOS windows.

## Use

| Key | Action |
| --- | --- |
| **Cmd+Shift+K** | Projects: pick a listed project or type a checkout path, then focus its tab or open one. Works from any pane. |
| **Cmd+Shift+N** | New: type a branch name and get its worktree as a focused tab. |
| **Cmd+Shift+O** | Open: pick a worktree, or a local branch without one. |
| **Cmd+Shift+Backspace** | Delete: after confirming, close this worktree's tab and remove its checkout. The branch stays. |
| **Cmd+Shift+E** | Files: toggle a built-in File Browser split rooted at this worktree (1.1.0-preview+). |
| **Cmd+Shift+V** | Preview: pick a running Gondolin VM to turn its loopback preview port on, off, switch or open. |
| **Cmd+K** | Switch between Rex sessions (`j`/`k` navigates switcher, palette and activity). |
| **Cmd+Shift+P** | Command palette: **Worktrees** (incl. **Clean Merged Worktrees**) and **Agent VMs**. |
| **Shift+Cmd+T** | Undo Close: for about a minute, reopen the pane or tab you closed. |

Every Ctrl key still reaches the shell, Neovim and Pi. In a prompt, type to
filter or edit, Return to choose, Esc to cancel (five-minute timeout); the first
answer wins across connected apps.

- **Worktrees** are siblings of the primary checkout: branch `feat/rex/example`
  in `dev` gets directory `dev-feat-rex-example` and a tab of that name in
  session `dev`. A new tab starts one shell. Labels can be renamed: the
  terminals' directories, not labels, say which project and worktree a tab is.
- **New** matches the whole branch name. It tracks the one fetched remote
  branch of that name, otherwise starts from **local `main`**; it never fetches.
  Several matching remotes stop it. An invalid name or an occupied directory
  asks again with your text kept; an existing local branch offers Open.
- **Open** lists each worktree with its branch and directory, then the local
  branches without one, newest commit first. A worktree whose directory is gone
  is marked `missing`. Return focuses the tab, reopens a closed worktree, or
  creates the worktree for a branch.
- **Delete** shows **Cancel** first; the other row names branch, path, stopped
  programs and deleted ignored files. **Clean Merged Worktrees** fetches
  (`--prune`), picks clean linked worktrees whose upstream is gone and commits
  are on `origin/main` (or `main`), confirms with **Cancel** first, closes tabs,
  removes checkouts and deletes those merged branches.
- **Projects** are the checkouts in the `projects` table of `init.lua`, marked
  `session open`, `session closed`, `current session` or `missing`. A typed
  path is used once and never saved. Outside a Git checkout, New and Open ask
  for the project first.
- **Appearance:** run **Apply Appearance Preferences** from the palette, and
  again after `just theme` ([Themes](../THEMES.md)). It sets dark mode, theme,
  font, copy on selection, automatic close confirmation and the rest of `appearance`.
- **Status:** Pi and Claude report working, waiting, done and error to Rex by
  themselves. Allow notifications for Rex in macOS. If Pi's are missing, run it
  outside tmux and check that `PI_PROGRAM_STATUS` is not `0`.

After a Rex server restart, Session Restore brings back sessions, tabs and
panes. A program resumes only if it reported how and an `init.lua` rule trusts
it: Pi, and Mac Claude Code with `rex skill setup`, both under `~/code`. VM
Claude returns as a shell: run `claude -c` there. `rex config check` lists the
rules; `rex block call -b "$REX_BLOCK" program_resume_records` explains misses.

## Boundaries

- **Local terminals only.** Actions refuse a remote terminal, and find sessions
  and tabs by the directory of their terminals.
- **Open only reads.** New and Open never reset a branch or overwrite a
  directory.
- **Delete acts on the focused terminal's own worktree** and never offers the
  project list. It refuses the primary checkout; a worktree that is dirty,
  locked or has submodules; an unfinished rebase, merge, cherry-pick, revert or
  bisect; a detached HEAD whose commits no branch or tag keeps; a tab with
  terminals elsewhere, with remote or unknown blocks (local File Browser and
  Viewer splits are allowed), or with a twin on the same checkout.
- **Delete never forces; only Clean Merged deletes a merged branch.** Tabs
  close for real before Git runs; other tabs stay untouched. Closing the last
  tab opens one on primary first. Ignored files go with the checkout (named in
  confirmation). Close cannot be undone.
- **If Git refuses the removal,** Delete says why. The checkout and branch
  remain and the tab is closed: reopen it with **Cmd+Shift+O**. The removal runs
  detached, so stopping the action cannot leave it half done.

## Change it

During the preview, install Rex from its downloaded DMG. Then:

```bash
just stowall
rex config check
rex --autostart=false config reload
```

- **`init.lua`** needs the check and reload after every edit, the project list
  included. List primary checkouts there with absolute or `~/` paths.
- **`worktrees.lua`** takes effect the next time an action runs.
- **Appearance** entries are Rex for Mac's `client.setting.*` actions:
  `rex -C <app> actions` lists them, `rex client ls` names the app. A Lua reload
  does not apply them or re-import a theme; run the palette action.
- **Bindings** are in `init.lua`; `rex keymap` lists them, not Rex's defaults.

To try a branch's actions before deploying, run its `init.lua` from a Rex
terminal; it loads the `worktrees.lua` beside it, never the deployed one:

```bash
rex do ~/code/github.com/hrmnjt/dev-feat-rex-example/rex/.config/rex/init.lua \
  --action worktree_open   # or worktree_new, worktree_delete, project_switch
```

The trial's last step, focusing the tab, needs **Remote Control** and may need
`-C <client>`; the deployed shortcuts need neither.

`just test` runs the actions against real Git in throwaway repositories with
Rex mocked: inside a Rex terminal through Rex itself, elsewhere under LuaJIT.
Shortcuts, the palette and resume after a restart still need trying by hand.

[Configuration](https://www.superlogical.com/rex/docs/customize/config) ·
[Lua API](https://www.superlogical.com/rex/docs/reference/lua) ·
[Program status](https://www.superlogical.com/rex/docs/build/program-status)
