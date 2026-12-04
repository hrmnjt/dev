---
name: review-general
description: Review the commits on the current branch against a base branch and write a pull-request review with a summary, a verdict, prioritised findings and reviewer callouts. Use when asked to review a branch, a diff or a pull request before it merges. An optional argument names the base branch; the default is main.
disable-model-invocation: true
---

# Review summary

Review what the current branch adds on top of its base branch and write the
report described under Output Format. This is a review: change no files.

## Scope

The base is the branch or ref named in the request. Without one, use `main`.

1. Resolve the base. Use it as given when
   `git rev-parse --verify --end-of-options "<base>^{commit}"` succeeds;
   otherwise try `origin/<base>`. If neither exists, stop and say that
   `git fetch origin` may be needed.
2. Stop with one line, and no review, when `HEAD` is detached, when the
   current branch is the base, when `git merge-base <base> HEAD` finds no
   common ancestor, or when the merge base is `HEAD` (no new commits).
3. Pin the range `<merge base>..<HEAD commit>`, both as full hashes. Review
   that range, not a `HEAD` that moves later.
4. List what is in it: `git log --format='%h %an: %s' <range>`,
   `git diff --name-status <range>` and `git diff --stat <range>`.

Say in one line which branch, base and merge base you are reviewing and how
many commits, then continue.

## Review Guidelines

Inspect the diff and relevant surrounding code with tools before writing the
final review. Briefly show the key checks as you work.

Flag only issues that:
- were introduced or made worse by the diff;
- have concrete, provable impact on correctness, performance, security, or
  maintainability; and
- are discrete, actionable, and likely worth fixing.

Do not speculate or combine unrelated issues in one finding.

### Priority

- **[P0]** — Blocking for all users, independent of input assumptions.
- **[P1]** — Urgent; fix in the next cycle.
- **[P2]** — Normal priority.
- **[P3]** — Minor improvement.

For each finding, cite the changed file and line, explain the impact and when it
occurs, and recommend a fix. Use one brief paragraph, keep snippets under three
lines, and omit praise or filler.

### High-signal checks

For code handling untrusted input, check for open redirects, unparameterized
SQL, SSRF through user-supplied URLs, and sanitization where output escaping is
required.

Inspect every changed `try/catch`. Flag silent parsing, IO, or network
fallbacks—and catches added only for lint—unless recovery is justified at that
layer. Prefer fail-fast behavior over silent degradation.

---

## Review Dimensions

Check every dimension, but report only concrete findings:

- **Design:** fit, modularity, coupling, and API boundaries.
- **Performance:** hot-path blocking, N+1 work, complexity, and waste.
- **Security:** injection, auth/authz, secrets, exposure, and input validation.
- **Effectiveness:** unnecessary complexity, dead code, and simpler alternatives.
- **Correctness:** edge cases, races, nullability, assumptions, and type safety.
- **Code Quality:** readability, consistency, duplication, and test coverage.

## Output Format

Use line-oriented markdown that copies cleanly into ADO PR comments. Do not use
tables.

**Summary** — One short paragraph covering the change, overall risk, and any
important caveats.

**Verdict** — `correct` (no P0/P1 findings) or `needs attention` (has P0/P1
findings).

**Findings** — one block per finding, most severe first. Replace placeholders in
braces; priority must be P0, P1, P2, or P3:

### [{priority}] `{path/to/file}`:{line} — {concise issue title}

{One brief paragraph describing the impact, triggering conditions, and fix.}

If there are no findings, write: *(none)*

**Human Reviewer Callouts (Non-Blocking)** — include only applicable items.
Do not repeat a callout as a finding unless it is independently defective.

- **Adds a database migration:** <files/details>
- **Adds a new dependency:** <package(s)/details>
- **Changes a dependency or lockfile:** <files/package(s)/details>
- **Modifies auth/permissions:** <what changed and where>
- **Breaks a public schema/API/contract:** <what changed and where>
- **Includes irreversible or destructive operations:** <operation and scope>

If none apply, write: *(none)*
