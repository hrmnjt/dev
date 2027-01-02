-- What the worktree actions must never get wrong: Delete's refusals, and the
-- Git state New and Open leave behind. Real Git in disposable fixtures; Rex's
-- sessions, tabs and palette are mocked. Runs in Rex's own Lua runtime or
-- under LuaJIT with runtime.lua: root=<repository> fixture=<empty scratch dir>.
local real, real_open, real_dofile = rex, io.open, dofile
local root = assert(real.args.root, "pass root=the-repository-path")
local fixture_root = assert(real.args.fixture, "pass fixture=an-empty-scratch-directory")
local TERMINAL = "com.superlogical.terminal"

-- init.lua: every action hands worktrees.lua the focused local terminal, and
-- refuses anything else before the module runs.
local wiring = { actions = {}, calls = {}, deployed = true, host = "local", directory = "/repo with spaces" }
io.open = function()
  if wiring.deployed then return { close = function() end } end
end
rex = {
  action = function(action) wiring.actions[action.name] = action end,
  bind = function() end,
  set = function() end,
  match = {},
  call = function(method)
    assert(method == "server.status", "unexpected operation: " .. method)
    return { host_id = "local" }
  end,
  session = {
    view = function()
      local block = { block_id = "block", host_id = wiring.host, creator_name = TERMINAL }
      return { windows = { { layers = { { blocks = { block } } } } } }
    end,
  },
  block = { call = function() return { foreground = { cwd = wiring.directory } } end },
  client = { queue = function() error("a worktree action queued a client action before its module ran") end },
}
dofile = function(path)
  if not path:match("/worktrees%.lua$") then return real_dofile(path) end
  wiring.loaded = path
  return { action = function(mode, args) table.insert(wiring.calls, { mode = mode, args = args }) end }
end
real_dofile(root .. "/rex/.config/rex/init.lua")
local context = { session_id = "source", block_id = "block" }
local modes = {
  worktree_new = "new",
  worktree_open = "open",
  worktree_delete = "delete",
  project_switch = "project",
  worktree_clean = "clean",
}
for name, mode in pairs(modes) do
  wiring.actions[name].run(context)
  local call = table.remove(wiring.calls)
  assert(
    call.mode == mode and wiring.loaded == root .. "/rex/.config/rex/worktrees.lua",
    "the module beside init.lua runs"
  )
  assert(call.args.source_session == "source" and call.args.source_block == "block")
  -- Projects never reads the focused terminal's directory; Delete never offers projects.
  assert(call.args.directory == (mode ~= "project" and wiring.directory or nil))
  assert((call.args.projects == nil) == (mode == "delete"), name)
