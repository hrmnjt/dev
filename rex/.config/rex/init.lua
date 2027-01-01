-- Worktree and project actions, which programs a restart resumes, and an
-- action that applies the Rex app's appearance preferences.

-- Projects for Cmd+Shift+K, and for New/Open outside a Git checkout. List
-- primary checkouts in the order you want them; `~/` is your home directory.
local projects = {
  "~/code/github.com/hrmnjt/dev",
  "~/code/github.com/hrmnjt/sttp",
  "~/code/github.com/hrmnjt/worklog",
  "~/code/github.com/hrmnjt/assistant",
  "~/code/work/doh/CoreDataEngineering",
}

-- Session Restore brings sessions, tabs and panes back after a Rex server
-- restart. Resume only Claude Code and Pi, and only in projects under ~/code;
-- agents not used here never resume. Other panes come back as shells.
rex.set("resume.trust.claude.dir", "~/code")
rex.set("resume.trust.pi.dir", "~/code")
for _, agent in ipairs({ "codex", "opencode", "gemini", "copilot", "crush", "vibe" }) do
  rex.set("resume.trust." .. agent, false)
end

-- The actions load worktrees.lua from this file's own folder, so trying a
-- branch's copy with `rex do <checkout>/rex/.config/rex/init.lua --action ...`
-- never runs the deployed one.
local here = (debug.getinfo(1, "S").source or ""):gsub("^@", ""):match("^(/.*)/[^/]+$")

local function checked(value, err)
  if not value then error(err or "Rex returned no result", 0) end
  return value
end

local function expanded_projects(home)
  local expanded = {}
  for i, path in ipairs(projects) do
    expanded[i] = path:sub(1, 2) == "~/" and home .. path:sub(2) or path
  end
  return expanded
end

local function terminal_directory(ctx)
  if not ctx.block_id then error("Run this action from a terminal in the local Rex app", 0) end
  local status = checked(rex.call("server.status"))
  local view = checked(rex.session.view({ session_id = ctx.session_id }))
  local local_terminal = false
  for _, window in ipairs(view.windows or {}) do
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.block_id == ctx.block_id then
          local_terminal = block.host_id == status.host_id and block.creator_name == "com.superlogical.terminal"
        end
      end
    end
  end
  if not local_terminal then error("Worktree actions require a local terminal block", 0) end
  local process = checked(rex.block.call("com.superlogical.terminal", "process", {
    session_id = ctx.session_id,
    block_id = ctx.block_id,
  }))
  local directory = (process.foreground or {}).cwd or (process.child or {}).cwd
  if not directory or directory:sub(1, 1) ~= "/" then
    error("Cannot determine this terminal's directory; try from a shell prompt", 0)
  end
  return directory
end

-- Every action asks in the command palette inside this action, so none needs
-- a menu session, fzf, or Remote Control. Never wrap this in pcall: Rex
-- refuses prompts there.
local function palette_action(mode, ctx)
  if not ctx.session_id then error("Run this action from a terminal in the local Rex app", 0) end
  -- Projects works from any pane; the others act on the focused terminal's checkout.
  local directory = mode ~= "project" and terminal_directory(ctx) or nil
  local module = here and (here .. "/worktrees.lua")
  local file = module and io.open(module, "r")
  if not file then error("Deploy rex/worktrees.lua with just stowall first", 0) end
  file:close()
  local worktrees = dofile(module)
  worktrees.action(mode, {
    directory = directory,
    source_session = ctx.session_id,
    source_block = ctx.block_id,
    -- Delete only ever acts on the focused terminal's own checkout.
    projects = mode ~= "delete" and expanded_projects(assert(os.getenv("HOME"), "HOME is not set")) or nil,
  }, rex)
end

