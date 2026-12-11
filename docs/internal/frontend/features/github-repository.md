# One GitHub repository's page

`/github/<owner>/<name>?account=<connection>&tab=<view>`: one repository on GitHub, read and changed
through one connected GitHub account. Since 0.9.3 it is the repository alone, held to the shape a
container's page took in #696 (the standard's *A repository is the whole page*): no rail of the other
repositories, no walk, no picture. The API is
`frontend/src/lib/github-types.ts`; every path is built by `githubRepoApi` and every address by
`githubRepoHref` (`lib/github.ts`).

**Files:** `app/(dashboard)/github/[owner]/[repo]/page.tsx` → `components/github/repo-page.tsx` (the
frame, the account, the read, the failure states) and one file per part under
`components/github/repo/`: `identity.tsx`, `acts.tsx` (archive, visibility, delete),
`overview.tsx` and `overview-about.tsx` (its side column), `commits.tsx` with `branches.tsx` (the
Commits workbench), `list-workbench.tsx` (the list-beside-one-read frame) with `pulls.tsx` and
`issues.tsx`, `actions.tsx` with `actions-runs.tsx` and `actions-dispatch.tsx`, `access.tsx`,
`settings.tsx`, `shared.tsx` (the repository context, gated buttons, paging), `model.ts` (the pure
logic, unit-tested in `model.test.js`) and `readme-model.ts` (the README's addresses, the language
shares and the Overview's picks, in `readme-model.test.js`).

## The frame

- `Workspace` named "Repository" (its Refresh key reads the repository and bumps the context's
  `round`, which each view's lists follow) round `Page fill="workspace"`. The head, in the page's
  gutter: the way back, "GitHub" to `/github?account=<connection>`, and `?`; the identity line; the
  view strip. Under it the open view, the whole width: Overview, Access and Settings are read in the
  gutter (`max-w-[1440px]`); Commits, Pull requests, Issues and Actions are workbenches held to the
  window, running to the sheet's edges (`REPO_WORKBENCH` in `model.ts`).
- **The views in the address.** `?tab=` names the view; a bare address opens on the one last left.
  `?tab=branches` lands on Commits and `?tab=collaborators` on Access, the views that hold them since
  0.9.3 (`REPO_TAB_MOVED`, `repoTabOf`). A view keeps its own place beside it (`?pull=`, `?issue=`,
  `?branch=`, `?workflow=`, `REPO_VIEW_PARAMS`), which the page drops when the reader moves to another
  view; a press on another view's thing (a pull request on the Overview) goes through the context's
  `openView`, pushed so Back returns.
- **The account.** `?account=` names the connection. Without it the page reads `/github/connections`
  and the active connections' lists one at a time, and uses the first that lists the repository. None
  does: `MissingThing` "… is not reachable" with **Back to GitHub**.
- **The read.** The repository (`GitHubRepositoryDetail`) is read once and again after every change,
  never on a timer. Each view reads its own lists when it opens.
- **No rail.** Until 0.9.3 the list page's repositories stood beside the page from `xl`, with Alt+↑
  and Alt+↓ walking them. The operator took the rail away on 11 Dec 2026, as on a container's page:
  the list is one press back.
- **Failure states** (`RepoUnavailable`): `github_not_found` or `github_connection` →
  `MissingThing` with the way back; `github_reconnect` → a **Reconnect** link to the list page, which
  owns signing in; `github_rate_limited` → when the limit lifts (from `Retry-After`) and **Try
  again**; anything else → `ErrorState`.
- **Loading.** The identity line in its loaded shape with the owner's face and the name the address
  gives, its command's place held, and the strip's box and a reading view's padding under it
  (`data-slot="github-repo-waiting"`), so nothing moves when the repository lands.

## The identity line

`data-slot="github-repo-identity"`, labelled "About <owner>/<name>". The owner's `ForgeFace`, the name
(the owner before it from `sm`), and only the facts that are not the expected answer: archived first
in the warning ink, the visibility (private and internal in the primary ink), the repository it was
forked from (desk only), the role when below admin, and when it was last pushed to, in one unit
(desk only). Its language, stars and default branch are the Overview's About.

The command is **Clone** (opens `CloneToServerDialog` from `components/github/clone-dialog.tsx`), or
**Open** in Local Git when `localCheckoutsOf` finds a checkout of it in `/git/` (matched by remote).
The `⋯` (`VerbMenu`): Open on GitHub, Clone to server, Copy clone URL, Archive or Unarchive, Make
public or private, Delete. A verb its ability holds back stays in the menu `aria-disabled` with the
reason in its tooltip (`VerbSpec.reason`).

## The views

| View | What it draws | States |
| --- | --- | --- |
| Overview | Reading, two columns from `lg`: a main column and an 18rem side column, which comes first on a phone (`RepoAbout`). Main: **Recent commits** (5 on the default branch, `GET …/commits?sha=<default>&page=1`; face, subject linked to GitHub in the same tab, author · time, verified mark, short sha; **All commits** → Commits), **Pull requests** (the open ones, `GET …/pulls?state=open&page=1`, up to 5 `ChoiceRow`s without arrows opening `?tab=pulls&pull=<n>`, the count in the head, **All** → Pull requests), the **README** headed by its file name (`Markdown` after `absoluteReadme` made its relative pictures GitHub `raw` addresses and its relative links GitHub `blob` pages, `GET …/readme`). Side: **About** (description, homepage, topics, then a `DetailList` of only the facts with a value: branch, language, stars, forks, open issues, template, fork of, created, pushed), **On this server** (checkouts then at most 3 worktrees, "and N more worktrees" into Local Git; folder → Local Git, branch, "N changes" in the warning ink), **Languages** (`LanguageBar`, `LanguageList` of 3 on one line), **Checks** (each workflow's latest run on the default branch, at most 4, `GET …/actions/runs?branch=<default>&page=1`, `Status` dot and word; **Actions** → Actions). The sections that may not be drawn (Languages, Checks) come last in the side column. No picture, no frames, no tiles; what you may do is the Access view's. | Each section holds its loaded shape while read (5 commit ghosts at the row's pitch, 2 pull ghosts, 1 checkout ghost, 2 check ghosts, a 16rem README floor), and its own failure is one line with Try again (Checks just isn't drawn). No README, an empty one, and one too long are one line each. Languages draws nothing when GitHub measured none. No open pull requests is one line, and the section stays. No checkout: "No checkout yet." and **Clone** (not for an account without `service.control`). `round` reads every section again. |
| Commits | Workbench: the branches as a side column (`ResizeHandle`, width kept) beside the picked branch's history. Branches: the default first, `default` mark, protected shield with the protection and rulesets in a popover (`GET …/branches/protection`, read when opened; the unreadable half says why), head sha faint where the column is wide; the picked one the accent fill; **New branch** (name, from a branch: the picked one by default; the new one is picked); per row `⋯`: Copy name, Open on GitHub, Delete (ordinary confirm; held for the default branch and without `push`/`destructive`). 100 a page, **Show more**. Commits: `?branch=` (pushed; the default without it), each commit's first line (whole message on hover), author (`ForgeFace` with a login), time in one unit, verified mark, short sha that copies; the row is the commit's link on GitHub; **Show older**; `⋯` Open on GitHub for the branch's history. Phone: one pane over a `PaneBar` (Branches · Commits), Branches first for `?tab=branches`. | Each pane: skeleton rows at the row's height, `ErrorState` with retry, one line when empty. |
| Pull requests | Workbench held to the window: the list (Segments Open, Closed, Merged, All; rows of one height: state mark, number and title, author and head → base, updated, draft; labels once the list is widened), resizable and kept, beside the request read (`?pull=<n>`, pushed; on a desk with none in the address the first row is read without writing it). The detail's head: state, number and title, **Merge** (held with the reason for a draft, a conflict, no method or the ability), **Close** or **Reopen**, `⋯` (Open on GitHub in the same tab, Copy link); under it one line of facts (who wants which branch where, +/−, files, commits, whether it merges, updated), the body as `Markdown`, **Checks** and **Reviews** as sections when they have rows. A phone shows one pane: a row opens the request with a back arrow; Close/Reopen go in the `⋯`. | The list's own rows at their pitch, `EmptyNote`, `ErrorState`; the detail's head at its height with a bar for the title, `LoadingRows`, `ErrorState`. |
| Issues | The same workbench: Segments Open, Closed, All, a label select, **New** (title, description, labels); rows with state mark, number and title, author, updated, comments (labels once widened). The detail (`?issue=<n>`): state, number and title, **Edit**, **Close** (as completed or not planned) or **Reopen**, `⋯`; facts (opened by, updated, labels) and the body. A phone: one pane, Edit in the `⋯`. | Issues switched off: `MissingThing` with **Settings**. Loading, empty and failed as Pull requests. |
| Actions | Workbench: workflows beside their runs. The side lists All workflows, then each workflow (name, its file in mono, a state word only when it is not active); it resizes and keeps its width, and the picked one is in `?workflow=`. The runs head names the workflow, with **Run** (inputs in a dialog) only where `dispatch.available`, or "Runs on its triggers" with GitHub's reason in a tooltip, and a `⋯` with Open on GitHub. Runs are one height each: state dot and word from `runState` in a fixed column, the title (a link to the run, same tab), the workflow when All, branch, event, actor and time. Verbs show on hover and are always drawn on touch: **Re-run** (all, or failed jobs, for a failed run) once finished and **Cancel** (confirmed) while queued or running. The list is read again every 15 s while a run is live. Phone: Workflows · Runs on a `PaneBar`. | Workflows unreadable: GitHub's sentence in one line, with All workflows' runs still beside it. No runs: "No runs yet." |
| Access | Reading view; from `lg` **You** beside **Collaborators** and **Invitations**, one column below. You: the role as the head's count; one sentence of what you may do (`accessSummary`: "You can do everything here.", the allowed acts joined, "You can unarchive it and delete it." on an archived repository, or "You can only read here."); the installation's selection and the App's grant in words with **Change what the App reaches on GitHub** (same tab); then only the held acts as rows of one height, each with its reason (truncated, the whole of it behind the row's ⓘ, which a press, a tap or the keyboard opens). The dashboard account's rights first: no `service.control` is one row "Every change"; no `destructive` is one row of what GitHub would allow that needs it (deleting the repository or a branch, its visibility, removing people). The acts an archive holds are one row, "Everything else", after any held for a reason of their own; acts all held for one reason (a suspended App) are one row, "Every change". Collaborators: face, login, `you` on the account this page acts as, `bot` tag, the role as a select where you may administer an organisation's repository (a word otherwise, and an organisation's own role as GitHub names it), a `⋯` with Open on GitHub and Remove; **Invite** on the head line. A person's repository has no roles (GitHub gives every collaborator write access and takes no `permission` there): no select, no Role in the Invite dialog, and its owner reads "Owner" with no Remove. Your own role change and your own removal ask first. An archived repository holds Invite, the roles, Remove and Cancel with the archive's reason (GitHub adds and removes no one there). Invitations when there are any: face, invitee, role · by inviter · age or expired (only what GitHub gave), **Cancel**. Both heads one height, so their hairlines meet. | People loading: two skeleton rows. `readable: false`: GitHub's sentence as one line, no count, no controls; You still reads. A list GitHub cut short says so under it (`message`). A failed read: `ErrorState` with Try again. No collaborators: one line. Refresh re-reads with the rows kept up. |
| Settings | `SettingsColumn` (centred, max-w-3xl) under one save bar (D8): General (name, default branch, description, homepage, topics, template), Features (issues, wiki, projects, discussions), Pull requests and Commits only when GitHub stated those settings; reasons behind each ⓘ, no helper text. One `SettingForm` sends only the changed fields (`settingsChanges`). A rename lands on the new address (`router.replace`). The danger zone last: Archive or Unarchive, Make public or private, Delete, each one sentence, held with the reason in the sentence's place where it may not be taken (`repoActReasons`, shared with the identity line's `⋯`): visibility on an archived repository or a fork, Delete in a session Just Hub opened. | A refused save keeps the draft and shows GitHub's words. The form stays mounted once opened, so an edit is kept (and the bar stays up) while another view is open, and the Settings view carries an *Unsaved* dot until it is saved or discarded. Without the right, or archived, every value is read in place, disabled, with the reason as the form's note. At 390 the save bar stands over the foot of the screen and nothing scrolls sideways. |

Every time on the page is in one unit ("5m ago", `ago` on a minute's clock), its full date on hover.
GitHub's own pages open in the same tab with no arrow out; only a README's own links, drawn by the
shared `Markdown`, open a new one.

The dialogs: **Merge** offers the methods in `mergeMethods` and sends the head `sha` the page showed
(GitHub refuses if it moved; its sentence is shown in the dialog). **Run** has a branch select and the
inputs by type: a switch for a boolean, a select for a choice, a box for the rest, required ones
marked and holding **Run** until filled. Archive says it makes the repository read-only and deletes
nothing. Make public says the code and whole history become visible and anyone can fork it. Make
private says others' stars and watchers go and public forks may be detached. Delete names the
repository, says it cannot be undone from here, and asks for `<owner>/<name>`, sent as `X-Confirm`;
done, the page goes to `/github?account=<connection>`.

## What gates which control

A control that changes something is drawn only where the operation exists, and is disabled with the
reason where it may not be used (`AbilityButton`, `Blocked`, `useActReason`). The reason is the first
of: the dashboard account's own rights (`service.control` for any change, `destructive` too for the
destructive ones), then the repository's ability with GitHub's reason (`can.reasons`). The backend
checks all of it again.

| Ability | Controls |
| --- | --- |
| `administer` | Settings form; Archive/Unarchive; visibility (plus `destructive`; never on an archived repository or a fork); collaborator roles (an organisation's repository only), **Invite**, remove and cancel an invitation (removing plus `destructive`; none of them on an archived repository) |
| `delete` | Delete (plus `destructive`; not in a session Just Hub opened, which the route refuses) |
| `push` | **New branch**; delete a branch (plus `destructive`; the default branch never) |
| `merge` | **Merge** (also held for a draft, a conflict, or no allowed method) |
| `pulls` | **Close** / **Reopen** a pull request |
| `createIssues` | **New issue**, **Edit** an issue (GitHub decides an author's own edit) |
| `issues` | Labels in the issue form; **Close** / **Reopen** an issue |
| `actions` | **Run**, **Re-run**, **Cancel** |

An archived repository's settings, visibility and people are read-only until it is unarchived; only
Unarchive and Delete are offered. The reasons the abilities do not carry (archived, a fork's
visibility, a Just Hub session's delete, the people of an archived repository) are worked out in
`repo/model.ts` (`repoActReasons`, `peopleReason`) in the backend's or GitHub's own words.

## Specs

- `frontend/src/components/github/repo/model.test.js` (`bun test`): the views and their old
  addresses, the settings diff (only changed, only stated), name, topic and branch rules, the run word
  and its verbs, a workflow's state, reasons, the grant in words, what you may do in one sentence and
  what is held (`accessSummary`), the danger acts' and the people's reasons (`repoActReasons`,
  `peopleReason`), a collaborator's role and an invitation's line, the failure kinds.
- `frontend/src/components/github/repo/readme-model.test.js` (`bun test`): a README's relative
  pictures and links made whole against its own folder and branch, absolute addresses, fragments and
  paths that climb out of the repository left alone; bytes per language as shares; each workflow's
  newest run on the default branch (`overviewChecks`); the checkouts before a few worktrees, the rest
  counted (`overviewCheckouts`).
- `frontend/tests/browser/github-repo.spec.ts` with `github-repo-fixture.ts` (every route of the
  views through `mockGitHub`'s `handle`, writes recorded in `calls`): the frame (no rail, no walk, the
  views, the strip on the gutter, old addresses, a view's place dropped on leaving, the line's facts,
  nothing sideways on a phone, the account found or missing); the Overview's sections, its links into
  the views, holding still while its reads land at 1440 and 390, and its one-line states; Commits'
  branches beside the history, a branch picked in the address, create and delete with the default
  refused, and its phone panes; Actions' workflows beside their runs, the pick in the address,
  dispatch only for a dispatchable workflow with its inputs, re-run and cancel, unreadable workflows,
  and its phone panes; Access for an admin (one line, people, invitations, remove, cancel, invite), a
  read-only role (held acts with reasons, unreadable people), the archived repository without the
  administration grant, an archived one an admin runs (people held, one row of the reason), a
  reading dashboard account, one without `destructive`, a person's own repository (no roles, the
  owner kept), your own role change asking first, a held reason opened by a press, a list GitHub cut
  short, the two heads' hairlines meeting, and a phone;
  Pull requests and Issues as a list beside one read, the merge sending the sha shown, an address to a
  closed request, issues by state and label, a new issue, the list's kept width, a phone's one pane,
  issues switched off; reasons on held controls; a settings save sending only what changed, a
  refused save keeping the edit with GitHub's words and marking only its section, an edit kept and
  the Settings view marked while another view is open, the save bar on a phone, a rename landing on
  the new address and saying the checkouts here still fetch from the old one, visibility's
  confirmation and its hold on an
  archived repository and a fork, Delete held in a Just Hub session, the typed delete sending
  `X-Confirm` and returning to the list; every list row one height in whole pixels.
- `frontend/tests/browser/design-system.spec.ts` lists `/github/northwind/api?account=1` among the
  item pages and the identity lines, its Access (an admin's and a read-only role's) and Settings
  views among the item pages, and its Commits, Pull requests, Issues and Actions views among the
  pages held to the window.
