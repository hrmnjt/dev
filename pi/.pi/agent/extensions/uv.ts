/**
 * uv guard: keeps Python work on uv. Gondolin's bash tool calls
 * getBlockedCommandMessage before the VM runs anything, and /uv-help sends
 * the same table into the conversation.
 *
 * Based on: https://github.com/mitsuhiko/agent-stuff/blob/main/extensions/uv.ts
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// A command starts at the beginning of a line or after ; | & or (, possibly
// behind sudo, env, a VAR=value or a path such as .venv/bin/.
const START = String.raw`(?:^|[\n;|&(])\s*(?:(?:(?:sudo|env|command|exec|time|nohup)(?:\s+-\S+)*|\w+=\S*)\s+)*(?:\S+\/)?`;
const PYTHON_M = String.raw`python(?:3(?:\.\d+)?)?\b[^\n;|&]*\s-m\s*`;
const PIP = [
  "uv add PACKAGE                            add a dependency to the project",
  "uv run --with PACKAGE python script.py    use a package for one script",
  "uv add -r requirements.txt, uv remove PACKAGE, uv pip list",
];
// What is refused: the name shown, how the tool looks after START, and what
// to use instead.
const RULES = [
  { name: "pip", tool: String.raw`pip3?(?=\s|$)`, instead: PIP },
  {
    name: "poetry",
    tool: String.raw`poetry(?=\s|$)`,
    instead: [
      "uv init, uv add PACKAGE, uv add --dev PACKAGE, uv remove PACKAGE",
      "uv sync                                   install what the project declares",
      "uv run COMMAND                            run in the project's environment",
    ],
  },
  { name: "'python -m pip'", tool: PYTHON_M + String.raw`pip\b`, instead: PIP },
  {
    name: "'python -m venv'",
    tool: PYTHON_M + String.raw`venv\b`,
    instead: ["uv venv                                   then uv run ...; no activation needed"],
  },
  {
    name: "'python -m py_compile' (it writes .pyc files)",
    tool: PYTHON_M + String.raw`py_compile\b`,
    instead: ["uv run python -m ast FILE >/dev/null      checks syntax without bytecode"],
  },
];
const advice = (rule: (typeof RULES)[number]) =>
  `${rule.name} is disabled. Use uv instead:\n\n${rule.instead.map(line => `  ${line}`).join("\n")}\n`;

// What a here-document or a quoted string holds is data, not a command: a
// commit message or a README may mention pip. The command line that opens a
// here-document stays.
function withoutData(command: string): string {
  return command
    .replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/g, "$1")
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');
}

/** The refusal for a bash command that runs pip, poetry or their python -m forms, or null. */
export function getBlockedCommandMessage(command: string): string | null {
  const text = withoutData(command);
  const rule = RULES.find(rule => new RegExp(START + rule.tool, "m").test(text));
  return rule ? advice(rule) : null;
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("uv-help", {
    description: "Show what replaces pip, poetry and venv",
    handler: async () => {
      pi.sendUserMessage(
        `# uv replaces pip, poetry and venv\n\n${RULES.map(advice).join("\n")}\nAlso: uv lock, uv lock --upgrade-package PACKAGE, uv add --editable .`,
      );
    },
  });
}
