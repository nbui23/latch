---
name: delete-comment
description: Find every code comment in Latch, classify it, and remove it. A decision goes to docs/adr, a hack becomes a GitHub issue, everything else is deleted. Use when the user says "/delete-comment", "delete comments", "comment sweep", or when lint reports latch/no-comments.
---

# Delete comments

Latch bans comments in code (see `docs/adr/0009-no-comments-in-code.md`). This skill clears the comments that remain, or that someone added.

## 1. Inventory

Run `pnpm lint`. The `latch/no-comments` rule reports every comment in TS and JS. If `comment-ratchet.json` lists files, empty the list first and run the lint again, so you see the comments in those files too.

Lint does not cover Rust, CSS, HTML or YAML. Search those by hand:

```sh
git grep -nE '^\s*//' -- '*.rs'
git grep -nE '/\*' -- '*.css'
git grep -n '<!--' -- '*.html'
git grep -nE '^\s*#' -- '*.yml' '*.yaml'
```

## 2. Classify each comment

Read the code around each comment before you decide. Use one category per comment. If a comment mixes a decision with history, split it: the decision is a Decision Record and the history is Stale.

| Category | Test | Action |
|---|---|---|
| Tautology | It repeats what the code already shows: names, steps, section banners. | Delete. |
| Stale | It names code, plans, tickets or behavior that no longer exist: "used to", "no longer", "previously", "this ticket", "plan Section", "AC-17", wrong counts. | Delete. |
| Excuse | It lets a shortcut stand: "MVP", "for now", "best-effort" on something that matters, "fine for a test", "Accepted", "historical", "must match", `ponytail:`, a workaround for another component. | Delete, and file an issue. |
| Decision Record | It records a non-obvious choice with a real trade-off, or a constraint that the code cannot show. | Move to an ADR, then delete. |

Write a ledger before you edit anything: one row per comment, with `file:line`, category, and destination (ADR number, issue number, or "delete").

## 3. ADRs first

1. Read `docs/adr/`. If an ADR already covers the decision, add to that ADR.
2. Otherwise, create the next number, `docs/adr/NNNN-slug.md`. Group by decision, not by comment. Keep tables and numbers verbatim.
3. Make sure that every claim in the ADR matches the code today.

## 4. Issues second

Follow `docs/agents/issue-tracker.md`. Run `gh issue list --state all` first, so you do not file a duplicate. File one issue per hack. In the body, give the file, quote the deleted comment, state the failure it hides, and propose the fix.

## 5. Delete last

- TS and JS: run `NODE_PATH=node_modules node .claude/skills/delete-comment/strip-comments.cjs <files>`. It removes each comment by its parser range, not by regex, because `//` occurs in strings and URLs. It keeps tool directives: `eslint-`, `@ts-`, `/// <reference`.
- Remove a full-line comment with its line. For a trailing comment, remove only the comment and the spaces before it.
- Collapse runs of blank lines to one, and remove a blank line at the start of a file.

## 6. Ratchet

`comment-ratchet.json` lists the files that may still hold comments. The rule is off for those files only.

- If you could not clear a file in this change, add its path to `files`.
- When you clear a file, remove its path. The list must only shrink.
- Never add a file to the list to make a new comment pass.

## 7. Verify

1. `git diff` must show comment removals only, plus the ADR files and the ratchet change.
2. Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `cargo test`. All must pass.
3. Add a comment to a clean file, make sure that `pnpm lint` fails, then remove it.

## 8. Report

Give the counts per category, the ADRs you wrote or changed, the issue numbers, and the lines removed (`git diff --shortstat`).
