# AeroSpace

Tiling with a workspace per kind of app. `aerospace.toml` is commented and is
the source for bindings, gaps and routing; `alt` there is the Option key. This
is what the config cannot show.

- **Permission:** AeroSpace needs Accessibility access, under System Settings →
  Privacy & Security.
- **Reload** with `option-shift-r`. After installing JankyBorders for the first
  time, restart AeroSpace so that its startup command launches the borders.
- **Borders** mark the focused window in the selected theme's colours
  ([Themes](../THEMES.md)). AeroSpace starts them, so they have no service of
  their own; running `borders` again with other arguments changes them live.
- **The workspace indicator** is restyled from AeroSpace's menu, under
  Experimental UI Settings: pick **i3 style ordered**. The app stores that
  choice, not the tracked config, so pick it again on a new Mac.
- **`option-f`** is AeroSpace's fullscreen, not a macOS fullscreen Space.
  `option-comma` gives an accordion with the other windows' edges visible.
- **Displays:** moving a window or a workspace to the next or previous monitor
  wraps around, and no display owns fixed workspaces. Avoid
  `[workspace-to-monitor-force-assignment]`: it stops a workspace from moving.