-- The Rex app's own settings, applied by "Apply Appearance Preferences" in the
-- command palette without quitting Rex. Each is a client.setting.* action of
-- Rex for Mac (`rex -C <app> actions` lists their arguments).
local appearance = {
  -- JetBrains Mono Nerd Font, Regular, 18 pt; the font cask is in Brewfile.
  { "client.setting.terminal.typography.font", { value = "JetBrainsMono Nerd Font Mono" } },
  { "client.setting.terminal.typography.style", { value = "Regular" } },
  { "client.setting.terminal.typography.size", { value = 18 } },
  { "client.setting.terminal.advanced_fonts.smoothing", { value = true } },
  { "client.setting.terminal.advanced_fonts.ligatures", { value = true } },
  -- Improve contrast, keep Pi/Neovim colors, and use sRGB rather than P3.
  { "client.setting.terminal.colors.contrast", { value = true } },
  { "client.setting.terminal.colors.palette", { value = false } },
  { "client.setting.terminal.colors.display_p3", { value = false } },
  -- Copy a mouse selection to the clipboard; keep the theme's selection colors.
  { "client.setting.terminal.selection.copy_on_select", { value = true } },
  { "client.setting.terminal.selection.background", { value = "theme" } },
  { "client.setting.terminal.selection.foreground", { value = "theme" } },
  -- Balance splits; click to focus panes; confirm close only when active.
  { "client.setting.interface.splits_focus.autobalance", { value = true } },
  { "client.setting.interface.splits_focus.focus_follows_mouse", { value = false } },
  { "client.setting.interface.undo_close.confirm", { value = "automatic" } },
  -- Allow notifications without Rex's extra program-activity sounds.
  { "client.setting.notifications.macos.terminal_notifications", { value = true } },
  { "client.setting.notifications.activity.system_notifications", { value = true } },
  { "client.setting.notifications.activity.sounds", { value = false } },
}
-- The theme file for `just theme`'s one-line selection (THEMES.md): Nord when it
-- says nord, otherwise Gruvbox.
local function selected_theme()
  local state = os.getenv("XDG_STATE_HOME")
  if not state or state == "" then state = checked(os.getenv("HOME"), "HOME is not set") .. "/.local/state" end
  local file = io.open(state .. "/hrmnjt-dev/theme", "r")
  local theme = file and file:read("*l")
  if file then file:close() end
  return theme == "nord" and "nord" or "gruvbox-dark-hard"
end
-- Queued client actions run in the app that ran this action once it returns,
-- so this needs no Remote Control.
rex.action({
  name = "appearance_apply",
  title = "Apply Appearance Preferences",
  category = "Appearance",
  run = function()
    local name = selected_theme()
    local theme = here and (here .. "/themes/" .. name)
    local file = theme and io.open(theme, "r")
    if not file then error("Deploy rex/themes/" .. name .. " with just stowall first", 0) end
    file:close()
    -- Dark appearance with the selected theme; importing a theme also selects it.
    rex.client.queue("client.appearance.switch_mode", { mode = "dark" })
    rex.client.queue("client.theme.import", { path = theme })
    for _, setting in ipairs(appearance) do
      rex.client.queue(setting[1], setting[2])
    end
  end,
})

-- Navigate Rex's own pickers with j/k without touching terminal Ctrl keys.
for _, mode in ipairs({ "switcher", "palette", "activity" }) do
  rex.bind(mode .. "/j", "client.list.next")
  rex.bind(mode .. "/k", "client.list.previous")
end

-- Toggle, switch or open a running Gondolin VM's loopback preview port from
-- any pane (Mac or iOS). Uses the host agent-vm CLI; VMs stay isolated.
local function ask_ui(kind, spec)
  local ui = rex.ui
  if type(ui) ~= "table" or not ui[kind] then error("This Rex can't ask in the command palette; update Rex", 0) end
  local value, why, detail = ui[kind](spec)
  if value ~= nil then return value end
  if why == "cancelled" or why == "timeout" then return nil end
  error("Rex prompt ended: " .. tostring(why) .. (detail and (": " .. tostring(detail)) or ""), 0)
end

