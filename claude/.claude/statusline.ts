// Claude Code's status line: model | effort | folder | branch | ctx N% | preview PORT.
// Claude Code sends the session as JSON on stdin and shows what this prints;
// a part it does not report is left out. The Mac CLI runs this file from
// ~/.claude, and the agent VM runs the copy its launcher serves.
import { spawnSync } from "node:child_process";
import path from "node:path";

type Session = {
  model?: { display_name?: string };
  effort?: { level?: string };
  workspace?: { current_dir?: string };
  context_window?: { used_percentage?: number | null };
};

function statusLine(session: Session): string {
  const directory = session.workspace?.current_dir ?? process.cwd();
  // No optional locks: the status line must never hold up a Git command.
  const git = spawnSync(
    "git",
    ["--no-optional-locks", "-C", directory, "symbolic-ref", "--short", "HEAD"],
    { encoding: "utf8", timeout: 2000 },
  );
  const used = session.context_window?.used_percentage;
  // In a VM started with `claude --preview PORT`, the launcher sets the Mac's
  // address for that port. Only its port is unknown, so only that is shown.
  const preview = /:(\d+)\/?$/.exec(process.env.AGENT_PREVIEW_URL ?? "")?.[1];
  return [
    session.model?.display_name,
    session.effort?.level,
    path.basename(directory),
    git.status === 0 ? git.stdout.trim() : "",
    typeof used === "number" ? `ctx ${Math.round(used)}%` : "",
    preview ? `preview ${preview}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
}

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => (input += chunk));
process.stdin.on("end", () => console.log(statusLine(JSON.parse(input))));
