/**
 * Review Summary - PR review kickoff with a rubric
 *
 * Usage:
 *   /review-summary              compare current branch against main
 *   /review-summary develop      compare current branch against develop
 *
 * The command sends a structured prompt to pi with commit/file/diff-stat
 * context and the rubric in lib/review-rubric.md. The model then uses tools to
 * inspect the code and returns a concise summary, findings, and reviewer
 * callouts.
 *
 * To change what a review checks or how its report reads, edit the rubric
 * file. It is read on every run, so no reload is needed.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const RUBRIC = fileURLToPath(new URL("./lib/review-rubric.md", import.meta.url));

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

  async function runReviewSummary(baseBranch: string, ctx: ExtensionContext): Promise<void> {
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
Base: \`${resolvedBase}\` · Merge-base: \`${mergeBase.substring(0, 8)}\` · ${commitCount} commit(s)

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

${fs.readFileSync(RUBRIC, "utf8").trimEnd()}`;

    if (!ctx.isIdle()) throw new Error("A turn started during review setup; rerun the command.");
    pi.sendUserMessage(message);
  }

  pi.registerCommand("review-summary", {
    description: "PR review summary with rubric and model-driven code inspection",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      if (parts[0] === "help") {
        ctx.ui.notify(
          "/review-summary [base] reviews this branch against base (default: main).",
          "info",
        );
        return;
      }
      const base = parts[0] || "main";
      try {
        if (parts.length > 1 || base.startsWith("-"))
          throw new Error("Expected one base branch/ref; see /review-summary help.");
        await runReviewSummary(base, ctx);
      } catch (error) {
        notifyError(ctx, error instanceof Error ? error.message : String(error));
      }
    },
  });
}
