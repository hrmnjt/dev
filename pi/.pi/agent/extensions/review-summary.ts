/**
 * Review Summary - PR review kickoff with a rubric
 *
 * Usage:
 *   /review-summary                   data rubric, against main
 *   /review-summary general           general rubric, against main
 *   /review-summary develop           data rubric, against develop
 *   /review-summary general develop   both, in either order
 *
 * The command sends a structured prompt to pi with commit/file/diff-stat
 * context and one rubric from lib/rubrics/. The model then uses tools to
 * inspect the code and returns a concise summary, findings, and reviewer
 * callouts.
 *
 * A rubric is a Markdown file in lib/rubrics/, and its file name is what you
 * type. To change what a review checks or how its report reads, edit that
 * file; to add a rubric, add a file. The folder is read on every run, so no
 * reload is needed. For a base branch named like a rubric, write
 * heads/<name>.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const RUBRICS = fileURLToPath(new URL("./lib/rubrics/", import.meta.url));
// The rubric used when none is named.
const DEFAULT_RUBRIC = "data";

function rubricNames(): string[] {
  return fs
    .readdirSync(RUBRICS)
    .filter(file => file.endsWith(".md"))
    .map(file => file.slice(0, -".md".length))
    .sort();
}

function notifyError(ctx: ExtensionContext, message: string): void {
  ctx.ui.notify(message, "error");
}

export default function (pi: ExtensionAPI) {
  async function git(args: string[], ctx: ExtensionContext): Promise<string> {
    const result = await pi.exec("git", args, { cwd: ctx.cwd, timeout: 10000 });
    if (result.code !== 0) {
      throw new Error(
        result.stderr?.trim() || `git ${args.join(" ")} exited with code ${result.code}`,
      );
    }
    return (result.stdout ?? "").trim();
  }

  async function gitOk(args: string[], ctx: ExtensionContext): Promise<boolean> {
    const result = await pi.exec("git", args, { cwd: ctx.cwd, timeout: 10000 });
    return result.code === 0;
  }

  async function resolveBaseBranch(
    baseBranch: string,
    ctx: ExtensionContext,
  ): Promise<string | null> {
    for (const ref of [baseBranch, `origin/${baseBranch}`]) {
      if (await gitOk(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], ctx))
        return ref;
    }
    return null;
  }

  async function runReviewSummary(
    baseBranch: string,
    rubric: string,
    ctx: ExtensionContext,
  ): Promise<void> {
    if (!ctx.isIdle())
      throw new Error("Wait for the current turn to finish before starting a review.");
    if (!(await gitOk(["rev-parse", "--git-dir"], ctx))) {
      notifyError(ctx, "Not in a git repository");
      return;
    }

    let currentBranch: string;
    try {
      currentBranch = await git(["rev-parse", "--abbrev-ref", "HEAD"], ctx);
    } catch {
      notifyError(ctx, "Failed to determine current branch");
      return;
    }

    if (currentBranch === "HEAD") {
      notifyError(ctx, "You are in detached HEAD state. Checkout a branch first.");
      return;
    }

    const resolvedBase = await resolveBaseBranch(baseBranch, ctx);
    if (!resolvedBase) {
      notifyError(
        ctx,
        `Base branch "${baseBranch}" not found (tried local and origin/${baseBranch}). Make sure you've run \`git fetch origin\` first.`,
      );
      return;
    }

    if (currentBranch === resolvedBase) {
      notifyError(ctx, `You are on ${resolvedBase}. Checkout the feature branch to review.`);
      return;
    }

    const currentHead = await git(["rev-parse", "HEAD"], ctx);
    let mergeBase: string;
    try {
      mergeBase = await git(["merge-base", resolvedBase, currentHead], ctx);
    } catch {
      notifyError(
        ctx,
        `No common ancestor found between ${currentBranch} and ${resolvedBase}. Are they related?`,
      );
      return;
    }

    if (mergeBase === currentHead) {
      ctx.ui.notify(`No new commits on ${currentBranch} compared to ${resolvedBase}`, "info");
      return;
    }

    // Gather lightweight context only. The model should inspect files and diffs
    // itself with tools so its reasoning stays visible in the conversation.
    const range = `${mergeBase}..${currentHead}`;
    const commitDetail = await git(["log", "--format=%h %an: %s", range], ctx);
    const commitCount = commitDetail ? commitDetail.split("\n").length : 0;
    const changedFiles = await git(["diff", "--name-status", range], ctx);
    const diffStat = await git(["diff", "--stat", range], ctx);

    const message = `📋 **PR Review** — \`${currentBranch}\` → \`${resolvedBase}\`
Base: \`${resolvedBase}\` · Merge-base: \`${mergeBase.substring(0, 8)}\` · ${commitCount} commit(s) · Rubric: \`${rubric}\`

Review the pinned range \`${range}\`, not a later moving HEAD.

## Commits
\`\`\`
${commitDetail || "(no commits)"}
\`\`\`

## Files Changed
\`\`\`
${changedFiles || "(no files)"}
\`\`\`

## Diff Scope
\`\`\`
${diffStat || "(no changes)"}
\`\`\`

---

${fs.readFileSync(path.join(RUBRICS, `${rubric}.md`), "utf8").trimEnd()}`;

    if (!ctx.isIdle()) throw new Error("A turn started during review setup; rerun the command.");
    pi.sendUserMessage(message);
  }

  pi.registerCommand("review-summary", {
    description: "PR review with a rubric and model-driven code inspection: [rubric] [base]",
    handler: async (args, ctx) => {
      try {
        const names = rubricNames();
        const words = args.trim().split(/\s+/).filter(Boolean);
        if (words[0] === "help") {
          ctx.ui.notify(
            `/review-summary [rubric] [base] reviews this branch against base (default: main) with a rubric (default: ${DEFAULT_RUBRIC}). Rubrics: ${names.join(", ")}.`,
            "info",
          );
          return;
        }
        // A word that names a rubric picks it; any other word is the base.
        const rubrics = words.filter(word => names.includes(word));
        const bases = words.filter(word => !names.includes(word));
        if (rubrics.length > 1 || bases.length > 1 || bases[0]?.startsWith("-"))
          throw new Error(
            "Expected at most one rubric and one base branch/ref; see /review-summary help.",
          );
        const rubric = rubrics[0] ?? DEFAULT_RUBRIC;
        if (!names.includes(rubric)) throw new Error(`No rubric named "${rubric}" in ${RUBRICS}`);
        await runReviewSummary(bases[0] ?? "main", rubric, ctx);
      } catch (error) {
        notifyError(ctx, error instanceof Error ? error.message : String(error));
      }
    },
  });
}