local function trim(value) return (value:gsub("^%s+", ""):gsub("%s+$", "")) end
local function basename(path) return path:match("([^/]+)$") or path end
local function inside(path, root) return path == root or path:sub(1, #root + 1) == root .. "/" end

local function home_path(path, home)
  if home and inside(path, home) then return "~" .. path:sub(#home + 1) end
  return path
end

local function run_agent_vm(argv)
  local env
  if type(rex.exec.login_path) == "function" then
    local path = rex.exec.login_path()
    if type(path) == "string" and path ~= "" then env = { PATH = path } end
  end
  local result, err = rex.exec(argv, { timeout = 10, env = env })
  if not result then error(err or "Rex returned no result", 0) end
  if not result.ok then
    local msg = trim(result.stderr or result.stdout or "")
    error(msg ~= "" and msg or "agent-vm preview failed", 0)
  end
  return result.stdout or ""
end

local function list_preview_vms(agent_vm)
  local output = run_agent_vm({ agent_vm, "preview" })
  local vms = {}
  for row in output:gmatch("[^\n]+") do
    local id, agent, workspace, state =
      row:match("^([0-9a-f]+)  ([^ ]+)  (.+)  (off|http://127%.0%.0%.1:%d+/ %(guest :%d+%))$")
    if id then
      local url, port = state:match("^(http://127%.0%.0%.1:%d+/) %(guest :(%d+)%)$")
      table.insert(vms, {
        id = id,
        agent = agent,
        workspace = workspace,
        active = url ~= nil,
        url = url,
        port = port,
      })
    end
  end
  return vms
end

local function enable_preview(agent_vm, vm)
  local answer = ask_ui("input", {
    title = "Preview port",
    placeholder = "Guest port for " .. vm.agent .. " (e.g. 3000)",
    confirm = "Enable preview",
  })
  if answer == nil or trim(answer) == "" then return end
  local port = trim(answer)
  local out = run_agent_vm({ agent_vm, "preview", port, "--vm", vm.id })
  local url = out:match("(http://127%.0%.0%.1:%d+/)")
  if not url then return end
  local next_step = ask_ui("pick", {
    title = "Preview ready",
    confirm = "Choose",
    items = {
      { id = "open", title = "Open " .. url, subtitle = "guest :" .. port .. " · " .. vm.agent },
      { id = "done", title = "Done", subtitle = "Leave preview running" },
    },
  })
  if next_step == "open" then rex.client.queue("client.url.open", { url = url }) end
end

local function preview_action(ctx)
  local home = checked(os.getenv("HOME"), "HOME is not set")
  local agent_vm = home .. "/.local/bin/agent-vm"
  local vms = list_preview_vms(agent_vm)
  if #vms == 0 then error("No running agent VMs", 0) end

  local ok_dir, cwd = pcall(terminal_directory, ctx)
  if ok_dir and cwd then
    table.sort(vms, function(a, b)
      local am = inside(cwd, a.workspace)
      local bm = inside(cwd, b.workspace)
      if am ~= bm then return am end
      return a.workspace < b.workspace
    end)
  end

  local vm = vms[1]
  if #vms > 1 then
    local items, by_id = {}, {}
    for _, item in ipairs(vms) do
      by_id[item.id] = item
      table.insert(items, {
        id = item.id,
        title = item.agent .. " · " .. basename(item.workspace),
        subtitle = home_path(item.workspace, home),
        detail = item.active and ("guest :" .. item.port .. " → " .. item.url) or "preview off",
      })
    end
    local picked = ask_ui("pick", {
      title = "VM Preview",
      placeholder = "Choose a running agent VM",
      confirm = "Choose",
      items = items,
    })
    if not picked then return end
    vm = checked(by_id[picked], "Unknown VM choice")
  end

  if not vm.active then
    enable_preview(agent_vm, vm)
    return
  end

  local choice = ask_ui("pick", {
    title = "VM Preview",
    confirm = "Choose",
    items = {
      { id = "off", title = "Turn preview off", subtitle = vm.agent .. " · guest :" .. vm.port },
      { id = "open", title = "Open " .. vm.url, subtitle = "Open in browser on this device" },
      { id = "switch", title = "Switch guest port", subtitle = "Change from :" .. vm.port },
    },
  })
  if choice == "off" then
    run_agent_vm({ agent_vm, "preview", "off", "--vm", vm.id })
  elseif choice == "open" then
    rex.client.queue("client.url.open", { url = vm.url })
  elseif choice == "switch" then
    enable_preview(agent_vm, vm)
  end
end

rex.action({
  name = "agent_vm_preview",
  title = "Toggle VM Preview",
  category = "Agent VMs",
  run = preview_action,
})
rex.bind("cmd+shift+v", "agent_vm_preview")

-- Cmd shortcuts never reach terminal programs, so every Ctrl key stays theirs.
for _, item in ipairs({
  { "new", "cmd+shift+n", "Create Worktree", "worktree_new" },
  { "open", "cmd+shift+o", "Open Worktree or Branch", "worktree_open" },
  { "delete", "cmd+shift+backspace", "Delete Current Worktree", "worktree_delete" },
  { "project", "cmd+shift+k", "Open a Project or Path", "project_switch" },
}) do
  local mode = item[1]
  rex.action({
    name = item[4],
    title = item[3],
    category = "Worktrees",
    run = function(ctx) palette_action(mode, ctx) end,
  })
  rex.bind(item[2], item[4])
end
