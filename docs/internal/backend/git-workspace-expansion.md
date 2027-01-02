# Git workspace expansion

Contracts for the operator-requested expansion of the existing Git workspace.
The repository list and three-column workspace keep their current layout, tokens, panels,
menus and dialogs. New views open in the existing preview column or an existing-style dialog.

An item is complete only after its backend, user-facing controls, relevant real-repository/API
tests and browser checks are verified. GitLab/Gitea use HTTP fixtures and GitHub uses CLI command
fixtures; live account operations require configured accounts and are recorded separately.

## Requested capabilities

- [x] Visual conflict resolution: base/current/incoming/result, resolve, continue and abort.
- [x] Partial staging and unstaging: selected hunks and individual changed lines, stale-diff checks.
- [x] Worktrees: list, create, open in Git/Terminal and safely remove.
- [x] Full branch comparison and pull-request changed-file diffs.
- [x] Pull-request comments, approval and request-changes reviews.
- [x] Reflog recovery timeline and rescue a commit into a new branch.
- [x] Blame with line-to-commit navigation.
- [x] Interactive local rebase: reorder, squash, reword, drop, continue and abort.
- [x] Existing GitHub Actions job/step logs, including failure output.
- [x] Message-only amend with no staged files.
- [x] History author filtering.
- [x] Edit remote URLs and select/change/unset upstream tracking.
- [x] Clone branch, shallow depth and sparse checkout options.
- [x] Graph search, ref filtering and older history.
- [x] GitLab and Gitea repository request integrations with account setup.
- [x] Submodule management.
- [x] Git LFS status and controls.
- [x] Patch import/export.
- [x] Commit-signature visibility.

## Verification

Verified locally on 2026-09-22: backend build/vet and tests for the changed Git/provider/API packages;
race checks for Git and both provider adapters; frontend lint, TypeScript, 122 Bun logic tests,
production build and 50 Git/design-system browser checks. New preview screenshots were inspected.
The real LFS lifecycle passed with an isolated git-lfs 3.6.1 binary on PATH; no host package was installed.
No CI workflows, release changes, commits or pushes are part of this request.

## Local history and working files

- `/conflict` returns base/current/incoming blobs, the working result and a version digest.
  Text edits require both `service.control` and `file.write`; choosing a whole side or deletion is
  destructive and uses ordinary confirmation. The server re-reads the index and working file before
  writing. Text is limited to 2 MiB; binary files and symlinks use whole-side selection. A submodule
  conflict records the selected gitlink in the parent index; update the child checkout afterward.
  `/operation/start` accepts merge, cherry-pick or revert, starts from a clean tree and keeps conflicts.
  Continue rejects unmerged entries. Abort is destructive with ordinary confirmation.
  With the optional `expectedCheckout` from [status](git-backups-users.md#git-working-copies),
  both use the operation from the verified reading under the checkout lock. A different
  operation or tip returns `409 checkout_changed` before Git is asked to act.
- `/patch` and `/patch/stage` expose and apply selectable raw diff line IDs. The server reconstructs
  the selected index content from its own snapshot, verifies the version and runs `git apply --cached`
  with stdin. Unstaging reverses the selection without writing the working file. File content is
  limited to 2 MiB and selectable diffs to 400 KB; binary files, gitlinks, symlinks and oversized diffs
  retain the ordinary whole-file action. Newline-at-EOF markers and quoted/Unicode paths are preserved.
- `/rebase/plan` lists 1–100 linear commits after an ancestor. The tree must be clean, on a branch and
  outside another operation. Commits reachable from fetched remote refs are refused; fetch first to
  update that knowledge. `/rebase` accepts each planned SHA exactly once with pick/reword/squash/drop,
  verifies the original head, and creates `jd-before-rebase-<timestamp>` before rewriting. First-kept
  squash is refused. The private `--git-editor` entrypoint writes only expected Git editor files from
  `jd-rebase-plan.json` in the checkout's Git metadata. No `exec` or arbitrary todo syntax is accepted.
  Conflicts use the normal resolver and continue/abort; the plan survives server restarts and is removed
  on completion/abort. Existing terminal-created rebases can also continue with their default messages.
- `/remote/update` sets a remote's address (`{name, url}`), refusing one with a scrubbed `***@`. A
  caller that worked `url` out from the address it read passes that as `from`, and the remote is
  changed only while its configured address is exactly `from` (or already `url`), one value of it:
  the list reads `git remote get-url`, which applies the account's `url.<base>.insteadOf`, and
  writing that form back would make the account's rewrite the repository's own; an address changed
  since it was read is not the caller's to overwrite. Any other value is a `409` `remote_mismatch`
  (`gitx.ErrRemoteMismatch`), a conflict with what is there rather than a malformed request. The
  GitHub page's rename sends it (`TestRemoteUpdateFromTheAddressRead`,
  `TestGitRemoteUpdateHoldsToTheAddressRead`).