end
local function refused(ctx, names)
  for _, name in ipairs(names) do
    assert(not pcall(wiring.actions[name].run, ctx), name .. " must refuse")
  end
  assert(#wiring.calls == 0, "a refused action reached the module")
end
local terminal_actions = { "worktree_new", "worktree_open", "worktree_delete", "worktree_clean" }
refused({}, { "worktree_new", "worktree_open", "worktree_delete", "project_switch", "worktree_clean" }) -- no session
refused({ session_id = "source" }, terminal_actions) -- no terminal block
wiring.host = "remote"
refused(context, terminal_actions)
wiring.actions.project_switch.run({ session_id = "source" }) -- Projects works from any pane
assert(table.remove(wiring.calls).mode == "project")
wiring.host, wiring.directory = "local", nil
refused(context, terminal_actions) -- the terminal's directory is unknown
wiring.directory, wiring.deployed = "/repo with spaces", false
refused(context, { "worktree_new", "worktree_open", "worktree_delete", "project_switch", "worktree_clean" })
rex, io.open, dofile = real, real_open, real_dofile

local core = dofile(root .. "/rex/.config/rex/worktrees.lua")
local function execute(argv, options)
  local result = assert(real.exec(argv, options))
  assert(result.ok, (result.stderr or "") .. " [" .. table.concat(argv, " ") .. "]")
  return result.stdout
end
local function git(directory, ...) return core.Workflow.git({ rex = real }, directory, ...) end
local function head(directory, ref) return (git(directory, "rev-parse", ref or "HEAD"):gsub("\n$", "")) end
local function write(path, content)
  local file = assert(io.open(path, "w"))
  assert(file:write(content))
  file:close()
end
local function read(path)
  local file = assert(io.open(path, "r"))
  local data = file:read("*a")
  file:close()
  return data
end
local function contains(value, text)
  assert(tostring(value):find(text, 1, true), tostring(value) .. " does not contain " .. text)
end
local function fails(fn, text)
  local ok, err = pcall(fn)
  assert(not ok, "expected a refusal: " .. text)
  contains(err, text)
end

-- Rex as a palette action sees it. Each session has one tab, "<session>-tab",
-- with a terminal per entry of paths[session] (false: directory unknown), plus
-- the tabs the actions create.
local function fake(primary)
  local f = {
    live = { source = "main" },
    paths = { source = { primary } },
    tabs = {},
    created = {},
    closed = {},
    targets = {},
    attached = {},
    process_failures = {},
    status = {},
    foreground = {},
  }
  -- No rex.session.attach: palette actions reach sessions with attach_all.
  local r = { exec = real.exec, layout = real.layout, session = {}, block = {}, client = {}, sleep = function() end }
  f.rex = r
  local function attached(session) return f.attached_all or f.attached[session] end
  function r.session.view(args)
    assert(attached(args.session_id), "missing native session attachment")
    local windows = {}
    if f.paths[args.session_id] then
      local blocks = {}
      for i in ipairs(f.paths[args.session_id]) do
        table.insert(blocks, { block_id = tostring(i), host_id = "local", creator_name = TERMINAL })
      end
      if f.foreign_block and args.session_id == "source" then table.insert(blocks, f.foreign_block) end
      table.insert(windows, { window_id = args.session_id .. "-tab", layers = { { blocks = blocks } } })
    end
    for _, tab in ipairs(f.tabs[args.session_id] or {}) do
      table.insert(windows, tab)
    end
    return { windows = windows }
  end
  function r.block.call(creator, method, args)
    assert(creator == TERMINAL and attached(args.session_id), "missing native session attachment")
    local key = args.session_id .. ":" .. args.block_id
    if method == "program_status" then return { records = f.status[key] or {} } end
    assert(method == "process")
    if f.process_failures[key] then return nil, "terminal process failed" end
    for _, tab in ipairs(f.tabs[args.session_id] or {}) do
      if tab.block_id == args.block_id then return { foreground = { cwd = tab.path } } end
    end
    local directory = args.block_id == "1" and f.block_override
      or (f.paths[args.session_id] or {})[tonumber(args.block_id) or 1]
    local program = f.foreground[key]
    if not program then return { foreground = { cwd = directory or nil } } end
    return {
      foreground = { cwd = directory, pid = 200, name = program },
      child = { cwd = directory, pid = 100, name = "zsh" },
    }
  end
  function r.client.queue(action, args)
    assert(action == "session.select")
    table.insert(f.targets, args)
  end
  local function new_tab(session, window)
    if f.create_failure then return nil, "creation failed" end
    local id = "window-" .. (#f.created + 1)
    local block = { block_id = id .. "-block", host_id = "local", creator_name = TERMINAL }
    local tab = { window_id = id, block_id = block.block_id, path = window.layout.block.options.cwd }
    tab.layers = { { blocks = { block } } }
    f.tabs[session] = f.tabs[session] or {}
    table.insert(f.tabs[session], tab)
    table.insert(f.created, { session = session, window = id, block = block.block_id, path = tab.path })
    return { window_id = id }
  end
  function r.call(method, args)
    if method == "server.status" then return { host_id = "local" } end
    if method == "session.list" then
      local sessions = {}
      for id, label in pairs(f.live) do
        table.insert(sessions, { session_id = id, label = label })
      end
      return { sessions = sessions }
    end
    if method == "session.attach_all" then
      f.attached_all = true
      return {}
    end
    if method == "session.create" then
      local tab, err = new_tab("session-" .. (#f.created + 1), args.initial_windows[1])
      if not tab then return nil, err end
      f.live[f.created[#f.created].session] = args.label
      return { session_id = f.created[#f.created].session, initial_windows = { tab } }
    end
    assert(attached(args.session_id), "missing native session attachment")
    if method == "session.new_window" then return new_tab(args.session_id, args) end
    assert(method == "session.close_window", "unexpected operation: " .. method)
    if f.stuck then return {} end -- Rex answers, but the tab stays
    if args.window_id == args.session_id .. "-tab" then
      f.paths[args.session_id] = nil
    else
      for i, tab in ipairs(f.tabs[args.session_id] or {}) do
        if tab.window_id == args.window_id then
          table.remove(f.tabs[args.session_id], i)
          break
        end
      end
    end
    table.insert(f.closed, args)
    if f.after_close then f.after_close() end
    return {}
  end
  return f
end
-- Scripted rex.ui: each prompt takes the next answer. A string is the typed
-- text, or the title or id of the row to pick; false cancels; a function gets
-- the prompt and answers as Rex would.
local function palette(f, answers)
  local function respond(kind, spec)
    assert(#answers > 0, "unexpected " .. kind .. " prompt: " .. spec.title)
    local answer = table.remove(answers, 1)
    if type(answer) == "function" then return answer(spec) end
    if answer == false then return nil, "cancelled" end
    if kind == "input" then return answer end
    for _, item in ipairs(spec.items) do
      if item.title == answer or item.id == answer then return item.id end
    end
    error("no palette row matches " .. answer)
  end
  f.server.rex.ui = {
    input = function(spec) return respond("input", spec) end,
    pick = function(spec) return respond("pick", spec) end,
  }
end
local number = 0
local function fixture()
  number = number + 1
  local f = { primary = fixture_root .. "/case-" .. number .. "/repo with spaces" }
  execute({ "/bin/mkdir", "-p", f.primary })
  f.primary = execute({ "/bin/pwd", "-P" }, { cwd = f.primary }):gsub("\n$", "")
  f.root = f.primary:match("^(.*)/[^/]+$")
  git(f.primary, "init", "-b", "main")
  git(f.primary, "config", "user.name", "Fixture")
  git(f.primary, "config", "user.email", "fixture@example.invalid")
  write(f.primary .. "/tracked", "base\n")
  git(f.primary, "add", "tracked")
  git(f.primary, "commit", "-m", "fixture")
  f.base = head(f.primary)
  f.server = fake(f.primary)
  -- Runs an action from the source tab's first terminal, as init.lua would.
  function f:action(mode, directory, extra)
    local args = { directory = directory or self.primary, source_session = "source", source_block = "1" }
    for key, value in pairs(extra or {}) do
      args[key] = value
    end
    return core.action(mode, args, self.server.rex)
  end
  -- Another repository, with one commit that the fixture's does not share.
  function f:repo(name)
    local path = self.root .. "/" .. name
    execute({ "/bin/mkdir", "-p", path })
    git(path, "init", "-b", "main")
    git(
      path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      name
    )
    return path
  end
  -- A fetched remote that has the branch.
  function f:remote(name, branch)
    local path = self:repo("remote-" .. name)
    git(path, "branch", branch)
    git(self.primary, "remote", "add", name, path)
    git(self.primary, "fetch", name)
    return path
  end
  function f:linked(branch)
    local path = self.root .. "/repo-with-spaces-" .. (branch or "feature-a")
    git(self.primary, "worktree", "add", "-b", branch or "feature-a", path, "main")
    return path
  end
  -- A linked worktree with the source tab's one terminal in it.
  function f:worktree()
    local path = self:linked()
    self.server.paths.source = { path }
    return path
  end
  -- Runs Delete, answering its confirmation (false cancels) after an optional
  -- hook, and keeps the prompt for checks.
  function f:delete(path, answer, hook)
    palette(self, {
      function(spec)
        self.confirmation = spec
        if hook then hook() end
        if answer == false then return nil, "cancelled" end
        return "delete"
      end,
    })
    return self:action("delete", path)
  end
  function f:trees()
    local _, n = git(self.primary, "worktree", "list", "--porcelain", "-z"):gsub("worktree ", "")
    return n
  end
  return f
end
-- Delete must refuse with this reason, close no tab and keep every worktree.
local function refuses(f, path, reason, hook)
  local trees = f:trees()
  fails(function() f:delete(path, true, hook) end, reason)
  assert(#f.server.closed == 0 and f:trees() == trees, "refused (" .. reason .. "), yet a tab or checkout is gone")
end
local tests = {}
local function test(name, fn) table.insert(tests, { name, fn }) end

-- New and Open: the Git state they leave behind ------------------------------
test("New starts from local main, not from the primary checkout's HEAD", function(f)
  git(f.primary, "checkout", "-b", "other")
  write(f.primary .. "/tracked", "other\n")
  git(f.primary, "commit", "-am", "other")
  palette(f, { "feature-a" })
  f:action("new")
  local created = f.server.created[1]
  assert(#f.server.created == 1 and created.session == "source" and head(created.path) == f.base)
end)
test("New tracks the one fetched remote branch of that name, whatever Git's defaults", function(f)
  f:remote("upstream", "feat/rex/example")
  git(f.primary, "config", "branch.autoSetupMerge", "false")
  git(f.primary, "branch", "-m", "main", "other") -- local main is not needed for this
  palette(f, { "feat/rex/example" })
  f:action("new")
  local path = f.server.created[1].path
  assert(head(path) == head(f.primary, "refs/remotes/upstream/feat/rex/example") and head(path) ~= f.base)
  assert(git(path, "rev-parse", "--symbolic-full-name", "@{upstream}") == "refs/remotes/upstream/feat/rex/example\n")
end)
test("New refuses a name that several remotes have, and creates nothing", function(f)
  f:remote("origin", "feature-a")
  f:remote("upstream", "feature-a")
  palette(f, { "feature-a" })
  fails(function() f:action("new") end, "several remotes")
  assert(f:trees() == 1 and git(f.primary, "for-each-ref", "refs/heads/feature-a") == "")
end)
test("New matches the whole remote branch name, skips symbolic refs and never fetches", function(f)
  local remote = f:remote("origin", "other/feature-a")
  git(f.primary, "symbolic-ref", "refs/remotes/origin/feature-a", "refs/remotes/origin/other/feature-a")
  git(remote, "branch", "feature-b") -- on the server only
  palette(f, { "feature-a" })
  f:action("new")
  palette(f, { "feature-b" })
  f:action("new")
  assert(head(f.server.created[1].path) == f.base and head(f.server.created[2].path) == f.base)
  assert(git(f.primary, "for-each-ref", "refs/remotes/origin/feature-b") == "")
end)
test("New never resets an existing branch; opening it takes the branch as it is", function(f)
  f:remote("origin", "feature-a")
  git(f.primary, "branch", "feature-a", "main")
  palette(f, { "feature-a", false })
  f:action("new")
  assert(f:trees() == 1)
  palette(f, { "feature-a", "open" })
  f:action("new")
  assert(f:trees() == 2 and head(f.primary, "feature-a") == f.base)
end)
test("New puts a branch in a sibling directory named after it, and keeps the name", function(f)
  palette(f, { "  feat/rex/example  " })
  f:action("new")
  local path = f.server.created[1].path
  assert(path == f.root .. "/repo-with-spaces-feat-rex-example", path)
  assert(git(path, "symbolic-ref", "--short", "HEAD") == "feat/rex/example\n")
end)
test("names Git would read as options or expansions create nothing", function(f)
  for _, name in ipairs({ "--force", "a..b", "trailing/", "a;touch bad", "@{-1}", "HEAD" }) do
    palette(f, { name, false })
    f:action("new")
  end
  assert(f:trees() == 1 and git(f.primary, "for-each-ref", "--format=%(refname)", "refs/heads") == "refs/heads/main\n")
end)
test("an occupied directory is never overwritten, for a new branch or an existing one", function(f)
  local occupied = f.root .. "/repo-with-spaces-feature-a"
  execute({ "/bin/mkdir", occupied })
  write(occupied .. "/keep", "keep")
  palette(f, { "feature/a", false }) -- New asks for another name
  f:action("new")
  assert(git(f.primary, "for-each-ref", "refs/heads/feature/a") == "")
  git(f.primary, "branch", "feature/a")
  palette(f, { "feature/a" }) -- Open's row for the branch
  fails(function() f:action("open") end, "will not overwrite")
  assert(read(occupied .. "/keep") == "keep" and f:trees() == 1)
end)
test("blank, cancelled and timed-out prompts do nothing", function(f)
  local timeout = function() return nil, "timeout" end
  for _, answer in ipairs({ "", "   ", false, timeout }) do
    palette(f, { answer })
    f:action("new")
  end
  for _, answer in ipairs({ false, timeout }) do
    palette(f, { answer })
    f:action("open")
    palette(f, { answer }) -- the project prompt, outside Git
    f:action("new", f.root, { projects = { f.primary } })
  end
  assert(f:trees() == 1 and #f.server.created == 0 and #f.server.targets == 0)
end)
test("without local main or a remote branch, New creates nothing", function(f)
  git(f.primary, "branch", "-m", "main", "other")
  palette(f, { "feature-a" })
  fails(function() f:action("new") end, "refs/heads/main")
  assert(f:trees() == 1)
end)
test("outside Git, New branches from the chosen project's local main", function(f)
  local other = f:repo("host/owner/other")
  palette(f, { "other", "feature-b" })
  f:action("new", f.root, { projects = { f.primary, other } })
  local path = f.server.created[1].path
  assert(path == f.root .. "/host/owner/other-feature-b" and head(path) == head(other, "main"))
end)
test("Open focuses a worktree's tab, reopens a closed one, and adds a branch's worktree as it is", function(f)
  local path = f:linked()
  git(f.primary, "branch", "local-only")
  palette(f, { "main" })
  f:action("open")
  assert(#f.server.created == 0 and f.server.targets[1].window_id == "source-tab")
  palette(f, { "feature-a" })
  f:action("open")
  assert(#f.server.created == 1 and f.server.created[1].path == path)
  palette(f, { "local-only" })
  f:action("open")
  assert(f:trees() == 3 and head(f.server.created[2].path) == f.base)
end)
test("a script, which has rex.session.attach, attaches to each session it reads", function(f)
  local path = f:linked()
  f.server.live.manual, f.server.paths.manual = "manual", { path }
  f.server.rex.session.attach = function(args)
    f.server.attached[args.session_id] = true
    return {}
  end
  palette(f, { "feature-a" })
  f:action("open")
  assert(not f.server.attached_all and f.server.targets[1].session_id == "manual")
end)

-- Delete: what it refuses, and what it removes -------------------------------
test("Delete never removes the primary checkout, whatever its branch", function(f)
  git(f.primary, "checkout", "-b", "other")
  refuses(f, f.primary, "primary checkout")
end)
test("Delete never offers the project list", function(f)
  palette(f, {})
  fails(function() f:action("delete", f.root, { projects = { f.primary } }) end, "not a git repository")
end)
test("modified, staged and untracked files block Delete", function(f)
  local path = f:worktree()
  for _, kind in ipairs({ "modified", "staged", "untracked" }) do
    write(path .. (kind == "untracked" and "/untracked" or "/tracked"), "keep")
    if kind == "staged" then git(path, "add", "tracked") end
    refuses(f, path, "modified, staged, or untracked")
    git(path, "reset", "--hard", "HEAD") -- fixture only
  end
  assert(read(path .. "/untracked") == "keep")
end)
test("an unfinished rebase or bisect blocks Delete even when the tree is clean", function(f)
  local path = f:worktree()
  write(path .. "/tracked", "one\n")
  git(path, "commit", "-am", "one")
  write(path .. "/tracked", "two\n")
  git(path, "commit", "-am", "two")
  local tip = head(path)
  -- Stop at the first commit to edit it: clean tree, detached HEAD, state in the Git directory.
  git(path, "-c", "sequence.editor=sed -i.bak -e '1s/^pick/edit/'", "rebase", "-i", "HEAD~2")
  assert(git(path, "status", "--porcelain=v1") == "", "the stopped rebase leaves a clean tree")
  refuses(f, path, "unfinished rebase")
  git(path, "rebase", "--abort")
  git(path, "bisect", "start")
  refuses(f, path, "unfinished bisect")
  git(path, "bisect", "reset")
  f:delete(path)
  assert(f:trees() == 1 and head(f.primary, "feature-a") == tip)
end)
test("a detached HEAD blocks Delete until a branch or tag keeps its commits", function(f)
  local path = f:worktree()
  git(path, "checkout", "--detach")
  write(path .. "/tracked", "loose\n")
  git(path, "commit", "-am", "loose")
  local loose = head(path)
  refuses(f, path, "detached HEAD")
  git(f.primary, "branch", "rescued", loose)
  f:delete(path)
  assert(f:trees() == 1 and head(f.primary, "rescued") == loose)
end)
test("locked worktrees and worktrees with submodules are left to Git", function(f)
  local path = f:worktree()
  git(f.primary, "worktree", "lock", path)
  refuses(f, path, "locked")
  git(f.primary, "worktree", "unlock", path)
  git(path, "update-index", "--add", "--cacheinfo", "160000," .. f.base .. ",submodule")
  git(path, "commit", "-m", "fixture gitlink")
  execute({ "/bin/mkdir", path .. "/submodule" })
  refuses(f, path, "submodules")
end)
test("Delete refuses a tab it cannot vouch for", function(f)
  local path = f:worktree()
  local nested = path .. "/nested"
  write(f.primary .. "/.git/info/exclude", "nested/\n")
  execute({ "/bin/mkdir", nested })
  git(nested, "init", "-b", "main")
  for _, case in ipairs({
    { f.primary, "unrelated" }, -- a terminal somewhere else
    { false, "unknown, remote" }, -- a terminal whose directory Rex does not know
    { nested, "nested repository" }, -- a terminal in a repository inside the worktree
  }) do
    f.server.paths.source = { path, case[1] }
    refuses(f, path, case[2])
  end
  f.server.process_failures["source:2"] = true
  refuses(f, path, "terminal process failed")
  f.server.paths.source, f.server.process_failures = { path }, {}
  f.server.foreign_block = { block_id = "elsewhere", host_id = "another host", creator_name = TERMINAL }
  refuses(f, path, "unknown, remote, or unrelated blocks")
  f.server.foreign_block = nil
  f.server.live.twin, f.server.paths.twin = "twin", { path } -- a second tab on the same checkout
  refuses(f, path, "multiple tabs")
end)
test("what changes while Delete is asking stops it", function(f)
  local path = f:worktree()
  refuses(f, path, "modified, staged, or untracked", function() write(path .. "/new-file", "keep") end)
  execute({ "/bin/rm", path .. "/new-file" })
  refuses(f, path, "unrelated", function() table.insert(f.server.paths.source, f.primary) end)
  f.server.paths.source = { path }
  refuses(f, path, "changed directory", function() f.server.block_override = f.primary end)
end)
test("Delete asks first, with Cancel on top, and says what it will stop and delete", function(f)
  local path = f:worktree()
  table.insert(f.server.paths.source, path)
  f.server.foreground["source:1"] = "nvim"
  f.server.status["source:2"] = { { state = "blocked", effective_app = "claude-code" } }
  write(f.primary .. "/.git/info/exclude", ".env\n")
  write(path .. "/.env", "secret")
  f:delete(path, false)
  local rows = f.confirmation.items
  assert(rows[1].id == "cancel" and rows[2].id == "delete", "Return on the first row keeps everything")
  for _, fact in ipairs({ "nvim", "Claude", ".env" }) do
    contains(rows[2].detail, fact)
  end
  assert(#f.server.closed == 0 and f:trees() == 2 and read(path .. "/.env") == "secret")
end)
test("Delete closes only its own tab, before Git runs, and keeps the branch and other tabs", function(f)
  local path, sibling = f:linked(), f:linked("feature-b")
  palette(f, { "feature-b" })
  f:action("open")
  local keep = f.server.created[1]
  f.server.process_failures["source:" .. keep.block] = true -- an unreadable sibling is left alone too
  f.server.paths.source = { path }
  f.server.after_close = function() assert(read(path .. "/tracked") == "base\n", "the tab closes first") end
  f:delete(path)
  assert(#f.server.closed == 1 and f.server.closed[1].window_id == "source-tab")
  assert(f.server.tabs.source[1].window_id == keep.window and read(sibling .. "/tracked") == "base\n")
  assert(f:trees() == 2 and head(f.primary, "feature-a") == f.base)
end)
test("the checkout stays while its tab is still open", function(f)
  local path = f:worktree()
  f.server.stuck = true
  refuses(f, path, "still running")
end)
test("changes made while the tab closes survive: Git removes the checkout, never by force", function(f)
  local path = f:linked()
  for _, change in ipairs({
    function() write(path .. "/new-file", "keep") end,
    function() write(path .. "/tracked", "keep\n") end,
    function()
      write(path .. "/tracked", "keep\n")
      git(path, "add", "tracked")
    end,
    function() git(f.primary, "worktree", "lock", path) end,
  }) do
    f.server.paths.source, f.server.after_close = { path }, change
    fails(function() f:delete(path) end, "Git kept")
    assert(f:trees() == 2, "the checkout stays")
    git(path, "reset", "--hard", "HEAD") -- fixture only
    git(path, "clean", "-fd")
  end
end)
test("removal runs detached, so stopping the action cannot leave it half done", function(f)
  local path = f:worktree()
  local detached = {}
  f.server.rex.exec = setmetatable({
    start = function(argv, options)
      if argv[4] == "worktree" and argv[5] == "remove" then table.insert(detached, options.detach) end
      return real.exec.start(argv, options)
    end,
  }, { __call = function(_, argv, options) return real.exec(argv, options) end })
  f:delete(path)
  assert(#detached == 1 and detached[1] == true and f:trees() == 1)
end)
test("Delete allows local File Browser and Viewer companions, still refuses remote or unknown blocks", function(f)
  for i, bad in ipairs({
    { block_id = "remote-fs", host_id = "another host", creator_name = "com.superlogical.fs" },
    { block_id = "unknown", host_id = "local", creator_name = "com.example.other" },
  }) do
    local path = f:linked("bad-" .. i)
    f.server.paths.source = { path }
    f.server.foreign_block = bad
    refuses(f, path, "unknown, remote, or unrelated blocks")
    f.server.foreign_block = nil
    git(f.primary, "worktree", "remove", path)
  end
  for i, creator in ipairs({ "com.superlogical.fs", "com.superlogical.viewer" }) do
    local path = f:linked("comp-" .. i)
    f.server.paths.source = { path }
    f.server.foreign_block = { block_id = "companion", host_id = "local", creator_name = creator }
    f:delete(path)
    assert(f:trees() == 1, "local " .. creator .. " companion allowed")
    f.server.foreign_block = nil
  end
end)
test(
  "Clean Merged removes clean merged/rebased gone-upstream worktrees and keeps dirty, unmerged, foreign and primary",
  function(f)
    local bare = f.root .. "/origin.git"
    git(f.root, "init", "--bare", "-b", "main", bare)
    git(f.primary, "remote", "add", "origin", bare)
    git(f.primary, "push", "-u", "origin", "main")

    -- Merged branch (fast-forward into main, then remote deleted).
    local merged_path = f.root .. "/repo with spaces-merged"
    git(f.primary, "worktree", "add", "-b", "feat/merged", merged_path, "main")
    write(merged_path .. "/merged.txt", "merged\n")
    git(merged_path, "add", "merged.txt")
    git(merged_path, "commit", "-m", "merged change")
    git(merged_path, "push", "-u", "origin", "feat/merged")
    git(f.primary, "merge", "--ff-only", "feat/merged")
    git(f.primary, "push", "origin", "main")
    git(f.primary, "push", "origin", "--delete", "feat/merged")

    -- Rebased branch (replayed onto main, then remote deleted).
    local rebased_path = f.root .. "/repo with spaces-rebased"
    git(f.primary, "worktree", "add", "-b", "feat/rebased", rebased_path, "main")
    write(rebased_path .. "/rebased.txt", "rebased\n")
    git(rebased_path, "add", "rebased.txt")
    git(rebased_path, "commit", "-m", "rebased change")
    git(rebased_path, "push", "-u", "origin", "feat/rebased")
    git(f.primary, "cherry-pick", "feat/rebased")
    git(f.primary, "push", "origin", "main")
    git(f.primary, "push", "origin", "--delete", "feat/rebased")

    -- Dirty merged branch (gone upstream, must be skipped).
    local dirty_path = f.root .. "/repo with spaces-dirty"
    git(f.primary, "worktree", "add", "-b", "feat/dirty", dirty_path, "main")
    git(dirty_path, "push", "-u", "origin", "feat/dirty")
    git(f.primary, "push", "origin", "--delete", "feat/dirty")
    write(dirty_path .. "/untracked", "keep\n")

    -- Unmerged branch with gone upstream (must be skipped).
    local unmerged_path = f.root .. "/repo with spaces-unmerged"
    git(f.primary, "worktree", "add", "-b", "feat/unmerged", unmerged_path, "main")
    write(unmerged_path .. "/wip.txt", "wip\n")
    git(unmerged_path, "add", "wip.txt")
    git(unmerged_path, "commit", "-m", "wip")
    git(unmerged_path, "push", "-u", "origin", "feat/unmerged")
    git(f.primary, "push", "origin", "--delete", "feat/unmerged")

    -- Merged branch whose tab has a terminal in another checkout (must be skipped).
    local foreign_path = f.root .. "/repo with spaces-foreign"
    git(f.primary, "worktree", "add", "-b", "feat/foreign", foreign_path, "main")
    git(foreign_path, "push", "-u", "origin", "feat/foreign")
    git(f.primary, "push", "origin", "--delete", "feat/foreign")

    -- Open tabs inside the project's single session: merged-tab is clean;
    -- source-tab mixes foreign_path with primary so feat/foreign must be skipped.
    f.server.paths.source = { foreign_path, f.primary }
    f.server.tabs.source = {
      {
        window_id = "merged-tab",
        block_id = "merged-block",
        path = merged_path,
        layers = { { blocks = { { block_id = "merged-block", host_id = "local", creator_name = TERMINAL } } } },
      },
    }

    -- Cancel first changes nothing.
    local seen
    palette(f, {
      function(spec)
        seen = spec.items
        assert(seen[1].id == "cancel", "Cancel must be first")
        assert(seen[2].id == "all", "Clean all row offered for multiple candidates")
        return "cancel"
      end,
    })
    f:action("clean", f.primary)
    assert(f:trees() == 6 and #f.server.closed == 0, "cancel leaves every worktree and tab intact")
    for _, item in ipairs(seen) do
      assert(not item.title:find("dirty", 1, true), "dirty worktree must not be offered")
      assert(not item.title:find("unmerged", 1, true), "unmerged worktree must not be offered")
      assert(not item.title:find("foreign", 1, true), "foreign-terminal tab must not be offered")
      assert(item.title ~= "Clean main", "primary checkout must never be offered")
    end

    -- Choosing "all" removes only merged + rebased worktrees and their branches.
    palette(f, { "all" })
    f:action("clean", f.primary)
    assert(f:trees() == 4, "primary, dirty, unmerged and foreign remain")
    assert(#f.server.closed == 1 and f.server.closed[1].window_id == "merged-tab")
    local branches = git(f.primary, "for-each-ref", "--format=%(refname:short)", "refs/heads")
    assert(not branches:find("feat/merged", 1, true), "merged branch deleted")
    assert(not branches:find("feat/rebased", 1, true), "rebased branch deleted")
    contains(branches, "main")
    contains(branches, "feat/dirty")
    contains(branches, "feat/unmerged")
    contains(branches, "feat/foreign")
    assert(read(dirty_path .. "/untracked") == "keep\n")
    assert(read(unmerged_path .. "/wip.txt") == "wip\n")
  end
)
test("when the last tab's replacement cannot open, nothing is closed", function(f)
  local path = f:worktree()
  f.server.create_failure = true
  refuses(f, path, "creation failed")
end)

local passed = 0
for _, item in ipairs(tests) do
  local f = fixture()
  local ok, err = xpcall(function() item[2](f) end, debug.traceback)
  if not ok then error("FAIL " .. item[1] .. ": " .. tostring(err), 0) end
  passed = passed + 1
  print("PASS " .. item[1])
end
return { ok = true, lifecycle_tests = passed }
