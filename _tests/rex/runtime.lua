-- Stand-in for Rex's Lua runtime, so worktrees.lua can run under LuaJIT where
-- the Rex app is not installed (the agent VM, CI). It supplies only what the
-- suite takes from the real app: rex.args, rex.exec with .start, rex.json and
-- rex.layout.block. Commands run one at a time through /bin/sh; timeouts and
-- detach are ignored. Sessions, tabs and the palette are mocked by the suite.
--
--   luajit runtime.lua test=<worktrees.lua> root=<repository> fixture=<empty dir>
local io_open, os_execute, os_tmpname, os_remove = io.open, os.execute, os.tmpname, os.remove
local function quote(value) return "'" .. tostring(value):gsub("'", "'\\''") .. "'" end
local function slurp(path)
  local file = io_open(path, "rb")
  if not file then return "" end
  local data = file:read("*a")
  file:close()
  os_remove(path)
  return data
end
local function run(argv, options)
  options = options or {}
  local out, err, parts, command = os_tmpname(), os_tmpname(), {}, {}
  for key, value in pairs(options.env or {}) do
    parts[#parts + 1] = value == false and ("unset " .. key .. ";") or ("export " .. key .. "=" .. quote(value) .. ";")
  end
  if options.cwd then parts[#parts + 1] = "cd " .. quote(options.cwd) .. " || exit 125;" end
  for i, argument in ipairs(argv) do
    command[i] = quote(argument)
  end
  parts[#parts + 1] = table.concat(command, " ") .. " >" .. quote(out) .. " 2>" .. quote(err)
  local status = os_execute(table.concat(parts, " "))
  return { ok = status == 0 or status == true, stdout = slurp(out), stderr = slurp(err) }
end
local args = {}
for _, item in ipairs(arg) do
  local key, value = item:match("^([%w_]+)=(.*)$")
  if key then args[key] = value end
end
local function unavailable() error("rex.json is not part of the stand-in runtime", 2) end
rex = {
  args = args,
  json = { encode = unavailable, decode = unavailable },
  layout = { block = function(layout) return { block = layout } end },
  exec = setmetatable({
    start = function(argv, options)
      local result = run(argv, options)
      return { wait = function() return result end }
    end,
  }, { __call = function(_, argv, options) return run(argv, options) end }),
}
local result = dofile(assert(args.test, "pass test=path/to/worktrees.lua"))
print("lifecycle_tests=" .. tostring(result.lifecycle_tests))
