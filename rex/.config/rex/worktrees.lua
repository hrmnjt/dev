-- Worktree and project actions. init.lua loads this file from its own folder
-- for New, Open, Delete and Projects (Cmd+Shift+N/O/Backspace/K) and calls
-- M.action, which asks in Rex's command palette.
local M = {}
local TERMINAL = "com.superlogical.terminal"
local COMPANIONS = { ["com.superlogical.fs"] = true, ["com.superlogical.viewer"] = true }
local BASE = "main"
local function checked(value, err)
  if value == nil then error(err or "Rex returned no result", 0) end
  return value
end
local function fail(message) error(message, 0) end
local function visible(value) return (tostring(value):gsub("[%z\1-\31\127]", "?")) end
local function trim(value) return (value:gsub("^%s+", ""):gsub("%s+$", "")) end
local function line(value) return (value:gsub("\n$", "")) end
local function parent(path) return path:match("^(.*)/[^/]+$") or "/" end
local function basename(path) return path:match("([^/]+)$") or "worktree" end
local function inside(path, root) return path == root or path:sub(1, #root + 1) == root .. "/" end
local function count(set)
  local n, last = 0, nil
  for key in pairs(set) do
    n, last = n + 1, key
  end
  return n, last
end
-- A command's output, or nil and why it failed; never raises.
local function try(r, argv, options)
  local result, err = r.exec(argv, options or { timeout = 120 })
  if not result then return nil, err or "Rex returned no result" end
  if not result.ok then return nil, argv[1] .. " failed: " .. trim(result.stderr or result.stdout or "") end
  return result.stdout or ""
end
local function execute(r, argv, options) return checked(try(r, argv, options)) end
local function digest(r, value)
  local output = execute(r, { "/usr/bin/shasum", "-a", "256" }, { stdin = value, timeout = 10 })
  return checked(output:match("^(%x+)"), "Cannot hash worktree identity")
end
local function slug(r, value)
  local name = value:gsub("[^a-zA-Z0-9-]+", "-"):gsub("^-+", ""):gsub("-+$", "")
  return name ~= "" and name or "worktree-" .. digest(r, value):sub(1, 8)
end
local function readable(path)
  local file = io.open(path, "r")
  if file then file:close() end
  return file ~= nil
end
local function home_path(path)
  local home = os.getenv("HOME")
  if home and inside(path, home) then return "~" .. path:sub(#home + 1) end
  return path
end
-- A tab's name and Open's row for a worktree: its branch, or its commit.
local function label(tree) return tree.branch ~= "" and tree.branch or "detached-" .. (tree.HEAD or ""):sub(1, 8) end
-- The directory a terminal is in, from its process report.
local function cwd(process) return (process.foreground or {}).cwd or (process.child or {}).cwd end

-- Rex's command palette (rex.ui). A cancelled or timed-out prompt returns nil,
-- so the action does nothing; any other unanswered prompt stops it with why.
local Palette = {}
Palette.__index = Palette
local UNANSWERED = {
  no_client = "No Rex app could show the prompt",
  unsupported = "This Rex app can't show prompts; update it",
  busy = "Another Rex prompt is open; answer or close it first",
  failed = "Rex couldn't show the prompt",
}
function Palette.new(r) return setmetatable({ rex = r }, Palette) end
function Palette:ask(kind, spec)
  local ui = self.rex.ui
  if type(ui) ~= "table" or not ui[kind] then
    fail("This Rex can't ask in the command palette; update Rex (control API revision 17 or newer)")
  end
  local value, why, detail = ui[kind](spec)
  if value ~= nil then return value end
  if why == "cancelled" or why == "timeout" then return nil end
  fail((UNANSWERED[why] or ("Rex prompt ended: " .. visible(why))) .. (detail and (": " .. visible(detail)) or ""))
end
function Palette:input(spec) return self:ask("input", spec) end
function Palette:pick(spec) return self:ask("pick", spec) end
M.Palette = Palette

local Workflow = {}
Workflow.__index = Workflow
local GIT_ENV = { GIT_DIR = false, GIT_WORK_TREE = false, GIT_COMMON_DIR = false, GIT_INDEX_FILE = false }
local function git_argv(directory, ...)
  local argv = { "git", "-C", directory }
  for _, arg in ipairs({ ... }) do
    table.insert(argv, arg)
  end
  return argv
end
function Workflow:git(directory, ...)
  return execute(self.rex, git_argv(directory, ...), { timeout = 120, env = GIT_ENV })
end
-- Git output, or nil and Git's reason; never raises.
function Workflow:try_git(directory, ...)
  return try(self.rex, git_argv(directory, ...), { timeout = 120, env = GIT_ENV })
end
function Workflow:physical(path) return line(execute(self.rex, { "/bin/pwd", "-P" }, { cwd = path, timeout = 10 })) end
function Workflow:is_directory(path) return checked(self.rex.exec({ "/bin/test", "-d", path })).ok end
function Workflow:exists(path)
  return checked(self.rex.exec({ "/bin/test", "-e", path })).ok
    or checked(self.rex.exec({ "/bin/test", "-L", path })).ok
end
-- One shell for many directories, using only builtins: runs the script with
-- the paths as its arguments and returns what it printed for each, NUL-ended,
-- or false for an empty answer. CDPATH is cleared so `cd` prints nothing.
function Workflow:shell_all(script, paths)
  if #paths == 0 then return {} end
  local argv = { "/bin/sh", "-c", script, "sh" }
  for _, path in ipairs(paths) do
    table.insert(argv, path)
  end
  local output = execute(self.rex, argv, { timeout = 20, env = { CDPATH = false } })
  local found = {}
  for value in output:gmatch("([^%z]*)%z") do
    table.insert(found, value ~= "" and value or false)
  end
  return found
end
-- Physical paths, or false for a missing or unreadable directory.
local PHYSICAL = [[for d do
if cd -P -- "$d" 2>/dev/null; then printf '%s\0' "$PWD"; else printf '\0'; fi
done]]
function Workflow:physical_all(paths) return self:shell_all(PHYSICAL, paths) end
-- Checkout roots: the nearest physical ancestor holding .git, as Git finds it
-- (so a nested repository is its own root), or false.
local ROOTS = [[for d do r=
if cd -P -- "$d" 2>/dev/null; then p=$PWD
while :; do
if [ -e "$p/.git" ]; then r=$p; break; fi
[ "$p" = / ] && break
p=${p%/*}; [ -n "$p" ] || p=/
done
fi
printf '%s\0' "$r"
done]]
function Workflow:roots_all(paths) return self:shell_all(ROOTS, paths) end
local function parse_worktrees(raw)
  local records, record = {}, {}
  for token in (raw .. "\0"):gmatch("([^%z]*)%z") do
    if token == "" then
      if record.worktree then
        record.branch = (record.branch or ""):gsub("^refs/heads/", "")
        table.insert(records, record)
        record = {}
      end
    else
      local key, value = token:match("^(%S+) ?(.*)$")
      record[key] = value
    end
  end
  return records
end
-- Fills in each record's physical path and whether its directory exists.
function Workflow:locate(records)
  local paths = {}
  for i, record in ipairs(records) do
    paths[i] = record.worktree
  end
  local physical = self:physical_all(paths)
  for i, record in ipairs(records) do
    record.present = physical[i] and true or false
    record.path = physical[i] or record.worktree
  end
  return records
end
function Workflow:worktrees()
  local raw = self:git(self.checkout, "worktree", "list", "--porcelain", "-z")
  return self:locate(parse_worktrees(raw))
end
-- Returns nil when the user cancels the project prompt.
function Workflow.new(args, r, ui)
  local self = setmetatable({ args = args, rex = r, ui = ui or Palette.new(r), attached = {} }, Workflow)
  self.host = checked(r.call("server.status")).host_id
  -- Projects chooses its checkout after asking.
  if args.mode == "project" then return self end
  local top, err = self:try_git(args.directory, "rev-parse", "--show-toplevel")
  if not top then
    -- Deletion only ever targets the source terminal's own checkout.
    if not args.projects or args.mode == "delete" then fail(err) end
    local project = self:pick_project()
    if not project then return nil end
    if not project.present then fail("Project directory is missing: " .. visible(project.path)) end
    top = self:git(project.path, "rev-parse", "--show-toplevel")
  end
  return self:load(top)
end
function Workflow:load(top)
  self.checkout = self:physical(line(top))
  self.trees = self:worktrees()
  if not self.trees[1] or self.trees[1].bare then fail("A non-bare primary checkout is required") end
  self.primary = self.trees[1].path
  for _, tree in ipairs(self.trees) do
    if tree.path == self.checkout then return self end
  end
  fail("Current directory is not a registered worktree")
end
function Workflow:attach(session)
  if self.attached_all or self.attached[session] then return end
  if self.rex.session.attach then
    -- Scripts: API revision 7 rejects view/block/destroy requests on an
    -- unattached RPC stream with 409 "stream is not attached to session"
    -- (verified live). Attach scopes this connection; it does not select or
    -- restore the UI session.
    checked(self.rex.session.attach({ session_id = session }))
    self.attached[session] = true
  else
    -- Palette actions may lack rex.session.attach; attach_all reaches every
    -- session without joining one, and lasts only for this action.
    checked(self.rex.call("session.attach_all", { event_scope = "session" }))
    self.attached_all = true
  end
end
function Workflow:sessions()
  local live = {}
  local list = checked(self.rex.call("session.list")).sessions or {}
  for _, session in ipairs(list) do
    live[session.session_id] = session.label or session.session_id
  end
  return live
end
function Workflow:process(session, block)
  self:attach(session)
  return checked(self.rex.block.call(TERMINAL, "process", { session_id = session, block_id = block }))
end
-- A session's tabs, each with its blocks and the directories of its local
-- terminals that report one.
function Workflow:windows(session)
  self:attach(session)
  local view = checked(self.rex.session.view({ session_id = session }))
  local windows = {}
  for _, window in ipairs(view.windows or {}) do
    local item = { id = window.window_id, blocks = {}, directories = {} }
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        item.blocks[block.block_id] = true
        if block.host_id == self.host and block.creator_name == TERMINAL then
          local ok, process = pcall(self.process, self, session, block.block_id)
          local directory = ok and cwd(process)
          if directory then table.insert(item.directories, directory) end
        end
      end
    end
    table.insert(windows, item)
  end
  return windows
end
-- Every local terminal with a known directory, as its session, its tab and
-- the root of the checkout it is in (false outside any checkout).
function Workflow:terminals()
  local found, directories = {}, {}
  local live = self:sessions()
  for session in pairs(live) do
    -- Discovery is best-effort; deletion rechecks the source tab strictly.
    local ok, windows = pcall(self.windows, self, session)
    for _, window in ipairs(ok and windows or {}) do
      for _, directory in ipairs(window.directories) do
        table.insert(found, { session = session, window = window.id })
        table.insert(directories, directory)
      end
    end
  end
  local roots = self:roots_all(directories)
  for i, terminal in ipairs(found) do
    terminal.root = roots[i]
  end
  return found
end
-- For each worktree, the sessions showing it (or its tabs): id → session.
function Workflow:associations(tabs)
  local matches = {}
  for _, tree in ipairs(self.trees) do
    matches[tree.path] = {}
  end
  local terminals = self:terminals()
  for _, terminal in ipairs(terminals) do
    local found = matches[terminal.root]
    if found then found[tabs and terminal.window or terminal.session] = terminal.session end
  end
  return matches
end
function Workflow:projects()
  -- The configured list, in its own order; nothing is scanned or remembered.
  local configured, found, seen = {}, {}, {}
  for _, path in ipairs(self.args.projects or {}) do
    if type(path) ~= "string" or path:sub(1, 1) ~= "/" then
      fail("Project paths must be absolute: " .. visible(path))
    end
    table.insert(configured, path)
  end
  if #configured == 0 then fail("No projects configured; list them in the projects table in init.lua") end
  local physical = self:physical_all(configured)
  for i, path in ipairs(configured) do
    local resolved = physical[i] or path
    if not seen[resolved] then
      seen[resolved] = true
      table.insert(
        found,
        { path = resolved, name = basename(path), configured = path, present = physical[i] and true or false }
      )
    end
  end
  return found
end
-- Palette list of configured projects: open first, the current one last.
-- Returns the project, { text = typed } when typing is allowed, or nil.
function Workflow:pick_project(typing)
  local projects, matches, trees = self:projects(), {}, {}
  for _, project in ipairs(projects) do
    matches[project.path] = {}
    local raw = project.present and self:try_git(project.path, "worktree", "list", "--porcelain", "-z")
    for _, record in ipairs(parse_worktrees(raw or "")) do
      record.project = project.path
      table.insert(trees, record)
    end
  end
  -- A session showing only a worktree still counts for its project; labels
  -- are never project identity.
  self:locate(trees)
  local project_of = {}
  for _, tree in ipairs(trees) do
    project_of[tree.path] = tree.project
  end
  local terminals = self:terminals()
  for _, terminal in ipairs(terminals) do
    local project = project_of[terminal.root]
    if project then matches[project][terminal.session] = true end
  end
  local groups, by_id = { {}, {}, {} }, {}
  for _, project in ipairs(projects) do
    local sessions, group, status = matches[project.path], 2, "session closed"
    if not project.present then
      status = "missing"
    elseif sessions[self.args.source_session] then
      group, status = 3, "current session"
    elseif count(sessions) > 0 then
      group, status = 1, "session open"
    end
    by_id[project.path] = project
    table.insert(groups[group], {
      id = project.path,
      title = visible(project.name),
      subtitle = visible(project.configured),
      detail = status,
      icon = "folder",
    })
  end
  local items = {}
  for _, group in ipairs(groups) do
    for _, item in ipairs(group) do
      table.insert(items, item)
    end
  end
  -- Rex shows the title inside the filter field: keep every title short.
  local id = self.ui:pick({
    title = "Project",
    items = items,
    allow_other = typing or nil,
    placeholder = typing and "Filter, or type a checkout path" or "Not in a Git checkout; filter projects",
    confirm = "Choose project",
  })
  if type(id) == "table" then return id end
  return id ~= nil and checked(by_id[id], "Unknown project choice") or nil
end
function Workflow:focus(session, window)
  self.destination = { session_id = session, window_id = window }
  self.rex.client.queue("session.select", self.destination)
end
function Workflow:available(tree) return not tree.prunable and tree.present == true end
function Workflow:project_session()
  local sessions = {}
  for _, matches in pairs(self:associations()) do
    for session in pairs(matches) do
      sessions[session] = true
    end
  end
  local n, session = count(sessions)
  if n > 1 then
    fail("Several Rex sessions use this project; consolidate its worktree tabs into one session before opening more")
  end
  return session
end
function Workflow:create(tree)
  local session = self:project_session()
  local window = {
    window_label = label(tree):sub(1, 128),
    layout = self.rex.layout.block({ flavor = TERMINAL .. ".shell", options = { cwd = tree.path } }),
  }
  if session then
    self:attach(session)
    -- Rex makes the new tab the session's active one.
    local created = checked(self.rex.call("session.new_window", {
      session_id = session,
      window_label = window.window_label,
      layout = window.layout,
    }))
    return session, checked(created.window_id, "Rex did not return the new tab")
  end
  local label = slug(self.rex, basename(self.primary))
  for _, existing in pairs(self:sessions()) do
    if existing == label then
      label = label:sub(1, 119) .. "-" .. digest(self.rex, self.primary):sub(1, 8)
      break
    end
  end
  local created = checked(self.rex.call("session.create", {
    label = label:sub(1, 128),
    initial_windows = { window },
  }))
  return created.session_id, checked((created.initial_windows or {})[1], "Rex did not return the initial tab").window_id
end
function Workflow:open_path(path)
  self.trees = self:worktrees()
  local tree
  for _, item in ipairs(self.trees) do
    if item.path == path then tree = item end
  end
  if not tree or not self:available(tree) then fail("Worktree unavailable; repair it with Git before reopening") end
  local matches = self:associations(true)[path]
  local n, window = count(matches)
  if n > 1 then fail("Several Rex tabs use this checkout; close duplicates before proceeding") end
  local session = window and matches[window]
  if not session then
    session, window = self:create(tree)
    -- The app shows the tab when it gets the session.select queued below, as
    -- this action returns. In a session with many tabs it ignores one sent
    -- right after the tab is created, so wait half a second first.
    if self.rex.sleep then
      self.rex.sleep(0.5)
    else
      self.rex.exec({ "/bin/sleep", "0.5" }, { timeout = 5 })
    end
  end
  self:focus(session, window)
  return session
end
-- Projects (Cmd+Shift+K) switches to one listed project's primary checkout,
-- or to a typed checkout path that is used once and never saved; either way
-- it focuses that checkout's tab or opens it in the project's session.
function Workflow:project()
  local choice = self:pick_project(true)
  if choice == nil then return nil end
  if choice.text then return self:open_typed(choice.text) end
  if not choice.present then fail("Project directory is missing: " .. visible(choice.path)) end
  self:load(self:git(choice.path, "rev-parse", "--show-toplevel"))
  return self:open_path(self.primary)
end
function Workflow:open_typed(typed)
  typed = trim(typed)
  if typed == "" then return nil end
  local path = typed
  if typed == "~" or typed:sub(1, 2) == "~/" then
    path = checked(os.getenv("HOME"), "HOME is not set") .. typed:sub(2)
  end
  if path:sub(1, 1) ~= "/" then fail("Type an absolute or ~/ path: " .. visible(typed)) end
  if not self:is_directory(path) then fail("Directory not found: " .. visible(path)) end
  local top = self:try_git(path, "rev-parse", "--show-toplevel")
  if not top then fail("Not a Git checkout: " .. visible(path)) end
  self:load(top)
  return self:open_path(self.checkout)
end
function Workflow:remote_branch(branch)
  -- Only already-fetched, non-symbolic refs count. Match the whole branch name,
  -- not a suffix, and never guess between remotes (including origin).
  local refs = {}
  local raw = self:git(self.primary, "for-each-ref", "--format=%(refname)%09%(symref)", "refs/remotes")
  for row in raw:gmatch("[^\n]+") do
    local ref = row:match("^([^\t]+)\t$")
    if ref then refs[ref] = true end
  end
  local matches = {}
  local remotes = self:git(self.primary, "remote")
  for remote in remotes:gmatch("[^\n]+") do
    local ref = "refs/remotes/" .. remote .. "/" .. branch
    if refs[ref] then table.insert(matches, ref) end
  end
  if #matches > 1 then
    fail(
      "Branch matches several remotes: "
        .. table.concat(matches, ", ")
        .. ". Create its tracking branch with Git, then use Open (Cmd+Shift+O)"
    )
  end
  return matches[1]
end
function Workflow:worktree_path(branch)
  return parent(self.primary) .. "/" .. slug(self.rex, basename(self.primary)) .. "-" .. slug(self.rex, branch)
end
function Workflow:add_branch(branch, new)
  self:git(self.primary, "check-ref-format", "--branch", branch)
  self:git(self.primary, "check-ref-format", "refs/heads/" .. branch) -- no @{-1} expansion
  self.trees = self:worktrees()
  for _, tree in ipairs(self.trees) do
    if tree.branch == branch then
      if new then fail("Branch already exists; use Open (Cmd+Shift+O)") end
      return self:open_path(tree.path)
    end
  end
  local path = self:worktree_path(branch)
  if self:exists(path) then fail("Directory already exists; will not overwrite it: " .. visible(path)) end
  if new then
    local remote = self:remote_branch(branch)
    if remote then
      self:git(self.primary, "worktree", "add", "--track", "-b", branch, path, remote)
    else
      self:git(self.primary, "show-ref", "--verify", "refs/heads/" .. BASE)
      self:git(self.primary, "worktree", "add", "-b", branch, path, BASE)
    end
  else
    self:git(self.primary, "worktree", "add", path, branch)
  end
  return self:open_path(path) -- failure leaves the branch/checkout for recovery with Open
end
function Workflow:valid_branch(branch)
  return self:try_git(self.primary, "check-ref-format", "--branch", branch) ~= nil
    and self:try_git(self.primary, "check-ref-format", "refs/heads/" .. branch) ~= nil
end
function Workflow:local_branch(branch)
  return self:try_git(self.primary, "show-ref", "--verify", "--quiet", "refs/heads/" .. branch) ~= nil
end
-- New asks for a branch name until it can create one. An invalid name or an
-- occupied directory asks again with the text kept and the reason as the
-- (short) title; an existing branch offers Open. Blank or cancelled does
-- nothing. The project name sits in the placeholder and the confirm row,
-- because Rex shows the title inside the text field.
function Workflow:new_branch()
  local project = visible(basename(self.primary))
  local question = "New worktree"
  local typed
  while true do
    local answer = self.ui:input({
      title = question,
      value = typed,
      placeholder = "Branch for " .. project .. ", like type/scope/description",
      confirm = "Create in " .. project,
    })
    if answer == nil or trim(answer) == "" then return nil end
    typed = answer
    local branch = trim(answer)
    if not self:valid_branch(branch) then
      question = "Invalid name"
    elseif self:local_branch(branch) then
      self.trees = self:worktrees()
      local subtitle = "Create its worktree from the branch as it is"
      for _, tree in ipairs(self.trees) do
        if tree.branch == branch then subtitle = "Focus its worktree tab, or reopen it" end
      end
      local choice = self.ui:pick({
        title = "Branch exists",
        items = {
          { id = "open", title = "Open " .. visible(branch), subtitle = subtitle, icon = "branch" },
          { id = "rename", title = "Choose another name", subtitle = "Edit the branch name" },
        },
        confirm = "Choose",
      })
      if choice == nil then return nil end
      if choice == "open" then return self:add_branch(branch) end
      question = "New worktree"
    elseif self:exists(self:worktree_path(branch)) then
      question = "Folder exists"
    else
      return self:add_branch(branch, true)
    end
  end
end
-- Open lists the project's worktrees, each with its directory, then the local
-- branches without one, newest commit first. Return focuses the worktree's
-- tab, reopens a closed worktree with one shell, or creates the worktree for
-- a branch. Cancel does nothing.
function Workflow:open()
  local items, targets, checked_out = {}, {}, {}
  for _, tree in ipairs(self.trees) do
    local id = "worktree:" .. tree.path
    targets[id] = { path = tree.path }
    checked_out[tree.branch] = true
    table.insert(items, {
      id = id,
      title = visible(label(tree)),
      subtitle = visible(home_path(tree.path)),
      detail = not self:available(tree) and "missing" or nil,
      icon = "folder",
    })
  end
  local branches =
    self:git(self.primary, "for-each-ref", "--sort=-committerdate", "--format=%(refname:strip=2)", "refs/heads")
  for branch in branches:gmatch("[^\n]+") do
    if #items >= 2000 then break end
    if not checked_out[branch] then
      local id = "branch:" .. branch
      targets[id] = { branch = branch }
      table.insert(items, { id = id, title = visible(branch), subtitle = "no worktree", icon = "branch" })
    end
  end
  -- Rex shows the title inside the filter field: keep it short.
  local choice = self.ui:pick({
    title = "Worktrees",
    items = items,
    placeholder = "Filter worktrees and branches",
    confirm = "Open",
  })
  if choice == nil then return nil end
  local target = checked(targets[choice], "Unknown worktree choice")
  if target.path then return self:open_path(target.path) end
  return self:add_branch(target.branch)
end

-- Unfinished work Delete refuses to remove: its marker in the worktree's Git
-- directory, and its name.
local OPERATIONS = {
  { "rebase-merge/head-name", "rebase" },
  { "rebase-apply/rebasing", "rebase" },
  { "rebase-apply/applying", "am" },
  { "MERGE_HEAD", "merge" },
  { "CHERRY_PICK_HEAD", "cherry-pick" },
  { "REVERT_HEAD", "revert" },
  { "BISECT_LOG", "bisect" },
}
function Workflow:check_worktree_clean(tree)
  if not tree or tree.path == self.primary then
    return false, "Never delete the primary checkout or an unregistered directory"
  end
  if tree.locked or tree.prunable then return false, "Worktree is locked or unavailable; no tabs were closed" end
  local status = self:git(tree.path, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none")
  if status ~= "" then
    return false, "Worktree has modified, staged, or untracked files; nothing will be force-removed"
  end
  -- A stopped rebase, bisect or similar keeps its state, and any commits it
  -- has rewritten, only in this worktree's Git directory. Git removes that
  -- too, and a clean tree doesn't show it.
  local gitdir = line(self:git(tree.path, "rev-parse", "--absolute-git-dir"))
  for _, operation in ipairs(OPERATIONS) do
    if readable(gitdir .. "/" .. operation[1]) then
      return false, "Worktree has an unfinished " .. operation[2] .. "; finish or abort it first"
    end
  end
  -- Commits on a detached HEAD survive only while a branch or tag reaches them.
  if tree.branch == "" and trim(self:git(tree.path, "for-each-ref", "--count=1", "--contains", "HEAD")) == "" then
    return false, "Worktree is on a detached HEAD with commits no branch or tag keeps; create a branch first"
  end
  local index = self:git(tree.path, "ls-files", "--stage")
  for entry in index:gmatch("[^\n]+") do
    if entry:match("^160000 ") then return false, "Worktrees with submodules must be removed manually" end
  end
  return true
end
function Workflow:clean_target()
  self.trees = self:worktrees()
  local target
  for _, tree in ipairs(self.trees) do
    if tree.path == self.checkout then target = tree end
  end
  local ok, reason = self:check_worktree_clean(target)
  if not ok then fail(reason) end
  return target
end
-- Ignored files don't block `git worktree remove`, which deletes them with
-- the checkout. Names up to three for the confirmation; nil when there are none.
function Workflow:ignored(path)
  local names = {}
  local raw = self:git(path or self.checkout, "status", "--porcelain=v1", "--ignored", "--untracked-files=normal")
  for entry in raw:gmatch("[^\n]+") do
    local name = entry:match("^!! (.+)$")
    if name then table.insert(names, visible(name)) end
  end
  if #names == 0 then return nil end
  local shown = table.concat(names, ", ", 1, math.min(#names, 3))
  if #names > 3 then shown = shown .. " and " .. (#names - 3) .. " more" end
  return "deletes ignored " .. shown
end
local function agent_name(app)
  if type(app) ~= "string" or app == "" then return "Agent" end
  local lower = app:lower()
  if lower:match("^claude") then return "Claude" end
  if lower == "pi" then return "Pi" end
  if lower == "codex" then return "Codex" end
  return visible(app)
end
-- Adds the agents working or waiting in a terminal, from the program status
-- they report to Rex, to the list of programs Delete would stop.
function Workflow:agents(session, block, programs)
  local status = self.rex.block.call(TERMINAL, "program_status", { session_id = session, block_id = block })
  local records = status and status.records or {}
  for _, record in ipairs(records) do
    if record.state == "working" or record.state == "blocked" then
      local name = agent_name(record.effective_app or record.app)
      table.insert(programs, name .. (record.state == "blocked" and " (waiting)" or " (working)"))
    end
  end
end
-- Strictly inspects a tab: only local terminals (all inside checkout_path) and
-- local built-in File Browser / Viewer companion panes are allowed.
function Workflow:validate_tab(session, window_id, checkout_path)
  local directories, programs = {}, {}
  self:attach(session)
  local view = checked(self.rex.session.view({ session_id = session }))
  local found = false
  for _, window in ipairs(view.windows or {}) do
    if window.window_id == window_id then
      found = true
      for _, layer in ipairs(window.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.host_id ~= self.host then
            fail("Source tab has unknown, remote, or unrelated blocks")
          elseif COMPANIONS[block.creator_name] then
            -- Local built-in File Browser / Viewer panes close cleanly with the tab.
          elseif block.creator_name ~= TERMINAL then
            fail("Source tab has unknown, remote, or unrelated blocks")
          else
            local process = self:process(session, block.block_id)
            table.insert(directories, cwd(process) or false)
            local foreground, child = process.foreground or {}, process.child or {}
            if foreground.pid and foreground.pid ~= child.pid and foreground.name then
              table.insert(programs, visible(foreground.name))
            end
            self:agents(session, block.block_id, programs)
          end
        end
      end
    end
  end
  if not found then fail("Source tab missing") end
  if #directories == 0 then fail("Source tab has unknown terminal directories") end
  for _, directory in ipairs(directories) do
    if not directory or not inside(self:physical(directory), checkout_path) then
      fail("Source tab has unknown, remote, or unrelated terminal directories")
    end
    if self:physical(line(self:git(directory, "rev-parse", "--show-toplevel"))) ~= checkout_path then
      fail("Source tab has a terminal in another nested repository")
    end
  end
  return programs
end
-- Checks the source tab strictly: one tab, only local terminals inside this
-- checkout (plus local File Browser / Viewer panes). Returns its window, the
-- session's tab count, and the programs running in it.
function Workflow:validate_source()
  local session = self.args.source_session
  local windows = self:windows(session)
  local source
  for _, window in ipairs(windows) do
    if window.blocks[self.args.source_block] then source = window end
  end
  if not source then fail("Source tab missing") end
  local matches = self:associations(true)[self.checkout]
  local n, id = count(matches)
  if n ~= 1 or id ~= source.id or matches[id] ~= session then
    fail("Source tab missing or checkout has multiple tabs")
  end
  local programs = self:validate_tab(session, source.id, self.checkout)
  return source.id, #windows, programs
end
-- Runs `git worktree remove` detached when supported so stopping the action
-- cannot leave removal half-done. Never passes --force.
function Workflow:remove_worktree(path)
  local argv = git_argv(self.primary, "worktree", "remove", path)
  local ok, start = pcall(function() return self.rex.exec.start end)
  local handle = ok and start and start(argv, { env = GIT_ENV, detach = true }) or nil
  local result = handle and handle:wait(20)
  if not handle then result = self.rex.exec(argv, { timeout = 20, env = GIT_ENV }) end
  if not result then
    fail("Git is still removing " .. visible(path) .. " in the background; check `git worktree list` shortly")
  end
  if not result.ok then
    fail(
      "Git kept "
        .. visible(path)
        .. ": "
        .. trim(result.stderr or result.stdout or "")
        .. "\nIts tab is closed; reopen it with Open (Cmd+Shift+O)"
    )
  end
end
-- Delete asks in the palette, naming the project, branch and path, the
-- programs it will stop and any ignored files that go with the checkout;
-- Cancel comes first. It closes the worktree's tab for real before Git runs,
-- then removes the checkout with a detached `git worktree remove`, so an
-- action timeout or config reload can't leave it half-removed. The branch is
-- kept. Returns nil when cancelled.
function Workflow:delete()
  local target = self:clean_target()
  local window, _, programs = self:validate_source()
  local detached = target.branch == ""
  local branch = visible(detached and "detached " .. (target.HEAD or ""):sub(1, 8) or target.branch)
  local detail = #programs > 0 and ("stops " .. table.concat(programs, ", ")) or "closes its tab"
  local ignored = self:ignored()
  if ignored then detail = detail .. "; " .. ignored end
  local choice = self.ui:pick({
    title = "Delete",
    confirm = "Choose",
    placeholder = detached and "No branch here; another ref keeps its commit" or ("Branch " .. branch .. " is kept"),
    items = {
      { id = "cancel", title = "Cancel", subtitle = "Keep the worktree and its tab" },
      {
        id = "delete",
        title = "Delete " .. branch,
        icon = "folder",
        subtitle = visible(basename(self.primary)) .. " · " .. visible(home_path(self.checkout)),
        detail = detail,
      },
    },
  })
  if choice ~= "delete" then return nil end
  self:clean_target()
  local directory = cwd(self:process(self.args.source_session, self.args.source_block))
  if not directory or not inside(self:physical(directory), self.checkout) then
    fail("Source terminal changed directory; deletion cancelled")
  end
  local current, total = self:validate_source()
  if current ~= window then fail("Source tab changed; deletion cancelled") end
  -- Preserve a discoverable project session when removing its last worktree tab.
  local fallback
  if total == 1 then
    local primary = self.trees[1]
    if not self:available(primary) then fail("Primary checkout unavailable; no tabs were closed") end
    fallback = { self:create(primary) }
  end
  -- Not undoable: an undoable close keeps the tab's programs running.
  checked(self.rex.call("session.close_window", { session_id = self.args.source_session, window_id = window }))
  for _, remaining in ipairs(self:windows(self.args.source_session)) do
    if remaining.id == window then fail("Rex tab is still running; checkout was not removed") end
  end
  -- Git rechecks cleanliness and locks after the tab's programs stop.
  self:remove_worktree(self.checkout)
  if fallback then self:focus(fallback[1], fallback[2]) end
  return self.args.source_session
end
function Workflow:gone_branches()
  local gone = {}
  local raw =
    self:git(self.primary, "for-each-ref", "refs/heads", "--format=%(refname:short)%09%(upstream:track,nobracket)")
  for row in raw:gmatch("[^\n]+") do
    local branch, track = row:match("^([^\t]+)\t(.*)$")
    if branch and track == "gone" then gone[branch] = true end
  end
  return gone
end
function Workflow:merged_into(base_ref, branch)
  local left =
    trim(self:git(self.primary, "rev-list", "--count", "--cherry-pick", "--right-only", base_ref .. "..." .. branch))
  return left == "0", left
end
local function clean_detail(candidate)
  local parts = {}
  if #candidate.programs > 0 then
    table.insert(parts, "stops " .. table.concat(candidate.programs, ", "))
  elseif candidate.window then
    table.insert(parts, "closes its tab")
  end
  if candidate.ignored then table.insert(parts, candidate.ignored) end
  table.insert(parts, "deletes merged branch")
  return table.concat(parts, "; ")
end
-- Clean Merged finds linked worktrees whose upstream is gone and whose commits
-- are already on origin/main (or local main) via merge or rebase. Cancel comes
-- first. Each selected worktree is rechecked strictly right before closing its
-- tab, removed without --force, and its merged local branch is deleted only
-- after Git removes the checkout.
function Workflow:clean_merged()
  if trim(self:git(self.primary, "remote")) ~= "" then self:git(self.primary, "fetch", "--prune") end
  local base_ref = "refs/remotes/origin/" .. BASE
  if not self:try_git(self.primary, "show-ref", "--verify", "--quiet", base_ref) then
    base_ref = "refs/heads/" .. BASE
    self:git(self.primary, "show-ref", "--verify", "--quiet", base_ref)
  end
  local gone = self:gone_branches()
  self.trees = self:worktrees()
  local associations = self:associations(true)
  local candidates, skipped = {}, {}
  for _, tree in ipairs(self.trees) do
    if tree.path ~= self.primary and tree.branch ~= "" and tree.branch ~= BASE and gone[tree.branch] then
      local ok, reason = self:check_worktree_clean(tree)
      if not ok then
        table.insert(skipped, visible(tree.branch) .. ": " .. reason)
      else
        local merged, left = self:merged_into(base_ref, tree.branch)
        if not merged then
          table.insert(skipped, visible(tree.branch) .. ": " .. left .. " commit(s) not on " .. base_ref)
        else
          local matches = associations[tree.path] or {}
          local n, window_id = count(matches)
          if n > 1 then
            table.insert(skipped, visible(tree.branch) .. ": multiple tabs")
          else
            local programs, tab_ok, tab_err = {}, true, nil
            if n == 1 then
              tab_ok, tab_err = pcall(self.validate_tab, self, matches[window_id], window_id, tree.path)
              if tab_ok then programs = tab_err end
            end
            if not tab_ok then
              table.insert(skipped, visible(tree.branch) .. ": " .. visible(tab_err))
            else
              table.insert(candidates, {
                tree = tree,
                session = window_id and matches[window_id] or nil,
                window = window_id,
                programs = programs,
                ignored = self:ignored(tree.path),
              })
            end
          end
        end
      end
    end
  end
  if #candidates == 0 then
    if #skipped > 0 then fail("No clean merged worktrees to remove (" .. table.concat(skipped, "; ") .. ")") end
    fail("No merged worktrees with a gone upstream")
  end
  local items, by_id = {
    { id = "cancel", title = "Cancel", subtitle = "Keep all worktrees and branches" },
  }, {}
  if #candidates > 1 then
    local names = {}
    for _, c in ipairs(candidates) do
      table.insert(names, visible(c.tree.branch))
    end
    table.insert(items, {
      id = "all",
      title = "Clean all " .. #candidates .. " merged worktrees",
      subtitle = table.concat(names, ", "),
      detail = "closes tabs, removes checkouts and deletes merged branches",
    })
  end
  for _, c in ipairs(candidates) do
    local id = "one:" .. c.tree.path
    by_id[id] = c
    table.insert(items, {
      id = id,
      title = "Clean " .. visible(c.tree.branch),
      icon = "folder",
      subtitle = visible(basename(self.primary)) .. " · " .. visible(home_path(c.tree.path)),
      detail = clean_detail(c),
    })
  end
  local choice = self.ui:pick({
    title = "Clean merged",
    confirm = "Choose",
    placeholder = #skipped > 0 and (#skipped .. " kept; check cleanliness or unmerged commits")
      or ("Compared against " .. base_ref),
    items = items,
  })
  if not choice or choice == "cancel" then return nil end
  local targets = choice == "all" and candidates or { checked(by_id[choice], "Unknown worktree choice") }
  local fallback
  for _, target in ipairs(targets) do
    local path, branch = target.tree.path, target.tree.branch
    self.trees = self:worktrees()
    local current
    for _, tree in ipairs(self.trees) do
      if tree.path == path then current = tree end
    end
    local ok, reason = self:check_worktree_clean(current)
    if not ok then fail(visible(branch) .. ": " .. reason) end
    local merged, left = self:merged_into(base_ref, branch)
    if not merged then fail(visible(branch) .. ": " .. left .. " commit(s) not on " .. base_ref) end
    local matches = self:associations(true)[path] or {}
    local n, window_id = count(matches)
    if n > 1 then fail(visible(branch) .. ": multiple tabs; close duplicates before cleaning") end
    if n == 1 then
      local session = matches[window_id]
      self:validate_tab(session, window_id, path)
      local windows = self:windows(session)
      if #windows == 1 then
        local primary = self.trees[1]
        if not self:available(primary) then fail("Primary checkout unavailable; no tabs were closed") end
        fallback = { self:create(primary) }
      end
      checked(self.rex.call("session.close_window", { session_id = session, window_id = window_id }))
      for _, remaining in ipairs(self:windows(session)) do
        if remaining.id == window_id then fail("Rex tab is still running; checkout was not removed") end
      end
    end
    self:remove_worktree(path)
    self:git(self.primary, "branch", "-D", branch)
  end
  if fallback then self:focus(fallback[1], fallback[2]) end
  return self.args.source_session
end
M.Workflow = Workflow

-- Every action runs inside init.lua's own Rex action; cancelling returns nil
-- instead of raising.
local PALETTE = {
  new = "new_branch",
  open = "open",
  delete = "delete",
  project = "project",
  clean = "clean_merged",
}
function M.action(mode, args, r)
  if not PALETTE[mode] then fail("Invalid worktree action") end
  -- Projects works from any pane; the others act on the focused terminal.
  local required = mode == "project" and { "source_session" } or { "source_session", "source_block", "directory" }
  for _, name in ipairs(required) do
    if type(args[name]) ~= "string" or args[name] == "" then
      fail("Run this action from a terminal in the local Rex app")
    end
  end
  local request = { mode = mode }
  for key, value in pairs(args) do
    request[key] = value
  end
  local workflow = Workflow.new(request, r, Palette.new(r))
  if not workflow then return nil end
  workflow[PALETTE[mode]](workflow)
  return nil
end

return M
