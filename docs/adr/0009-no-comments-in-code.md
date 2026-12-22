# No comments in code

Comments drift from the code, repeat it, or excuse a shortcut that then spreads. So code carries no comments. A decision goes into an ADR in `docs/adr/`. A known shortcut becomes a GitHub issue. Anything else is deleted.

The `latch/no-comments` ESLint rule in `eslint.config.js` enforces this for TypeScript and JavaScript. Tool directives (`eslint-`, `@ts-`, `/// <reference`) are allowed. Files that still hold comments are listed in `comment-ratchet.json`. The rule is off for those files only, and the list must only shrink. Rust, CSS, HTML and YAML are not enforced by a tool. The `/delete-comment` skill repeats the cleanup.
