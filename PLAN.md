# Plan: Rex agent board

A board of every coding agent, as a Rex block written in Lua. Rex Server 1.1
(preview) runs custom blocks from a Lua file; this uses one to answer "which
agent needs me?" across all projects. No code lands before this is agreed, and
the change that builds the board deletes this file.

## What you get

```text
Agents
waiting  claude-code  dev / feat-rex-board   Allow edit?
error    pi           worklog / main         rate limit
working  pi           dev / main
done     claude-code  sttp / main

enter go to agent · j/k move · q close
```

- One row for each program that reports a status to Rex, as Pi and Claude Code
  do, from every session: state, program, project / tab and its message.
  Waiting comes first, then error, done, working and idle.
- **Cmd+Shift+A**, or **Agent Board** in the palette, opens the board as a
  floating pane over the current tab. `j`/`k` or the arrows move, Return goes
  to the agent's pane and closes the board, `q` closes it.
- The board follows status changes by itself.
- `rex block new dev.hrmnjt.board` opens one that stays, in a split.

## Changes

| File | Change |
| --- | --- |
| `rex/.config/rex/board.lua` | New, about 150 lines: the block type `dev.hrmnjt.board`. |
| `rex/.config/rex/init.lua` | A `rex.plugin` line, the **Agent Board** action and its key. |
| `rex/README.md` | One key row and the board's limits, inside its 120 lines. |
| `CHANGELOG.md` | One line. |

No test: the board reads statuses and moves focus, so it can neither lose data
nor cross the VM boundary.

## How it works

- Rex starts `board.lua` as a plugin: a process of its own that holds the Lua
  VM and shares nothing with `init.lua`. `rex config reload` restarts it and
  keeps its blocks.
- Plugin-level code gathers the rows: `session.attach_all`, `session.list`,
  each `session.view`, then `program_status` of every terminal. It runs on a
  `terminal.program_status_changed` or `_removed` event and on a slow timer,
  only while a board is open. A block's own callbacks cannot gather them: Rex
  limits those to the block's session.
- Each board draws the shared rows with `frame:list` and keeps its selection
  in `self.state`, which Rex saves with the block.
- Return focuses the pane with `session.focus_block`, then asks the app for
  that session and tab with `session.select`, the client action the worktree
  actions already use.
- Colours are the terminal's named ANSI colours, so the Rex theme decides them.

## Decisions for you

1. **Preview channel.** The board needs Rex Server 1.1.0-preview.2 and Rex for
   Mac 1.0.2-preview.1. An older Rex has no Lua blocks, and `init.lua` may fail
   to load at the `rex.plugin` line, taking the worktree shortcuts with it; no
   older build was tried. Proposed: update Rex first and add no version guard.
2. **Every session, or only the current one.** Proposed: every session. One
   session per project is the layout, so a board of one session shows one
   project.
3. **The key.** Proposed: Cmd+Shift+A, free in Rex's defaults and in `init.lua`.
4. **Floating, or a tab of its own.** Proposed: floating. It needs no tab, and
   a tab without a terminal fits no worktree.

## Not settled

- **The API is undocumented** and may change before 1.1 is released. What this
  plan relies on was worked out by running preview.2; the pull request lists
  what was checked.
- **Focusing a pane in another session** from the board is still to check. If
  Rex refuses, Return goes to the agent's tab, as Cmd+Shift+O does, and not to
  the exact pane.
- **Only the Mac can show** the key, how the app draws a floating plugin block,
  and `session.select` from a block's key handler.
- **Delete refuses a tab that holds a board:** it is a block that is not a
  terminal. Closing the board lifts that, so it matters only for one that
  stays.

Out of scope: the second linked post, which could not be read, and the note in
`init.lua` that Rex ships no Pi resume rule, which preview.2 now does.

## Steps

1. Finish the checks above against preview.2.
2. Add the files; run `just fmt`, `just check` and `just test`.
3. Push to this branch. The pull request lists the Mac steps: update Rex,
   `just stowall`, `rex config check`, reload, and what to try by hand.
