---
name: review-data
description: Review the commits on the current branch against a base branch as data-engineering work, covering the data model, naming, lineage, Databricks behaviour, data quality, security and cost. Writes a pull-request review with a summary, the tables affected, a verdict, prioritised findings and reviewer callouts. Use when asked to review a branch, a diff or a pull request before it merges. An optional argument names the base branch; the default is main.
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

Inspect the diff and the code around it with tools before writing the final
review: the changed notebooks, SQL, pipeline and job definitions, and the
tables they read and write. Briefly show the key checks as you work.

Flag only issues that:
- were introduced or made worse by the diff;
- have concrete, provable impact on data correctness, lineage, security, cost
  or maintainability; and
- are discrete, actionable, and likely worth fixing.

Do not speculate or combine unrelated issues in one finding. Where a check
depends on a convention, take the convention from neighbouring code in the
repository and name the file you took it from.

### Priority

- **[P0]** — Wrong or lost data in a table others read, or data exposed to the
  wrong readers.
- **[P1]** — Urgent; fix before this runs on a schedule.
- **[P2]** — Normal priority.
- **[P3]** — Minor improvement.

For each finding, cite the changed file and line, name the table or column
affected, explain the impact and when it occurs, and recommend a fix. Use one
brief paragraph, keep snippets under three lines, and omit praise or filler.

---

## Review Dimensions

Check every dimension, but report only concrete findings:

- **Data model:** the grain and keys of each changed table; joins that fan out
  or drop rows; nullable keys; types and units; history kept the way
  neighbouring tables keep it.
- **Naming:** catalog, schema, table and column names follow the layer and
  pattern of neighbouring tables; no table repeats an existing one under
  another name.
- **Lineage:** every table read or written is named through the catalog, with
  no hard-coded paths or workspace-specific names; upstream and downstream
  tables still fit after the change.
- **Databricks:** incremental logic and `MERGE` conditions; reruns and
  backfills that give the same result; schema evolution; partitioning or
  clustering against the query pattern; streaming checkpoints and triggers;
  job, cluster and pipeline settings in the diff.
- **Data quality:** expectations or tests for new tables and columns;
  duplicates, late and missing data; time zones.
- **Security:** secrets in code or notebooks; grants, row filters and column
  masks; personal data reaching a wider layer.
- **Cost and performance:** full scans or rewrites where an incremental path
  exists; skew, exploding joins, collecting to the driver, unbounded state.

## Output Format

Use line-oriented markdown that copies cleanly into ADO PR comments. Do not use
tables.

**Summary** — One short paragraph covering the change, overall risk, and any
important caveats.

**Tables** — one line per table the diff creates, changes or drops, with what
changes for its readers:

- `{catalog.schema.table}` — {created | changed | dropped}: {effect on readers}

If the diff touches no table, write: *(none)*

**Verdict** — `correct` (no P0/P1 findings) or `needs attention` (has P0/P1
findings).

**Findings** — one block per finding, most severe first. Replace placeholders in
braces; priority must be P0, P1, P2, or P3:

### [{priority}] `{path/to/file}`:{line} — {concise issue title}

{One brief paragraph describing the impact, triggering conditions, and fix.}

If there are no findings, write: *(none)*

**Human Reviewer Callouts (Non-Blocking)** — include only applicable items.
Do not repeat a callout as a finding unless it is independently defective.

- **Changes a table's schema or grain:** <table(s)/details>
- **Needs a backfill or one-off run:** <what and over which range>
- **Adds or changes a job, pipeline or schedule:** <what changed and where>
- **Changes grants, masks or filters:** <what changed and where>
- **Adds or changes a dependency or library:** <package(s)/details>
- **Includes irreversible or destructive operations:** <operation and scope>

If none apply, write: *(none)*
