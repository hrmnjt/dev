# TODO

## Review skills

`review-data` and `review-general` (`claude/.claude/skills/`) still carry the
first draft of their rules. To tune them:

1. Put a copy in a work repository, where an agent VM can edit it: the files in
   `.agents/skills/review-summary/`, with a link from
   `.claude/skills/review-summary`
   ([why that place and name](claude/README.md#boundaries)).
2. Run it on real pull requests. Correct the skill in the session that produced
   the result, then run it again in a clean session.
3. Bring the result back as a spec and fold it into the global skill. That is
   an edit on the Mac: `.claude` is read-only in a VM.

In `review-data`, the line to replace is "take the convention from neighbouring
code": it stands in for the rules on Databricks, lineage, table names and the
data model. The three reviewers (security, performance, data domain) become
three sections of the skill, run one after another.
