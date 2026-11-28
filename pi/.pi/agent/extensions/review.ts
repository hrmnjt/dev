/**
 * Neovim-first review UI for pi, with the original terminal UI as a fallback.
 *
 * Usage:
 *   /review                    Review working tree changes vs HEAD in Neovim
 *   /review staged             Review staged changes in Neovim
 *   /review unstaged           Review unstaged changes in Neovim
 *   /review main...HEAD        Review a commit/range in Neovim
 *   /review --base main        Review changes against a base branch in Neovim
 *   /review --tui main...HEAD  Use pi's built-in terminal review UI
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  isViewportTUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  Editor,
  type EditorTheme,
  Key,
  matchesKey,
  truncateToWidth,
  type TUI,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import {
  createReviewIndex,
  diffArgs,
  reviewGit,
  type ReviewIndex,
  type ReviewTarget,
} from "./lib/review-git.js";

type FileStatus = "added" | "modified" | "deleted" | "renamed" | "binary" | "unknown";

type DiffFile = {
  oldPath: string | null;
  newPath: string | null;
  displayPath: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  rawHeader: string[];
  binary?: boolean;
};

type DiffHunk = {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
  lines: DiffLine[];
};

type DiffLine = {
  kind: "context" | "add" | "del" | "meta";
  oldLine?: number;
  newLine?: number;
  text: string;
};

type ReviewCommentAnchor = {
  hunkHeader?: string;
  hunkSection?: string;
  lineKind?: DiffLine["kind"];
  diffLine?: string;
  context?: string[];
};

type ReviewComment = {
  id: string;
  filePath: string;
  hunkIndex?: number;
  oldLine?: number;
  newLine?: number;
  body: string;
  anchor?: ReviewCommentAnchor;
};

type ReviewResult = {
  target: ReviewTarget;
  comments: ReviewComment[];
};

type GitContext = {
  root: string;
  branch: string;
  head: string;
  upstream: string;
  status: string;
  diffStat: string;
};

type ReviewMode = "nvim" | "tui";

type ParsedReviewRequest = {
  mode: ReviewMode;
  target: ReviewTarget;
};

type NvimReviewOutcome =
  | { action: "submit"; comments: ReviewComment[] }
  | { action: "cancel" }
  | { action: "error"; message: string };

type FocusPane = "files" | "diff";
type Mode = "navigate" | "edit-comment" | "confirm-submit" | "help" | "confirm-cancel";

type SimpleDone = (result: undefined) => void;

type MouseEvent = {
  kind: "press" | "release" | "wheel-up" | "wheel-down";
  button: "left" | "middle" | "right" | "unknown";
  x: number;
  y: number;
};

type Hitbox =
  | { kind: "file"; row: number; colStart: number; colEnd: number; fileIndex: number }
  | {
      kind: "diff-line";
      row: number;
      colStart: number;
      colEnd: number;
      fileIndex: number;
      hunkIndex: number;
      lineIndex: number;
    };

const NVIM_REVIEW_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "review-nvim.lua");

function runText(
  command: string,
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): string | null {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) return null;
  return result.stdout.trimEnd();
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return runText("git", ["-c", "core.quotePath=false", ...args], cwd, env) ?? "";
}

function isGitRepo(cwd: string): boolean {
  return runText("git", ["rev-parse", "--show-toplevel"], cwd) !== null;
}

function repoRoot(cwd: string): string {
  return git(cwd, ["rev-parse", "--show-toplevel"]) || cwd;
}

function reviewHelpLines(): string[] {
  return [
    "Review help",
    "",
    "Usage (Neovim is the default)",
    "  /review                   review working tree changes vs HEAD",
    "  /review HEAD              same as /review",
    "  /review staged            review staged changes",
    "  /review unstaged          review unstaged changes",
    "  /review main...HEAD       review an explicit git range",
    "  /review --base main       review changes against a base branch",
    "  /review --tui [target]    use pi's terminal review UI instead",
    "  /review help              show this help",
    "",
    "Neovim",
    "  Standard Vim motions and search remain unchanged.",
    "  [f / ]f       previous/next changed file",
    "  [c / ]c       previous/next diff hunk",
    "  [r / ]r       previous/next review comment",
    "  <leader>rf    toggle changed-files sidebar",
    "  <leader>rc    add or edit a comment at the cursor",
    "  <leader>rd    delete the comment at the cursor",
    "  <leader>rs    submit review (also ZZ)",
    "  <leader>rq    cancel review (also ZQ)",
    "  <leader>rh    show Neovim review help",
    "",
    "Terminal UI (--tui)",
    "  j/k line · h/l file · n/N hunk · c comment · dd delete · s submit · ? help · q quit",
    "",
    "Comments",
    "  Comments stay in memory while reviewing and are sent to the current pi conversation.",
    "  Each comment includes its file, source line, hunk, and nearby diff context.",
    "  Deleted files remain deleted unless a comment explicitly asks pi to restore them.",
    "",
    "Press q, Esc, or Enter to close this help.",
  ];
}

function parseTarget(args: string): ReviewTarget {
  const trimmed = args.trim();
  if (!trimmed || trimmed === "HEAD") return { kind: "head" };
  if (trimmed === "staged" || trimmed === "--staged") return { kind: "staged" };
  if (trimmed === "unstaged" || trimmed === "--unstaged") return { kind: "unstaged" };
  if (trimmed.startsWith("--base "))
    return { kind: "base", base: trimmed.slice("--base ".length).trim() || "main" };
  return { kind: "range", range: trimmed };
}

function parseReviewRequest(args: string): ParsedReviewRequest | { error: string } {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const hasTui = tokens.includes("--tui");
  const hasNvim = tokens.includes("--nvim");

  if (hasTui && hasNvim) {
    return { error: "Choose only one review UI: --tui or --nvim." };
  }

  const targetArgs = tokens.filter(token => token !== "--tui" && token !== "--nvim").join(" ");
  return {
    mode: hasTui ? "tui" : "nvim",
    target: parseTarget(targetArgs),
  };
}

function targetLabel(target: ReviewTarget): string {
  switch (target.kind) {
    case "head":
      return "HEAD";
    case "staged":
      return "staged";
    case "unstaged":
      return "unstaged";
    case "range":
      return target.range;
    case "base":
      return `${target.base}...working-tree`;
  }
}

function hunkFirstLine(hunk: DiffHunk): { oldLine?: number; newLine?: number } {
  for (const line of hunk.lines) {
    if (line.kind !== "meta") {
      return { oldLine: line.oldLine, newLine: line.newLine };
    }
  }
  return { oldLine: hunk.oldStart, newLine: hunk.newStart };
}

function parseMouseEvent(data: string): MouseEvent | null {
  const match = data.match(/^\x1b\[<(\d+);(\d+);(\d+)([mM])$/);
  if (!match) return null;

  const code = Number.parseInt(match[1]!, 10);
  const x = Number.parseInt(match[2]!, 10);
  const y = Number.parseInt(match[3]!, 10);
  const final = match[4]!;

  if ((code & 64) === 64) {
    return { kind: code === 64 ? "wheel-up" : "wheel-down", button: "unknown", x, y };
  }

  const buttonCode = code & 3;
  const button =
    buttonCode === 0
      ? "left"
      : buttonCode === 1
        ? "middle"
        : buttonCode === 2
          ? "right"
          : "unknown";
  return { kind: final === "m" ? "release" : "press", button, x, y };
}

function parseNumstat(text: string): Map<string, { additions: number; deletions: number }> {
  const out = new Map<string, { additions: number; deletions: number }>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const additions = parts[0] === "-" ? 0 : Number.parseInt(parts[0] || "0", 10) || 0;
    const deletions = parts[1] === "-" ? 0 : Number.parseInt(parts[1] || "0", 10) || 0;
    const path = parts.slice(2).join("\t");
    out.set(path, { additions, deletions });
  }
  return out;
}

function parseNameStatus(text: string): Map<string, FileStatus> {
  const out = new Map<string, FileStatus>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const code = parts[0] || "";
    const status = code.startsWith("A")
      ? "added"
      : code.startsWith("D")
        ? "deleted"
        : code.startsWith("R")
          ? "renamed"
          : code.startsWith("M")
            ? "modified"
            : "unknown";
    const path = status === "renamed" ? parts[2] || parts[1] || "" : parts[1] || "";
    if (path) out.set(path, status);
  }
  return out;
}

function stripPrefix(p: string): string | null {
  if (p === "/dev/null") return null;
  return p.replace(/^[ab]\//, "");
}

function parseDiff(
  raw: string,
  numstat: Map<string, { additions: number; deletions: number }>,
  statuses: Map<string, FileStatus>,
): DiffFile[] {
  if (raw.trim().length === 0) return [];
  const files: DiffFile[] = [];
  const lines = raw.split("\n");
  let current: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const finishFile = () => {
    if (current) files.push(current);
    current = null;
    currentHunk = null;
  };

  const ensureCurrent = () => {
    if (!current) {
      current = {
        oldPath: null,
        newPath: null,
        displayPath: "(unknown)",
        status: "unknown",
        additions: 0,
        deletions: 0,
        hunks: [],
        rawHeader: [],
      };
    }
    return current;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      finishFile();
      const match = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      const oldPath = match?.[1] ?? null;
      const newPath = match?.[2] ?? oldPath;
      const displayPath = newPath || oldPath || "(unknown)";
      const stats = numstat.get(displayPath) ||
        numstat.get(oldPath || "") || { additions: 0, deletions: 0 };
      current = {
        oldPath,
        newPath,
        displayPath,
        status: statuses.get(displayPath) || statuses.get(oldPath || "") || "modified",
        additions: stats.additions,
        deletions: stats.deletions,
        hunks: [],
        rawHeader: [line],
      };
      continue;
    }

    const file = ensureCurrent();

    if (line.startsWith("--- ")) {
      file.oldPath = stripPrefix(line.slice(4).trim());
      file.rawHeader.push(line);
      continue;
    }
    if (line.startsWith("+++ ")) {
      file.newPath = stripPrefix(line.slice(4).trim());
      file.displayPath = file.newPath || file.oldPath || file.displayPath;
      const stats = numstat.get(file.displayPath) || {
        additions: file.additions,
        deletions: file.deletions,
      };
      file.additions = stats.additions;
      file.deletions = stats.deletions;
      file.status = statuses.get(file.displayPath) || file.status;
      file.rawHeader.push(line);
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1]!, 10);
      newLine = Number.parseInt(hunkMatch[3]!, 10);
      currentHunk = {
        header: line,
        oldStart: oldLine,
        oldLines: Number.parseInt(hunkMatch[2] || "1", 10),
        newStart: newLine,
        newLines: Number.parseInt(hunkMatch[4] || "1", 10),
        section: (hunkMatch[5] || "").trim(),
        lines: [],
      };
      file.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      file.rawHeader.push(line);
      if (line.includes("Binary files") || line.includes("GIT binary patch")) {
        file.binary = true;
        file.status = "binary";
      }
      continue;
    }

    if (line.startsWith("+")) {
      currentHunk.lines.push({ kind: "add", newLine, text: line.slice(1) });
      newLine++;
    } else if (line.startsWith("-")) {
      currentHunk.lines.push({ kind: "del", oldLine, text: line.slice(1) });
      oldLine++;
    } else if (line.startsWith("\\")) {
      currentHunk.lines.push({ kind: "meta", text: line });
    } else {
      const text = line.startsWith(" ") ? line.slice(1) : line;
      currentHunk.lines.push({ kind: "context", oldLine, newLine, text });
      oldLine++;
      newLine++;
    }
  }
  finishFile();
  return files.filter(
    f => f.displayPath !== "(unknown)" || f.hunks.length > 0 || f.rawHeader.length > 0,
  );
}

function collectReview(
  root: string,
  target: ReviewTarget,
  env: NodeJS.ProcessEnv,
): { files: DiffFile[]; context: GitContext; rawDiff: string } {
  const context: GitContext = {
    root,
    branch: git(root, ["rev-parse", "--abbrev-ref", "HEAD"], env) || "(unknown)",
    head: git(root, ["rev-parse", "--short", "HEAD"], env) || "(unknown)",
    upstream:
      git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], env) || "(none)",
    status: reviewGit(root, ["status", "--short"], { ...process.env, GIT_OPTIONAL_LOCKS: "0" }),
    diffStat: reviewGit(root, diffArgs(target, ["--stat"]), env),
  };

  const rawDiff = reviewGit(root, diffArgs(target, ["--unified=999999"]), env);
  const numstat = parseNumstat(reviewGit(root, diffArgs(target, ["--numstat"]), env));
  const statuses = parseNameStatus(reviewGit(root, diffArgs(target, ["--name-status"]), env));
  return { files: parseDiff(rawDiff, numstat, statuses), context, rawDiff };
}

function diffLinePrefix(kind: DiffLine["kind"]): string {
  return kind === "add" ? "+" : kind === "del" ? "-" : kind === "meta" ? "\\" : " ";
}

function diffLineNumber(lineNumber: number | undefined): string {
  return lineNumber === undefined ? "    " : String(lineNumber).padStart(4);
}

function formatDiffLineBody(line: DiffLine): string {
  return ` ${diffLineNumber(line.oldLine)} ${diffLineNumber(line.newLine)} ${diffLinePrefix(line.kind)} ${line.text}`;
}

function formatDiffLine(line: DiffLine, marker = " "): string {
  return `${marker}${formatDiffLineBody(line)}`;
}

function lineKindLabel(kind?: DiffLine["kind"]): string | undefined {
  if (kind === "add") return "added line";
  if (kind === "del") return "deleted line";
  if (kind === "context") return "context line";
  return undefined;
}

function reviewCommentLocation(comment: ReviewComment): string {
  const loc = [comment.filePath];
  if (comment.hunkIndex !== undefined) loc.push(`hunk ${comment.hunkIndex + 1}`);
  if (comment.newLine !== undefined) loc.push(`new line ${comment.newLine}`);
  else if (comment.oldLine !== undefined) loc.push(`old line ${comment.oldLine}`);
  const kind = lineKindLabel(comment.anchor?.lineKind);
  if (kind) loc.push(kind);
  return loc.join(", ");
}

function indentBlock(text: string, prefix = "   "): string {
  return text
    .split("\n")
    .map(line => `${prefix}${line}`)
    .join("\n");
}

function formatReviewCommentForPrompt(comment: ReviewComment, index: number): string {
  const parts = [`### Comment ${index + 1}`, `Location: ${reviewCommentLocation(comment)}`];

  if (comment.anchor?.hunkHeader) parts.push(`Hunk: ${comment.anchor.hunkHeader}`);
  if (comment.anchor?.hunkSection) parts.push(`Section: ${comment.anchor.hunkSection}`);

  if (comment.anchor?.context?.length) {
    parts.push(`Selected diff context:\n~~~diff\n${comment.anchor.context.join("\n")}\n~~~`);
  } else if (comment.anchor?.diffLine) {
    parts.push(`Selected diff line:\n~~~diff\n${comment.anchor.diffLine}\n~~~`);
  }

  parts.push(`Reviewer feedback:\n${indentBlock(comment.body.trim() || "(empty)")}`);
  return parts.join("\n\n");
}

function buildReviewMessage(result: ReviewResult, context: GitContext, hostRoot: string): string {
  const workspace = hostRoot;
  const comments = result.comments.map(formatReviewCommentForPrompt).join("\n\n---\n\n");

  return `I reviewed the current changes in pi's review UI.

<review-context>
Generated: ${new Date().toISOString()}
Repo: ${workspace}
Branch: ${context.branch}
HEAD: ${context.head}
Upstream: ${context.upstream}
Target: ${targetLabel(result.target)}

Status:
~~~
${context.status || "(clean)"}
~~~

Diff stat:
~~~
${context.diffStat || "(none)"}
~~~
</review-context>

Please address every actionable review comment. Rules:
- Treat paths as relative to the current repository under ${workspace}.
- Read each "Reviewer feedback" block as the authoritative human request; the selected diff context is only an anchor to help find the relevant code.
- Inspect the relevant files/diffs before editing. Do not rely solely on the embedded snippet.
- Preserve unrelated changes.
- Do not restore deleted files just because a review comment references them; only restore a deleted file if a comment explicitly asks you to restore it.
- If a comment is unclear or impossible to fix, say so explicitly.
- After making fixes, summarize each comment and how it was addressed.

<review-comments>
${comments || "(none)"}
</review-comments>`;
}

function optionalInteger(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
}

function normalizeNvimComment(value: unknown, index: number): ReviewComment | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (typeof input.filePath !== "string" || !input.filePath || typeof input.body !== "string")
    return null;

  let anchor: ReviewCommentAnchor | undefined;
  if (input.anchor && typeof input.anchor === "object") {
    const rawAnchor = input.anchor as Record<string, unknown>;
    const lineKind = rawAnchor.lineKind;
    const context = Array.isArray(rawAnchor.context)
      ? rawAnchor.context.filter((line): line is string => typeof line === "string").slice(0, 20)
      : undefined;
    anchor = {
      hunkHeader: typeof rawAnchor.hunkHeader === "string" ? rawAnchor.hunkHeader : undefined,
      hunkSection: typeof rawAnchor.hunkSection === "string" ? rawAnchor.hunkSection : undefined,
      lineKind:
        lineKind === "context" || lineKind === "add" || lineKind === "del" || lineKind === "meta"
          ? lineKind
          : undefined,
      diffLine: typeof rawAnchor.diffLine === "string" ? rawAnchor.diffLine : undefined,
      context,
    };
  }

  return {
    id: typeof input.id === "string" && input.id ? input.id : `nvim-${Date.now()}-${index}`,
    filePath: input.filePath,
    hunkIndex: optionalInteger(input.hunkIndex),
    oldLine: optionalInteger(input.oldLine),
    newLine: optionalInteger(input.newLine),
    body: input.body,
    anchor,
  };
}

function parseNvimOutcome(
  raw: string,
  exitCode: number | null,
  spawnError?: Error,
): NvimReviewOutcome {
  if (spawnError) {
    const missing = (spawnError as Error & { code?: string }).code === "ENOENT";
    return {
      action: "error",
      message: missing
        ? "Neovim was not found on the host PATH. Install nvim or use /review --tui."
        : `Could not start Neovim: ${spawnError.message}`,
    };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return exitCode === 0
      ? { action: "cancel" }
      : {
          action: "error",
          message: `Neovim exited with code ${exitCode ?? "unknown"} before returning a review.`,
        };
  }

  try {
    const payload = JSON.parse(trimmed) as Record<string, unknown>;
    if (payload.protocol !== 1) throw new Error("unsupported protocol");
    if (payload.action === "cancel") return { action: "cancel" };
    if (payload.action === "error") {
      return {
        action: "error",
        message:
          typeof payload.message === "string" ? payload.message : "The Neovim review UI failed.",
      };
    }
    if (payload.action !== "submit" || !Array.isArray(payload.comments)) {
      throw new Error("invalid review payload");
    }

    const comments = payload.comments
      .map(normalizeNvimComment)
      .filter(
        (comment): comment is ReviewComment => comment !== null && comment.body.trim().length > 0,
      );
    if (comments.length !== payload.comments.length) throw new Error("invalid review comment");
    return { action: "submit", comments };
  } catch (error) {
    return {
      action: "error",
      message: `Could not read Neovim review output: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function openNvimReview(
  root: string,
  target: ReviewTarget,
  env: NodeJS.ProcessEnv,
  ctx: ExtensionContext,
): Promise<NvimReviewOutcome> {
  return ctx.ui.custom<NvimReviewOutcome>((tui, _theme, _keybindings, done) => {
    let outcome: NvimReviewOutcome = { action: "cancel" };
    let stopped = false;
    let tempDir: string | undefined;

    try {
      tempDir = mkdtempSync(join(tmpdir(), "pi-review-"));
      const outputPath = join(tempDir, "result.json");
      writeFileSync(outputPath, "", { encoding: "utf8", mode: 0o600 });

      tui.stop();
      stopped = true;
      process.stdout.write("\x1b[2J\x1b[H");

      const command = ["git", "-c", "core.quotePath=false", ...diffArgs(target, ["--unified=6"])];
      const result = spawnSync(
        "nvim",
        ["-n", "-i", "NONE", "/dev/null", "-c", "lua dofile(vim.env.PI_REVIEW_LUA)"],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...env,
            PI_REVIEW_GIT_COMMAND: JSON.stringify(command),
            PI_REVIEW_LUA: NVIM_REVIEW_SCRIPT,
            PI_REVIEW_OUTPUT_PATH: outputPath,
            PI_REVIEW_TARGET: targetLabel(target),
          },
          stdio: "inherit",
        },
      );

      outcome = parseNvimOutcome(readFileSync(outputPath, "utf8"), result.status, result.error);
    } catch (error) {
      outcome = {
        action: "error",
        message: `Neovim review failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      if (stopped) {
        tui.start();
        tui.requestRender(true);
      }
    }

    done(outcome);
    return { render: () => [], invalidate: () => {} };
  });
}

class HelpComponent implements Component {
  private tui: TUI;
  private done: SimpleDone;
  private scroll = 0;
  private lines: string[];
  private dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
  private bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
  private cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;

  constructor(lines: string[], tui: TUI, done: SimpleDone) {
    this.lines = lines;
    this.tui = tui;
    this.done = done;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape) || data === "q") {
      this.done(undefined);
      return;
    }
    if (data === "j" || matchesKey(data, Key.down)) this.scroll++;
    if (data === "k" || matchesKey(data, Key.up)) this.scroll = Math.max(0, this.scroll - 1);
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const height = Math.max(8, this.tui.terminal.rows - 6);
    const boxWidth = Math.min(width, 100);
    const contentWidth = boxWidth - 4;
    const maxScroll = Math.max(0, this.lines.length - (height - 4));
    this.scroll = Math.max(0, Math.min(maxScroll, this.scroll));

    const out: string[] = [];
    const pad = (line: string) => {
      const text = truncateToWidth(line, contentWidth);
      return text + " ".repeat(Math.max(0, contentWidth - visibleWidth(text)));
    };
    out.push(this.dim("╭" + "─".repeat(boxWidth - 2) + "╮"));
    out.push(this.dim("│") + pad(this.bold(this.cyan("/review help"))) + this.dim("│"));
    out.push(this.dim("├" + "─".repeat(boxWidth - 2) + "┤"));
    for (const raw of this.lines.slice(this.scroll, this.scroll + height - 4)) {
      const styled = raw && !raw.startsWith(" ") ? this.bold(raw) : raw;
      out.push(this.dim("│") + pad("  " + styled) + this.dim("│"));
    }
    while (out.length < height - 1)
      out.push(this.dim("│") + " ".repeat(contentWidth) + this.dim("│"));
    out.push(this.dim("╰" + "─".repeat(boxWidth - 2) + "╯"));
    return out;
  }
}

export class ReviewComponent implements Component, Focusable {
  get focused(): boolean {
    return this.editor.focused;
  }
  set focused(value: boolean) {
    this.editor.focused = value;
    this.invalidate();
  }
  private files: DiffFile[];
  private target: ReviewTarget;
  private tui: TUI;
  private done: (result: ReviewResult | null) => void;
  private comments: ReviewComment[] = [];
  private selectedFileIndex = 0;
  private selectedHunkIndex = 0;
  private selectedLineIndex = 0;
  private diffScrollOffset = 0;
  private fileScrollOffset = 0;
  private focusPane: FocusPane = "diff";
  private mode: Mode = "navigate";
  private editor: Editor;
  private pendingKey = "";
  private editingCommentId: string | null = null;
  private cachedWidth?: number;
  private cachedHeight?: number;
  private cachedLines?: string[];
  private hitboxes: Hitbox[] = [];
  private lastRenderTopRow = 1;
  private lastRenderLineCount = 0;
  private diffBounds: {
    rowStart: number;
    rowEnd: number;
    colStart: number;
    colEnd: number;
  } | null = null;
  private mouseEnabled = false;

  private dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
  private bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
  private cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
  private green = (s: string) => `\x1b[32m${s}\x1b[0m`;
  private red = (s: string) => `\x1b[31m${s}\x1b[0m`;
  private yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
  private gray = (s: string) => `\x1b[90m${s}\x1b[0m`;
  private white = (s: string) => `\x1b[97m${s}\x1b[0m`;
  private inverse = (s: string) => `\x1b[7m${s}\x1b[0m`;

  constructor(
    files: DiffFile[],
    target: ReviewTarget,
    tui: TUI,
    done: (result: ReviewResult | null) => void,
  ) {
    this.files = files;
    this.target = target;
    this.tui = tui;
    this.done = done;

    const editorTheme: EditorTheme = {
      borderColor: this.dim,
      selectList: {
        selectedPrefix: this.cyan,
        selectedText: this.inverse,
        description: this.gray,
        scrollInfo: this.dim,
        noMatch: this.dim,
      },
    };
    this.editor = new Editor(tui, editorTheme);
    this.editor.disableSubmit = true;
    this.editor.onChange = () => {
      this.invalidate();
      this.tui.requestRender();
    };
    this.enableMouse();
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedHeight = undefined;
    this.cachedLines = undefined;
  }

  private enableMouse(): void {
    if (this.mouseEnabled || isViewportTUI(this.tui)) return;
    // Fullscreen owns its terminal modes; do not disable them when review exits.
    // Enable xterm button events + SGR extended coordinates. We disable these
    // before leaving the custom UI via finish().
    this.tui.terminal.write("\x1b[?1000h\x1b[?1006h");
    this.mouseEnabled = true;
  }

  private disableMouse(): void {
    if (!this.mouseEnabled) return;
    this.tui.terminal.write("\x1b[?1000l\x1b[?1006l");
    this.mouseEnabled = false;
  }

  dispose(): void {
    this.disableMouse();
  }

  private finish(result: ReviewResult | null): void {
    this.disableMouse();
    this.done(result);
  }

  private currentFile(): DiffFile | undefined {
    return this.files[this.selectedFileIndex];
  }

  private currentHunk(): DiffHunk | undefined {
    return this.currentFile()?.hunks[this.selectedHunkIndex];
  }

  private currentLine(): DiffLine | undefined {
    return this.currentHunk()?.lines[this.selectedLineIndex];
  }

  private clampSelection(): void {
    if (this.files.length === 0) {
      this.selectedFileIndex = 0;
      this.selectedHunkIndex = 0;
      this.selectedLineIndex = 0;
      return;
    }
    this.selectedFileIndex = Math.max(0, Math.min(this.files.length - 1, this.selectedFileIndex));
    const hunkCount = this.currentFile()?.hunks.length || 0;
    this.selectedHunkIndex = Math.max(
      0,
      Math.min(Math.max(0, hunkCount - 1), this.selectedHunkIndex),
    );
    const lineCount = this.currentHunk()?.lines.length || 0;
    this.selectedLineIndex = Math.max(
      0,
      Math.min(Math.max(0, lineCount - 1), this.selectedLineIndex),
    );
  }

  private commentsFor(filePath: string, hunkIndex?: number): ReviewComment[] {
    return this.comments.filter(
      c => c.filePath === filePath && (hunkIndex === undefined || c.hunkIndex === hunkIndex),
    );
  }

  private sameLineComment(comment: ReviewComment, line: DiffLine): boolean {
    if (comment.newLine !== undefined || comment.oldLine !== undefined) {
      return comment.newLine === line.newLine && comment.oldLine === line.oldLine;
    }
    return false;
  }

  private commentForLine(
    filePath: string,
    hunkIndex: number,
    line: DiffLine,
  ): ReviewComment | undefined {
    return this.comments.find(
      c => c.filePath === filePath && c.hunkIndex === hunkIndex && this.sameLineComment(c, line),
    );
  }

  private commentForCurrentTarget(): ReviewComment | undefined {
    const file = this.currentFile();
    if (!file) return undefined;
    const hunk = this.currentHunk();
    const line = this.currentLine();
    if (hunk && line && line.kind !== "meta") {
      return this.commentForLine(file.displayPath, this.selectedHunkIndex, line);
    }
    return this.comments.find(
      c =>
        c.filePath === file.displayPath &&
        c.hunkIndex === (hunk ? this.selectedHunkIndex : undefined) &&
        c.newLine === undefined &&
        c.oldLine === undefined,
    );
  }

  private selectionMarker(selected: boolean): string {
    return selected ? this.bold(this.white("›")) : " ";
  }

  private colorDiffLine(line: DiffLine, selected = false): string {
    const marker = this.selectionMarker(selected);
    const numbers = this.dim(` ${diffLineNumber(line.oldLine)} ${diffLineNumber(line.newLine)} `);
    const text = `${diffLinePrefix(line.kind)} ${line.text}`;
    if (line.kind === "add") return marker + numbers + this.green(text);
    if (line.kind === "del") return marker + numbers + this.red(text);
    if (line.kind === "meta") return marker + numbers + this.gray(text);
    return marker + numbers + text;
  }

  private buildAnchorContext(hunk: DiffHunk, selectedLineIndex?: number): string[] {
    if (hunk.lines.length === 0) return [];
    const start = selectedLineIndex === undefined ? 0 : Math.max(0, selectedLineIndex - 2);
    const end =
      selectedLineIndex === undefined
        ? Math.min(hunk.lines.length, 6)
        : Math.min(hunk.lines.length, selectedLineIndex + 3);
    return hunk.lines.slice(start, end).map((line, offset) => {
      const lineIndex = start + offset;
      return formatDiffLine(line, lineIndex === selectedLineIndex ? ">" : " ");
    });
  }

  private buildCommentAnchor(
    hunk: DiffHunk | undefined,
    line: DiffLine | undefined,
  ): ReviewCommentAnchor | undefined {
    if (!hunk) return undefined;
    const lineAnchor = line && line.kind !== "meta" ? line : undefined;
    return {
      hunkHeader: hunk.header,
      hunkSection: hunk.section || undefined,
      lineKind: lineAnchor?.kind,
      diffLine: lineAnchor ? formatDiffLine(lineAnchor, ">") : undefined,
      context: this.buildAnchorContext(hunk, lineAnchor ? this.selectedLineIndex : undefined),
    };
  }

  private moveFile(delta: number): void {
    this.selectedFileIndex += delta;
    this.selectedHunkIndex = 0;
    this.selectedLineIndex = 0;
    this.diffScrollOffset = 0;
    this.clampSelection();
    this.invalidate();
  }

  private moveHunk(delta: number): void {
    const file = this.currentFile();
    if (!file) return;

    if (file.hunks.length > 0) {
      const next = this.selectedHunkIndex + delta;
      if (next >= 0 && next < file.hunks.length) {
        this.selectedHunkIndex = next;
        this.selectedLineIndex = delta > 0 ? 0 : 999999;
        this.diffScrollOffset = 0;
        this.clampSelection();
        this.invalidate();
        return;
      }
    }

    let fileIndex = this.selectedFileIndex + delta;
    while (fileIndex >= 0 && fileIndex < this.files.length) {
      const candidate = this.files[fileIndex]!;
      if (candidate.hunks.length > 0) {
        this.selectedFileIndex = fileIndex;
        this.selectedHunkIndex = delta > 0 ? 0 : candidate.hunks.length - 1;
        this.selectedLineIndex = delta > 0 ? 0 : 999999;
        this.diffScrollOffset = 0;
        this.clampSelection();
        this.invalidate();
        return;
      }
      fileIndex += delta;
    }
  }

  private moveLine(delta: number): void {
    const file = this.currentFile();
    const hunk = this.currentHunk();
    if (!file || !hunk || hunk.lines.length === 0) return;

    const next = this.selectedLineIndex + delta;
    if (next >= 0 && next < hunk.lines.length) {
      this.selectedLineIndex = next;
    } else if (next < 0 && this.selectedHunkIndex > 0) {
      this.selectedHunkIndex--;
      this.selectedLineIndex = 999999;
    } else if (next >= hunk.lines.length && this.selectedHunkIndex < file.hunks.length - 1) {
      this.selectedHunkIndex++;
      this.selectedLineIndex = 0;
    } else if (next < 0 && this.selectedFileIndex > 0) {
      this.selectedFileIndex--;
      this.selectedHunkIndex = 999999;
      this.selectedLineIndex = 999999;
      this.diffScrollOffset = 0;
    } else if (next >= hunk.lines.length && this.selectedFileIndex < this.files.length - 1) {
      this.selectedFileIndex++;
      this.selectedHunkIndex = 0;
      this.selectedLineIndex = 0;
      this.diffScrollOffset = 0;
    }
    this.clampSelection();
    this.invalidate();
  }

  private startComment(): void {
    const file = this.currentFile();
    if (!file) return;
    const hunk = this.currentHunk();
    const line = this.currentLine();
    const existing = this.commentForCurrentTarget();
    const id = existing?.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    if (!existing) {
      const lineAnchor = hunk && line && line.kind !== "meta" ? line : undefined;
      this.comments.push({
        id,
        filePath: file.displayPath,
        hunkIndex: hunk ? this.selectedHunkIndex : undefined,
        oldLine: lineAnchor?.oldLine,
        newLine: lineAnchor?.newLine,
        body: "",
        anchor: this.buildCommentAnchor(hunk, lineAnchor),
      });
    }
    this.editingCommentId = id;
    this.editor.setText(existing?.body || "");
    this.mode = "edit-comment";
    this.focusPane = "diff";
    this.invalidate();
  }

  private saveEditingComment(removeEmpty: boolean): void {
    if (!this.editingCommentId) return;
    const idx = this.comments.findIndex(c => c.id === this.editingCommentId);
    if (idx < 0) return;
    const body = this.editor.getText();
    if (removeEmpty && body.trim() === "") {
      this.comments.splice(idx, 1);
    } else {
      this.comments[idx] = { ...this.comments[idx]!, body };
    }
  }

  private saveAndExitCommentEditor(): void {
    this.saveEditingComment(true);
    this.editingCommentId = null;
    this.mode = "navigate";
    this.focusPane = "diff";
    this.invalidate();
  }

  private cancelCommentEditor(): void {
    if (this.editingCommentId) {
      const idx = this.comments.findIndex(c => c.id === this.editingCommentId);
      if (idx >= 0 && this.comments[idx]!.body.trim() === "") {
        this.comments.splice(idx, 1);
      }
    }
    this.editingCommentId = null;
    this.mode = "navigate";
    this.focusPane = "diff";
    this.invalidate();
  }

  private deleteCurrentComment(): void {
    const existing = this.commentForCurrentTarget();
    if (!existing) return;
    this.comments = this.comments.filter(c => c.id !== existing.id);
    this.invalidate();
  }

  private submit(): void {
    const actionable = this.comments.filter(c => c.body.trim().length > 0);
    this.finish({ target: this.target, comments: actionable });
  }

  private requestCancel(): void {
    if (this.comments.some(c => c.body.trim().length > 0)) {
      this.mode = "confirm-cancel";
      this.invalidate();
    } else {
      this.finish(null);
    }
  }

  private toRelativeMouseRow(y: number): number {
    return y - this.lastRenderTopRow;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "press" && event.type !== "wheel") return undefined;
    if (event.type === "wheel" && !event.wheelDelta) return undefined;
    const handled = this.handleLegacyMouse({
      kind: event.type === "wheel" ? (event.wheelDelta! < 0 ? "wheel-up" : "wheel-down") : "press",
      button: event.button === "none" ? "unknown" : event.button,
      // Normalized events are component-local and zero-based; legacy hitboxes
      // use one-based columns and an absolute render origin for rows.
      x: event.x + 1,
      y: event.y + this.lastRenderTopRow,
    });
    return handled ? { handled: true, focus: true, render: true } : undefined;
  }

  private handleLegacyMouse(mouse: MouseEvent): boolean {
    if (this.mode !== "navigate") return false;

    const row = this.toRelativeMouseRow(mouse.y);
    if (row < 0 || row >= this.lastRenderLineCount) return false;

    if (mouse.kind === "wheel-up" || mouse.kind === "wheel-down") {
      if (!this.diffBounds) return false;
      const inDiff =
        row >= this.diffBounds.rowStart &&
        row <= this.diffBounds.rowEnd &&
        mouse.x >= this.diffBounds.colStart &&
        mouse.x <= this.diffBounds.colEnd;
      if (!inDiff) return false;
      const amount = mouse.kind === "wheel-up" ? -3 : 3;
      for (let i = 0; i < Math.abs(amount); i++) this.moveLine(amount > 0 ? 1 : -1);
      this.focusPane = "diff";
      return true;
    }

    if (mouse.kind !== "press" || mouse.button !== "left") return false;

    const hit = this.hitboxes.find(
      h => h.row === row && mouse.x >= h.colStart && mouse.x <= h.colEnd,
    );
    if (!hit) return false;

    if (hit.kind === "file") {
      this.selectedFileIndex = hit.fileIndex;
      this.selectedHunkIndex = 0;
      this.selectedLineIndex = 0;
      this.diffScrollOffset = 0;
      this.focusPane = "diff";
      this.clampSelection();
      this.invalidate();
      return true;
    }

    this.selectedFileIndex = hit.fileIndex;
    this.selectedHunkIndex = hit.hunkIndex;
    this.selectedLineIndex = hit.lineIndex;
    this.focusPane = "diff";
    this.clampSelection();
    this.invalidate();
    return true;
  }

  handleInput(data: string): void {
    const mouse = parseMouseEvent(data);
    if (mouse && this.handleLegacyMouse(mouse)) {
      this.tui.requestRender();
      return;
    }

    if (this.mode === "edit-comment") {
      if (matchesKey(data, Key.escape)) {
        this.cancelCommentEditor();
        this.tui.requestRender();
        return;
      }
      if (matchesKey(data, Key.enter)) {
        this.saveAndExitCommentEditor();
        this.tui.requestRender();
        return;
      }
      this.editor.handleInput(data);
      this.invalidate();
      this.tui.requestRender();
      return;
    }

    if (this.mode === "confirm-submit") {
      if (matchesKey(data, Key.enter) || data === "y" || data === "Y") {
        this.submit();
        return;
      }
      if (matchesKey(data, Key.escape) || data === "n" || data === "N" || data === "q") {
        this.mode = "navigate";
        this.invalidate();
        this.tui.requestRender();
        return;
      }
      return;
    }

    if (this.mode === "confirm-cancel") {
      if (matchesKey(data, Key.enter) || data === "y" || data === "Y") {
        this.finish(null);
        return;
      }
      if (matchesKey(data, Key.escape) || data === "n" || data === "N") {
        this.mode = "navigate";
        this.invalidate();
        this.tui.requestRender();
        return;
      }
      return;
    }

    if (this.mode === "help") {
      if (matchesKey(data, Key.escape) || data === "?" || data === "q") {
        this.mode = "navigate";
        this.invalidate();
        this.tui.requestRender();
      }
      return;
    }

    // Pending Vim chords.
    if (this.pendingKey === "g") {
      this.pendingKey = "";
      if (data === "g") {
        if (this.focusPane === "files") this.selectedFileIndex = 0;
        else {
          this.selectedFileIndex = 0;
          this.selectedHunkIndex = 0;
          this.selectedLineIndex = 0;
        }
        this.diffScrollOffset = 0;
        this.clampSelection();
        this.invalidate();
        this.tui.requestRender();
        return;
      }
    }
    if (this.pendingKey === "d") {
      this.pendingKey = "";
      if (data === "d") {
        this.deleteCurrentComment();
        this.tui.requestRender();
        return;
      }
    }

    if (data === "g") {
      this.pendingKey = "g";
      return;
    }
    if (data === "d") {
      this.pendingKey = "d";
      return;
    }

    if (data === "q") {
      this.requestCancel();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.requestCancel();
      this.tui.requestRender();
      return;
    }
    if (data === "?") {
      this.mode = "help";
      this.invalidate();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.tab)) {
      this.focusPane = this.focusPane === "files" ? "diff" : "files";
      this.invalidate();
      this.tui.requestRender();
      return;
    }

    if (data === "G") {
      if (this.focusPane === "files") this.selectedFileIndex = this.files.length - 1;
      else {
        this.selectedFileIndex = this.files.length - 1;
        this.selectedHunkIndex = 999999;
        this.selectedLineIndex = 999999;
      }
      this.clampSelection();
      this.invalidate();
      this.tui.requestRender();
      return;
    }

    if (data === "j" || matchesKey(data, Key.down)) {
      if (this.focusPane === "files") this.moveFile(1);
      else this.moveLine(1);
      this.tui.requestRender();
      return;
    }
    if (data === "k" || matchesKey(data, Key.up)) {
      if (this.focusPane === "files") this.moveFile(-1);
      else this.moveLine(-1);
      this.invalidate();
      this.tui.requestRender();
      return;
    }
    if (data === "h" || matchesKey(data, Key.left)) {
      this.moveFile(-1);
      this.tui.requestRender();
      return;
    }
    if (data === "l" || matchesKey(data, Key.right) || matchesKey(data, Key.enter)) {
      this.moveFile(1);
      this.tui.requestRender();
      return;
    }
    if (data === "n") {
      this.moveHunk(1);
      this.tui.requestRender();
      return;
    }
    if (data === "N" || data === "p") {
      this.moveHunk(-1);
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.ctrl("u"))) {
      this.diffScrollOffset = Math.max(0, this.diffScrollOffset - 10);
      this.invalidate();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.ctrl("d"))) {
      this.diffScrollOffset += 10;
      this.invalidate();
      this.tui.requestRender();
      return;
    }
    if (data === "c") {
      this.startComment();
      this.tui.requestRender();
      return;
    }
    if (data === "s") {
      this.mode = "confirm-submit";
      this.invalidate();
      this.tui.requestRender();
      return;
    }
  }

  render(width: number): string[] {
    const height = Math.max(12, this.tui.terminal.rows - 6);
    if (this.cachedLines && this.cachedWidth === width && this.cachedHeight === height) {
      return this.cachedLines;
    }

    this.hitboxes = [];
    this.diffBounds = null;

    let lines: string[];
    if (width >= 90) lines = this.renderWide(width, height);
    else lines = this.renderNarrow(width, height);

    this.lastRenderLineCount = lines.length;
    this.lastRenderTopRow = Math.max(1, this.tui.terminal.rows - lines.length + 1);
    this.cachedWidth = width;
    this.cachedHeight = height;
    this.cachedLines = lines;
    return lines;
  }

  private pad(line: string, width: number): string {
    const len = visibleWidth(line);
    if (len >= width) return truncateToWidth(line, width);
    return line + " ".repeat(width - len);
  }

  private border(width: number, left: string, fill: string, right: string): string {
    return this.dim(left + fill.repeat(Math.max(0, width - 2)) + right);
  }

  private statusLabel(status: FileStatus): string {
    const label =
      status === "added"
        ? "A"
        : status === "deleted"
          ? "D"
          : status === "renamed"
            ? "R"
            : status === "binary"
              ? "B"
              : "M";
    if (status === "added") return this.green(label);
    if (status === "deleted") return this.red(label);
    if (status === "renamed" || status === "binary") return this.yellow(label);
    return this.cyan(label);
  }

  private addWrappedRows(rows: string[], prefix: string, text: string, width: number): void {
    const prefixWidth = visibleWidth(prefix);
    const textWidth = Math.max(1, width - prefixWidth);
    const wrapped = wrapTextWithAnsi(text, textWidth);
    const continuationPrefix = " ".repeat(prefixWidth);
    for (let i = 0; i < wrapped.length; i++) {
      rows.push(this.pad(`${i === 0 ? prefix : continuationPrefix}${wrapped[i]}`, width));
    }
  }

  private joinLeftRight(left: string, right: string, width: number): string {
    if (!right) return this.pad(left, width);
    const room = width - visibleWidth(right) - 1;
    if (room <= 0) return truncateToWidth(right, width);
    return this.pad(truncateToWidth(left, room), room) + " " + right;
  }

  private splitDisplayPath(displayPath: string): { dir: string; base: string } {
    const idx = displayPath.lastIndexOf("/");
    if (idx < 0) return { dir: "", base: displayPath };
    return { dir: displayPath.slice(0, idx), base: displayPath.slice(idx + 1) || displayPath };
  }

  private fileHeaderRows(width: number): [string, string] {
    const file = this.currentFile();
    if (!file) return [this.pad(this.dim("No file selected"), width), " ".repeat(width)];

    const { dir, base } = this.splitDisplayPath(file.displayPath);
    const count = this.commentsFor(file.displayPath).filter(c => c.body.trim()).length;
    const comments = count > 0 ? this.yellow(`  ${count}c`) : "";
    const position = this.dim(`${this.selectedFileIndex + 1}/${this.files.length}`);
    const additions = file.additions > 0 ? this.green(`+${file.additions}`) : this.dim("+0");
    const deletions = file.deletions > 0 ? this.red(`-${file.deletions}`) : this.dim("-0");

    const first = this.joinLeftRight(
      `${this.statusLabel(file.status)} ${this.bold(base)}`,
      `${position}${comments}`,
      width,
    );
    const second = this.joinLeftRight(
      this.dim(dir ? `${dir}/` : "./"),
      `${additions} ${deletions}`,
      width,
    );
    return [first, second];
  }

  private renderFileRows(width: number, height: number, rowStart = 0, colStart = 1): string[] {
    const rows: string[] = [];
    const maxOffset = Math.max(0, this.files.length - height);
    this.fileScrollOffset = Math.max(0, Math.min(maxOffset, this.fileScrollOffset));
    if (this.selectedFileIndex < this.fileScrollOffset)
      this.fileScrollOffset = this.selectedFileIndex;
    if (this.selectedFileIndex >= this.fileScrollOffset + height)
      this.fileScrollOffset = this.selectedFileIndex - height + 1;

    for (
      let i = this.fileScrollOffset;
      i < Math.min(this.files.length, this.fileScrollOffset + height);
      i++
    ) {
      const file = this.files[i]!;
      const count = this.commentsFor(file.displayPath).filter(c => c.body.trim()).length;
      const selected = i === this.selectedFileIndex;
      const prefix = selected ? this.dim("›") : " ";
      const stat = `${file.additions > 0 ? `+${file.additions}` : "+0"} ${file.deletions > 0 ? `-${file.deletions}` : "-0"}`;
      const comment = count > 0 ? this.yellow(` ${count}c`) : "";
      let row = `${prefix} ${this.statusLabel(file.status)} ${file.displayPath}`;
      const statText = `${stat}${comment}`;
      const room = width - visibleWidth(statText) - 1;
      row = truncateToWidth(row, Math.max(1, room));
      row = this.pad(row, room) + " " + statText;
      rows.push(this.pad(row, width));
      this.hitboxes.push({
        kind: "file",
        row: rowStart + rows.length - 1,
        colStart,
        colEnd: colStart + width - 1,
        fileIndex: i,
      });
    }
    while (rows.length < height) rows.push(" ".repeat(width));
    return rows;
  }

  private diffRows(
    width: number,
    height: number,
    rowStart = 0,
    colStart = 1,
    includeFileTitle = true,
  ): string[] {
    const file = this.currentFile();
    const rows: string[] = [];
    if (!file) return Array.from({ length: height }, () => " ".repeat(width));

    const source: {
      text: string;
      hunkIndex?: number;
      lineIndex?: number;
      isSelectedHunk?: boolean;
      isSelectedLine?: boolean;
    }[] = [];
    if (includeFileTitle)
      source.push({
        text: this.bold(file.displayPath) + this.dim(`  ${file.additions}+ ${file.deletions}-`),
      });
    if (file.binary) source.push({ text: this.yellow("Binary file changed") });
    if (file.hunks.length === 0) {
      for (const header of file.rawHeader.slice(0, 20)) source.push({ text: this.gray(header) });
    }

    for (let h = 0; h < file.hunks.length; h++) {
      const hunk = file.hunks[h]!;
      const count = this.commentsFor(file.displayPath, h).filter(c => c.body.trim()).length;
      const marker = count > 0 ? this.yellow(`  [${count} comment${count === 1 ? "" : "s"}]`) : "";
      const selectedHunk = h === this.selectedHunkIndex && hunk.lines.length === 0;
      source.push({
        text: `${this.selectionMarker(selectedHunk)} ${this.cyan(hunk.header)}${marker}`,
        hunkIndex: h,
        isSelectedHunk: selectedHunk,
      });
      for (let li = 0; li < hunk.lines.length; li++) {
        const line = hunk.lines[li]!;
        const lineComment =
          line.kind === "meta" ? undefined : this.commentForLine(file.displayPath, h, line);
        const commentMarker = lineComment?.body.trim() ? this.yellow("  [comment]") : "";
        const selectedLine = h === this.selectedHunkIndex && li === this.selectedLineIndex;
        source.push({
          text: this.colorDiffLine(line, selectedLine) + commentMarker,
          hunkIndex: h,
          lineIndex: li,
          isSelectedLine: selectedLine,
        });
      }
    }

    const selectedRow = source.findIndex(r => r.isSelectedLine || r.isSelectedHunk);
    if (selectedRow >= 0) {
      const margin = Math.max(1, Math.min(4, Math.floor(height / 4)));
      const topThreshold = this.diffScrollOffset + margin;
      const bottomThreshold = this.diffScrollOffset + height - margin - 1;
      if (selectedRow < topThreshold) {
        this.diffScrollOffset = Math.max(0, selectedRow - margin);
      } else if (selectedRow > bottomThreshold) {
        this.diffScrollOffset = selectedRow - height + margin + 1;
      }
    }
    const maxOffset = Math.max(0, source.length - height);
    this.diffScrollOffset = Math.max(0, Math.min(maxOffset, this.diffScrollOffset));

    for (
      let i = this.diffScrollOffset;
      i < Math.min(source.length, this.diffScrollOffset + height);
      i++
    ) {
      const row = source[i]!;
      rows.push(this.pad(row.text, width));
      if (row.hunkIndex !== undefined && row.lineIndex !== undefined) {
        this.hitboxes.push({
          kind: "diff-line",
          row: rowStart + rows.length - 1,
          colStart,
          colEnd: colStart + width - 1,
          fileIndex: this.selectedFileIndex,
          hunkIndex: row.hunkIndex,
          lineIndex: row.lineIndex,
        });
      }
    }
    while (rows.length < height) rows.push(" ".repeat(width));
    return rows;
  }

  private commentRows(width: number, height: number): string[] {
    const rows: string[] = [];
    const file = this.currentFile();
    const hunk = this.currentHunk();
    const line = this.currentLine();
    const selectedLine = line && line.kind !== "meta" ? line : undefined;
    const lineLabel =
      selectedLine?.newLine !== undefined
        ? `, new line ${selectedLine.newLine}`
        : selectedLine?.oldLine !== undefined
          ? `, old line ${selectedLine.oldLine}`
          : "";
    const target = file
      ? `${file.displayPath}${hunk ? `, hunk ${this.selectedHunkIndex + 1}${lineLabel}` : ""}`
      : "(none)";
    this.addWrappedRows(rows, `${this.bold("Comment target:")} `, target, width);
    if (selectedLine) {
      this.addWrappedRows(
        rows,
        `${this.bold("Selected line:")} `,
        this.colorDiffLine(selectedLine),
        width,
      );
    } else if (hunk) {
      this.addWrappedRows(rows, `${this.bold("Hunk:")} `, hunk.header, width);
    }

    if (this.mode === "edit-comment") {
      rows.push(this.pad(this.dim("Write the feedback exactly as pi should read it."), width));
      const editorWidth = Math.max(10, width - 4);
      const editorHeight = Math.max(1, height - rows.length);
      for (const editorLine of this.editor.render(editorWidth).slice(0, editorHeight)) {
        rows.push(this.pad("  " + editorLine, width));
      }
    } else {
      const current = this.commentForCurrentTarget();
      if (current && current.body.trim()) {
        rows.push(
          this.pad(
            this.yellow(selectedLine ? "Current line comment:" : "Current hunk comment:"),
            width,
          ),
        );
        const available = Math.max(1, height - rows.length);
        for (const wrapped of wrapTextWithAnsi(current.body.trim(), width - 2).slice(
          0,
          available,
        )) {
          rows.push(this.pad("  " + wrapped, width));
        }
      } else {
        rows.push(
          this.pad(
            this.dim(
              selectedLine
                ? "Press c to add a comment for this line."
                : "Press c to add a comment for this hunk.",
            ),
            width,
          ),
        );
      }
    }
    while (rows.length < height) rows.push(" ".repeat(width));
    return rows.slice(0, height);
  }

  private renderWide(width: number, height: number): string[] {
    this.focusPane = "diff";
    const lines: string[] = [];
    const contentWidth = width - 2;
    const bodyHeight = Math.max(5, height - 9);
    const commentCount = this.comments.filter(c => c.body.trim()).length;
    const [fileHeader, pathHeader] = this.fileHeaderRows(contentWidth);

    const title = ` Review: ${targetLabel(this.target)} `;
    lines.push(this.border(width, "╭", "─", "╮"));
    lines.push(
      this.dim("│") +
        this.pad(
          this.bold(title) + this.dim(`Files: ${this.files.length}  Comments: ${commentCount}`),
          contentWidth,
        ) +
        this.dim("│"),
    );
    lines.push(this.dim("├" + "─".repeat(width - 2) + "┤"));
    lines.push(this.dim("│") + fileHeader + this.dim("│"));
    lines.push(this.dim("│") + pathHeader + this.dim("│"));
    lines.push(this.dim("├" + "─".repeat(width - 2) + "┤"));

    const bodyRowStart = 6;
    const diffRows = this.diffRows(contentWidth, bodyHeight, bodyRowStart, 2, false);
    this.diffBounds = {
      rowStart: bodyRowStart,
      rowEnd: bodyRowStart + bodyHeight - 1,
      colStart: 2,
      colEnd: width - 1,
    };
    for (const row of diffRows) lines.push(this.dim("│") + row + this.dim("│"));

    lines.push(this.dim("├") + this.dim("─".repeat(width - 2)) + this.dim("┤"));
    lines.push(this.dim("│") + this.footer(contentWidth) + this.dim("│"));
    lines.push(this.border(width, "╰", "─", "╯"));

    return this.overlayIfNeeded(lines, width);
  }

  private renderNarrow(width: number, height: number): string[] {
    const lines: string[] = [];
    const bodyHeight = Math.max(5, height - 6);
    lines.push(this.border(width, "╭", "─", "╮"));
    const tabs = ["files", "diff"]
      .map(p => (p === this.focusPane ? this.inverse(` ${p} `) : ` ${p} `))
      .join(" ");
    lines.push(this.dim("│") + this.pad(tabs, width - 2) + this.dim("│"));
    lines.push(this.dim("├") + this.dim("─".repeat(width - 2)) + this.dim("┤"));
    const bodyRowStart = 3;
    const rows =
      this.focusPane === "files"
        ? this.renderFileRows(width - 2, bodyHeight, bodyRowStart, 2)
        : this.diffRows(width - 2, bodyHeight, bodyRowStart, 2);
    if (this.focusPane === "diff")
      this.diffBounds = {
        rowStart: bodyRowStart,
        rowEnd: bodyRowStart + bodyHeight - 1,
        colStart: 2,
        colEnd: width - 1,
      };
    for (const row of rows) lines.push(this.dim("│") + row + this.dim("│"));
    lines.push(this.dim("├") + this.dim("─".repeat(width - 2)) + this.dim("┤"));
    lines.push(this.dim("│") + this.footer(width - 2) + this.dim("│"));
    lines.push(this.border(width, "╰", "─", "╯"));
    return this.overlayIfNeeded(lines, width);
  }

  private footer(width: number): string {
    let text =
      this.mode === "edit-comment"
        ? "Enter save comment · Esc cancel"
        : width < 100
          ? "j/k line · click/select · wheel scroll · c comment · s submit · ? help · q quit"
          : "j/k line · h/l file · click select · wheel scroll · c comment · dd delete · s submit · ? help · q quit";
    return this.pad(this.dim(truncateToWidth(text, width)), width);
  }

  private overlayIfNeeded(lines: string[], width: number): string[] {
    if (this.mode === "help") {
      return this.centerBox(lines, width, [
        this.bold("Review help"),
        "",
        "j/k or ↑/↓       move selected line / file",
        "h/l or ←/→       previous/next file",
        "n / N            next/previous hunk",
        "c                comment selected diff line",
        "click file        select file in narrow list",
        "click diff line   select line",
        "mouse wheel       scroll diff",
        "dd               delete selected line comment",
        "s                submit review",
        "gg / G           top / bottom",
        "Ctrl+u/Ctrl+d    half page up/down",
        "Tab              cycle pane on narrow terminals",
        "q                quit",
        "",
        "Esc/?/q close help",
      ]);
    }
    if (this.mode === "edit-comment") {
      const dialogWidth = Math.max(20, Math.min(84, width - 16));
      return this.centerBox(lines, width, this.commentRows(dialogWidth, 12));
    }
    if (this.mode === "confirm-submit") {
      const actionable = this.comments.filter(c => c.body.trim());
      const content = [
        this.bold(`Submit ${actionable.length} comment${actionable.length === 1 ? "" : "s"}?`),
        "",
      ];
      for (const [i, c] of actionable.entries()) {
        content.push(`${i + 1}. ${reviewCommentLocation(c)}`);
        if (c.anchor?.diffLine) content.push(this.dim(`   ${c.anchor.diffLine}`));
        else if (c.anchor?.hunkHeader) content.push(this.dim(`   ${c.anchor.hunkHeader}`));
        content.push(
          ...wrapTextWithAnsi(`   ${c.body.trim()}`, Math.min(80, width - 12)).slice(0, 4),
        );
        content.push("");
      }
      content.push("Enter/y submit · Esc/n return");
      return this.centerBox(
        lines,
        width,
        content.slice(0, Math.max(8, this.tui.terminal.rows - 10)),
      );
    }
    if (this.mode === "confirm-cancel") {
      return this.centerBox(lines, width, [
        this.bold("Discard review comments?"),
        "",
        `${this.comments.filter(c => c.body.trim()).length} comment(s) will be lost.`,
        "",
        "Enter/y discard · Esc/n return",
      ]);
    }
    return lines;
  }

  private centerBox(base: string[], width: number, content: string[]): string[] {
    const boxWidth = Math.min(
      width - 4,
      Math.max(50, Math.min(90, Math.max(...content.map(l => visibleWidth(l)), 30) + 6)),
    );
    const start = Math.max(1, Math.floor((base.length - content.length - 2) / 2));
    const leftPad = Math.max(0, Math.floor((width - boxWidth) / 2));
    const overlay: string[] = [];
    overlay.push(" ".repeat(leftPad) + this.dim("╭" + "─".repeat(boxWidth - 2) + "╮"));
    for (const line of content) {
      overlay.push(
        " ".repeat(leftPad) + this.dim("│") + this.pad("  " + line, boxWidth - 2) + this.dim("│"),
      );
    }
    overlay.push(" ".repeat(leftPad) + this.dim("╰" + "─".repeat(boxWidth - 2) + "╯"));

    const out = [...base];
    for (let i = 0; i < overlay.length && start + i < out.length; i++) {
      out[start + i] = this.pad(overlay[i]!, width);
    }
    return out;
  }
}

async function review(
  pi: ExtensionAPI,
  args: string,
  ctx: ExtensionContext,
  activeIndexes: Set<ReviewIndex>,
) {
  const trimmedArgs = args.trim();
  if (trimmedArgs === "help" || trimmedArgs === "--help" || trimmedArgs === "-h") {
    if (ctx.mode !== "tui") {
      ctx.ui.notify("/review help requires interactive mode", "error");
      return;
    }
    await ctx.ui.custom<undefined>((tui, _theme, _kb, done) => {
      return new HelpComponent(reviewHelpLines(), tui, done);
    });
    return;
  }

  if (ctx.mode !== "tui") {
    ctx.ui.notify("/review requires interactive mode", "error");
    return;
  }

  const request = parseReviewRequest(trimmedArgs);
  if ("error" in request) {
    ctx.ui.notify(request.error, "error");
    return;
  }

  const cwd = ctx.cwd;
  if (!isGitRepo(cwd)) {
    ctx.ui.notify("/review must be run from inside a git repository.", "error");
    return;
  }

  const root = repoRoot(cwd);
  const { mode, target } = request;
  let index: ReviewIndex | undefined;
  let context: GitContext;
  let result: ReviewResult | null;
  try {
    index = createReviewIndex(root, target);
    activeIndexes.add(index);
    const collected = collectReview(root, target, index.env);
    context = collected.context;
    if (collected.files.length === 0) {
      ctx.ui.notify(`No changes found for ${targetLabel(target)}.`, "info");
      return;
    }
    if (mode === "nvim") {
      const outcome = await openNvimReview(root, target, index.env, ctx);
      if (outcome.action === "cancel") {
        ctx.ui.notify("Review cancelled", "info");
        return;
      }
      if (outcome.action === "error") {
        ctx.ui.notify(outcome.message, "error");
        return;
      }
      result = { target, comments: outcome.comments };
    } else {
      result = await ctx.ui.custom<ReviewResult | null>((tui, _theme, _kb, done) => {
        return new ReviewComponent(collected.files, target, tui, done);
      });
    }
  } catch (error) {
    ctx.ui.notify(
      `Could not review changes: ${error instanceof Error ? error.message : String(error)}`,
      "error",
    );
    return;
  } finally {
    if (index) {
      activeIndexes.delete(index);
      index.cleanup();
    }
  }

  if (result === null) {
    ctx.ui.notify("Review cancelled", "info");
    return;
  }

  if (result.comments.length === 0) {
    ctx.ui.notify("Review submitted with no comments; nothing sent.", "info");
    return;
  }

  pi.sendUserMessage(buildReviewMessage(result, context, root));
  ctx.ui.notify(`Sent ${result.comments.length} review comment(s) to pi.`, "info");
}

export default function (pi: ExtensionAPI) {
  const activeIndexes = new Set<ReviewIndex>();
  pi.on("session_shutdown", () => {
    for (const index of activeIndexes) index.cleanup();
    activeIndexes.clear();
  });
  pi.registerCommand("review", {
    description: "Review current git changes in Neovim and send comments to pi",
    handler: async (args, ctx) => {
      await review(pi, args, ctx, activeIndexes);
    },
  });
}