- `/reflog` pages 100 HEAD entries. Rescue creates a new branch at the chosen commit without switching
  branches or rewriting files. `/blame` returns 200 lines and navigation to each responsible commit.
  `/signature` distinguishes unsigned, verified, bad, expired, revoked and unchecked signatures;
  verification uses the owner's Git signing configuration. An SSH signature without allowed signers is
  unchecked, never described as unsigned or verified.
- `/worktrees` lists attached checkouts and their accessibility under the roots. Creation chooses an
  existing branch or a new branch and writes only into a new folder under a resolved parent. Removal
  uses the destructive tier but no typed phrase; main/current/locked/dirty checkouts are refused.
  Discovery lists linked worktrees wherever under the roots they sit, hidden directories included,
  and marks each with `worktree` and its `main` checkout. A dirty worktree, which this route refuses,
  is deleted through `POST /git/repository/delete` instead: `git worktree remove --force` in its
  repository, behind the worktree's directory name as a typed phrase, with what is uncommitted in it
  counted first by `GET /git/removal` (see [Git working copies](git-backups-users.md#git-working-copies)).
- Remote URL edits and set/unset upstream use validated explicit argv. Clone audit records omit
  URL credentials, queries and fragments. A malformed address is left out even on refusal.
  Clone optionally selects a
  branch/tag, shallow depth (1–100,000) and up to 100 sparse directories. Sparse setup failure leaves
  the new clone in place and reports its path. Graph pages contain up to 500 commits and reach 5,000 deep, with
  literal search and ref filtering; the Git page's graph loads them as one windowed scroll. Comparison file lists and diffs use frozen base/head SHAs. Message-only amend is
  supported without staging a file.

Pull also handles a local branch without upstream tracking: it checks for the same branch on the
configured branch remote, or `checkout.defaultRemote` when the branch has no remote preference.
Otherwise it requires a unique matching remote, and lets Git establish tracking during the fetch.
An existing upstream is never replaced, even when it is gone. Missing or ambiguous remote branches
require **Branches → Set upstream**, while unpublished branches can use Push. Remote lookup and fetch
errors remain failures; local edits and divergent commits retain Git's fast-forward-only protection.
On the Git page a pull blocked by local work or by another account's folder opens `PullBlockedDialog`
(`components/git/pull-blocked.tsx`) instead of a toast: **Give them to … and pull**, or **Stash and
pull** and **Discard and pull** beside the files each would act on. A step that clears one obstacle
and meets the next — a folder given back, then the files a half-finished pull left in it — turns the
dialog into that one.

## Submodules, LFS and patches

The existing More menu opens each tool in the preview. Submodules list the expected/checked-out commits,
initialization and dirty state, with add, initialize/update, URL sync, open-in-Git, deinitialize and
remove controls. Updates explicitly select checkout mode and one literal path; file/ext transports are
disabled. Children with local changes cannot be removed or deinitialized. Git retains removed modules'
metadata for recovery. Nested modules are managed by opening the child repository in Git.

The runtime image includes `git-lfs`; local runs without it show an unavailable state. LFS offers
repository-local install, status, file/pattern lists, track/untrack, fetch and download of working
objects. It never migrates history or prunes LFS objects. Tracking edits `.gitattributes`; commit that
file with the relevant assets. LFS mutations require `service.control` plus `file.write`.

Patch exchange exports staged, unstaged tracked, or one commit's changes (first parent for merges) with full object IDs and binary
patch data, up to 2 MiB. Import first checks the supplied patch and its paths in a clean checkout, then
returns a version and file summary. Applying re-checks both, uses stdin, and can stage the result.
`/patch/check` is read-only despite its POST body; import requires `service.control` and `file.write`.
Imported paths pass through the checkout's file resolver, and Git's native apply checks remain enabled.
Patches import changes, not email authorship or a commit series.

## Provider accounts

GitHub retains its existing per-owner `gh` authentication. Its preview adds changed-file patches,
conversation pages, reviews tied to the viewed repository, base branch and head, and Actions job/step
logs. Comments and reviews are written in the box under a request's conversation: a comment posts
straight to the conversation, and an approval or a request for changes uses the normal confirmation
dialog, naming the repository, base branch and commit. The server verifies the CLI's current default
and the numbered pull before merging, checking out or publishing a review. Workflow definitions stay
unchanged. See [`processes-terminal-github.md`](processes-terminal-github.md#github-sign-in).

The More menu's **GitLab and Gitea** opens `forgex` request management. A `system.admin` account connects
an HTTPS base URL (with an optional server subpath), project path and token. HTTP is accepted only for
literal loopback addresses. GitLab tokens need API access; Gitea tokens need repository/issue access and
user-read access. Setup verifies the account and project before replacing the saved connection.
The whole credential record is sealed with `auth.Sealer` under a settings key derived from the resolved
checkout path and Linux UID. The public response never includes the token. Moving a checkout or changing
its owner requires reconnection. Disconnect removes the saved connection; it does not revoke the token
on the provider. Git SSH keys and credential helpers remain the source of clone/push authentication.

`GET /git/forge/` returns a `revision` even for an unconfigured checkout. It identifies the settings
key and sealed record, so replacing just the token changes it. Setup, disconnect and the request
routes take that value as the optional `expectedAccount` query parameter. A mismatch returns
`409 forge_account_changed` before contacting the provider. Setup and disconnect also compare the
stored record in the write itself. This leaves a concurrent replacement intact even if it arrived
while the provider was verifying the token. Clients that omit the parameter continue to address
the current account by checkout path.

Both adapters list/page requests, show descriptions/diffs/conversations, open new requests, comment,
approve and merge. Gitea additionally offers request-changes reviews; GitLab uses comments for that
feedback and its project approval rules decide eligibility. Source branches must already be pushed.
GitLab supports merge/squash and Gitea merge/squash/rebase. Mutations require `service.control`, check the
viewed head and pin approvals/merges where the provider API supports it. Remote branch protections still
apply. GitLab diff pages report omitted files; Gitea reads the complete diff within the 4 MiB response
limit. Expired/insufficient tokens and provider limits are surfaced as errors with the provider link.

Provider requests have 30-second timeouts, bounded bodies and no authenticated redirects. Request data
can choose only the documented operation, branch, page and request number; it cannot supply a new API
URL outside administrator account setup. Audits record the provider operation, request number and SHA,
never token or comment text. Existing SQLite settings store the sealed account records, so no schema
migration or separate credential database is introduced.

## Verification commands and limits

Run backend build/vet and tests for `internal/gitx`, `internal/ghx`, `internal/forgex`, and `internal/api`.
Race-check the three Git/provider packages. Real repository tests cover selected lines/chunks, Unicode
and newline handling, stale edits, conflict continue/abort, worktrees, rescue/blame/signatures, rebase,
submodules and patch containment. A loopback Git daemon verifies branch/shallow/sparse cloning.
`ops_pull_test.go` uses temporary repositories to cover missing/unfetched tracking, remote selection,
ambiguity, existing/gone upstreams, detached HEAD, lookup failures and preservation of local work.
`pullblock_test.go` covers reading git's refusal, stash-and-pull and discard-and-pull and, under
`sudo go test`, a pull refused before writing into a root-owned folder and completed once it is given
back, including a folder holding only untracked copies of what the pull adds, which then goes on to
Discard; `hostexec/owned_test.go` proves `GiveBack` will not follow a link out of the tree.
`TestLFSLifecycleUsesRepositoryConfig` needs `git-lfs` on PATH and uses only a temporary repository.
GitHub tests replace the CLI runner. GitLab/Gitea tests use local HTTP fixtures to prove payloads,
credential isolation, encryption, account replacement during verification, head checks and redirect
refusal. They do not post live reviews.

Frontend verification is lint, `bunx tsc --noEmit`, `bun test src`, production build and the Git browser
specs (`git-ui.spec.ts`, `git-features.spec.ts`) plus `design-system.spec.ts`, against the freshly built
server. This verifies local behavior and mocked provider interactions. Live provider account tests and
a complete Docker image rebuild are separate operational acceptance, not implied by those checks.
