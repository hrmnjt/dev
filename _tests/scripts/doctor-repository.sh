#!/bin/sh
# Disposable regressions for the doctor's shell and TOML discovery.
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
created=$(mktemp -d "${TMPDIR:-/tmp}/doctor-repository-test.XXXXXX")
trap 'rm -rf "$created"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
tmp=$(CDPATH= cd -- "$created" && pwd -P)
awk '
  /^check_shell_syntax\(\) \{$/ || /^check_toml\(\) \{$/ { copying = 1; found++ }
  copying { print }
  copying && /^}$/ { copying = 0 }
  END { if (found != 2) exit 1 }
' "$repo/_scripts/doctor.sh" > "$tmp/check.sh"
. "$tmp/check.sh"
pass() { printf 'PASSED: %s\n' "$1"; }
fail() { printf 'FAILED: %s\n' "$1"; }
warn() { printf 'WARNING: %s\n' "$1"; }
debug() { :; }
debug_output() { :; }
command_exists() { command -v "$1" >/dev/null 2>&1; }
assert_result() {
  if ! printf '%s\n' "$output" | grep -F "$1" >/dev/null; then
    printf 'FAILED: %s\n%s\n' "$label" "$output" >&2
    exit 1
  fi
  printf 'PASSED: %s\n' "$label"
}

ROOT="$tmp/checkout with spaces"
TEMP_ROOT="$tmp"
mkdir -p "$ROOT/zsh" "$ROOT/scripts"
# Keep init independent of the caller's Git configuration and index.
(
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git -C "$ROOT" init -q --template=
)
for name in .zprofile .zshenv .zshrc; do printf '# fixture\n' > "$ROOT/zsh/$name"; done
printf 'node_modules/\n' > "$ROOT/.gitignore"
mkdir -p "$ROOT/node_modules"
printf '#!/bin/sh\nif\n' > "$ROOT/node_modules/ignored"
printf '#!/usr/bin/env ruby\nputs(1 + 2)\n' > "$ROOT/scripts/ruby"
printf '#!/usr/bin/env -S bash -eu\nprintf "ok\\n"\n' > "$ROOT/scripts/shell with spaces"
printf '\377\376binary\000bytes\n' > "$ROOT/binary.png"
ln -s "$ROOT/node_modules/ignored" "$ROOT/scripts/ignored-link"
label='untracked shell, spaced path, env -S, ignored dependency, non-shell and binary headers'
output=$(check_shell_syntax 2>&1)
assert_result 'PASSED: Shell script syntax'
label='broken extensionless shell is rejected'
printf '#!/bin/sh\nif\n' > "$ROOT/scripts/broken"
output=$(check_shell_syntax 2>&1)
assert_result 'FAILED: Shell script syntax'
rm "$ROOT/scripts/broken"
label='broken .sh without shebang is rejected'
printf 'if\n' > "$ROOT/scripts/broken.sh"
output=$(check_shell_syntax 2>&1)
assert_result 'FAILED: Shell script syntax'
rm "$ROOT/scripts/broken.sh"

printf 'enabled = true\n' > "$ROOT/fixture.toml"
git -C "$ROOT" add fixture.toml
label='valid tracked TOML is accepted'
output=$(cd "$ROOT" && check_toml 2>&1)
assert_result 'PASSED: Tracked TOML'
rm "$ROOT/fixture.toml"
label='unstaged TOML deletion is skipped'
output=$(cd "$ROOT" && check_toml 2>&1)
assert_result 'PASSED: Tracked TOML'
printf 'invalid = [\n' > "$ROOT/fixture.toml"
label='invalid tracked TOML is rejected'
output=$(cd "$ROOT" && check_toml 2>&1)
assert_result 'FAILED: Tracked TOML'
rm "$ROOT/fixture.toml"
ln -s "$tmp/absent.toml" "$ROOT/fixture.toml"
label='dangling tracked TOML symlink is rejected'
output=$(cd "$ROOT" && check_toml 2>&1)
assert_result 'FAILED: Tracked TOML'

# All function-owned temporary files/directories should have been removed.
if find "$tmp" -name 'dev-doctor-shell.*' | grep . >/dev/null; then
  printf 'FAILED: fixture cleanup\n' >&2; exit 1
fi
printf '7 repository doctor regression checks passed\n'
