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
