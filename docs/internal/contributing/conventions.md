# Contributor conventions

- **Comments explain why, not what.** The prose in this codebase is unusually dense with rationale — match
  it, and when you change a behaviour a comment justifies, update the reasoning rather than deleting it.
- **Commit messages are imperative sentences describing intent**, not conventional-commit prefixes:
  "Report on the server, not on the container it runs in".
- Prettier for TS/TSX: no semicolons, double quotes, `printWidth: 100`, trailing commas. Go: standard
  formatting; `backend/staticcheck.conf` turns off only ST1005, because capitalised error strings are
  house style (CONTRIBUTING.md says why).
- **Browser specs wait on a condition, not a clock.** Wait for what a fixed pause stands in for:
  `expect(...)` on the locator, `expect.poll` on what the mock recorded, `waitForResponse` or
  `waitForRequest`, `risen(page)` before a box is read, and `stillFrame(page)` (both in
  `frontend/tests/browser/risen.ts`) before a capture, once what the capture is of has been drawn
  (`stillFrame` sees the page, not a read still out). `page.waitForTimeout` is kept only where a
  spec proves a non-event (nothing was sent in the window, the menu stayed closed), is itself the span a
  reading is taken over (a stillness probe, the window idle frames are counted in), or paces a
  recording a person watches, and each one says so in a `// Fixed wait…` comment above it.
- AGPL-3.0 with an additional grant to the owner — read CONTRIBUTING.md before touching licence headers or
  adding dependencies.

## Contribution templates

`.github/pull_request_template.md` prompts for the change, rationale, validation, UI evidence, documentation
review, and agreement to the contribution terms. `.github/ISSUE_TEMPLATE/` contains bug and feature forms;
its `config.yml` directs vulnerabilities to private reporting and hides blank issues from contributors
without write access. Template labels must already exist in the repository (`bug` and `enhancement`).

The PR and bug templates are adapted from T3 Code, with its MIT notice preserved in
[`.github/TEMPLATE_LICENSE`](../../../.github/TEMPLATE_LICENSE). Keep their prompts aligned with
[`CONTRIBUTING.md`](../../../CONTRIBUTING.md). GitHub activates the templates from the default branch;
a PR into a release branch still needs to reach the default branch before contributors see them.
