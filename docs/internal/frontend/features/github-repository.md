# One GitHub repository's page

`/github/<owner>/<name>?account=<connection>&tab=<view>`: one repository on GitHub, read and changed
through one connected GitHub account. Since 0.9.22 it is the repository alone, held to the shape a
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
`settings.tsx`, `shared.tsx` (the repository context, gated buttons, paging), `side-column.ts`
(the Commits', the Actions' and the lists' side column, measured against its row), `model.ts` (the
pure logic, unit-tested in `model.test.js`), `live-reread.ts` (the runs' re-read timer, in
`live-reread.test.js`) and `readme-model.ts` (the README's addresses, the language shares and the
Overview's picks, in `readme-model.test.js`).

## The frame

- **The repository header.** `DetailWorkspace` names the page "Repository". The keyed body
  registers its refresh through `useDetailRefresh`. Refresh reads the repository
  and increments the context's `round`, which each view's lists follow. The back link to
  `/github?account=<connection>` and the shortcuts' `?` sit above the identity line.
  On a short touch screen the back arrow moves beside the name.
- **One frame.** `DetailFrame` and `DetailHead` come from `components/detail-frame.tsx`.
  The header and views share a centred frame up to 1640px wide. From `xl` with 1024px of inner width the
  176px list of views sits beside the active panel with a 24px gap. Below that width a picker
  sits above the panel. **Focus** switches to the picker and gives the tool the full sheet
  without remounting it. **Exit focus** returns to the layout that fits the available space.
- **The active panel.** Overview, Access and Settings use `READING_SCROLL` for the scroll area
  and `READING` for its contents. The outside gutter keeps the whole 44 px touch target
  of a switch near the edge inside the scrolling panel. Commits, Pull
  requests, Issues and Actions fill the remaining height (`REPO_WORKBENCH` in `model.ts`).
  Their last grid row reserves the measured stack, including any pending settings draft.
  The pane switcher sits at the foot of that row. On a short screen scroll the identity away
  to give the list and its last action room above Save.
  At 696px of tool width (`@split/tool`) there is room for the 336px Issues list beside
  a 360px detail pane. Below that width only one pane is shown, so opening
  Pull requests or Issues without a selection shows the list. See the
  [workbench recipe](../recipes/workbench.md#embedded-workbenches).
- **The views in the address.** `?tab=` names the view; a bare address opens on the one last left
  when the reader arrives, and that view is written into it (replaced), so the step Back to it later
  is that view's. A bare address met again after moving about is the Overview's own, so Back to it
  from a view the Overview opened shows the Overview, and the Overview becomes the view remembered,
  so a reload of it stays there. An address naming a place but no view (`?pull=42`) opens the view
  the place is in, written in the same way (`repoTabShown`). A `?tab=` naming no view opens the
  Overview. `?tab=branches` lands on Commits and `?tab=collaborators` on Access, the views
  that hold them since 0.9.22 (`REPO_TAB_MOVED`, `repoTabOf`). On a phone, `?tab=branches` keeps
  the branch list open through reload and Back. The remembered view is Commits. Switching the
  two panes replaces the address and keeps the selected branch. Picking a different branch
  opens its history in one pushed entry, so Back returns to the list. A view keeps its own place beside it
  (`?pull=`, `?issue=`, `?branch=`, `?workflow=`, and a list's `?state=` and `?label=`,
  `REPO_VIEW_PARAMS`), which the page drops when the reader moves to another view; a press on another
  view's thing (a pull request on the Overview) goes through the context's `openView`, pushed so Back
  returns. Settings stays mounted across those views. A dashboard link or Search that
  leaves the page asks about unsaved settings through the [page guard](../components/forms.md).
- **Branch protection.** Closing the rules returns focus to the shield on the same branch.
  On a phone the Branches pane stays in place with the same branch selected.
- **The account.** `?account=` names the connection. Without it the page reads `/github/connections`
  and the active connections' lists one at a time, and uses the first that lists the repository. None
  does: `MissingThing` "… is not reachable" with **Back to GitHub**.
- **The read.** The repository (`GitHubRepositoryDetail`) is read once and again after every change,
  never on a timer. Each view reads its own lists when it opens. Refresh reads them again with what
  they show kept up until the new answer lands (`useReadAgain` in `shared.tsx`), never their ghosts
  drawn again.
- **No list of other repositories.** Until 0.9.22 the other repositories stood beside the page
  from `xl`, with Alt+↑ and Alt+↓ walking them. The operator took the rail away on 11 Dec 2026, as on a container's page:
  the list is one press back.
- **Failure states** (`RepoUnavailable`): `github_not_found` or `github_connection` →
  `MissingThing` with the way back; `github_reconnect` → a **Reconnect** link to the list page, which
  owns signing in; `github_rate_limited` → when the limit lifts (from `Retry-After`) and **Try
  again**; anything else → `ErrorState`.
- **Loading.** The loading and loaded lines share the owner, repository name, command dimensions
  and menu space. Issues reserve three figures before the count arrives. `PageViewsWaiting` inside `data-slot="github-repo-waiting"` reserves the
  same list or picker space as the loaded page so the content starts in the same place.

## The identity line

`data-slot="github-repo-identity"`, labelled "About <owner>/<name>". The owner's `ForgeFace`, the name
(with the owner before it from `sm`) and the facts. On phones the owner leads the facts
so equally named repositories can be told apart. The archived state appears in warning ink
before the visibility (private and internal in the primary ink), the repository it was
forked from (desk only), the role when below admin, and when it was last pushed to, in one unit
(desk only). Its language, stars and default branch are the Overview's About.

The command is **Clone** (opens `CloneToServerDialog` from `components/github/clone-dialog.tsx`), or
**Open** in Local Git when `localCheckoutsOf` finds a checkout of it in `/git/` (matched by remote).
Until `/git/` has answered its place is held (`data-waiting="command"`), so Clone is never offered
for a repository that is already here; a `/git/` that failed leaves Clone.
The `⋯` (`VerbMenu`): Open on GitHub, Clone to server, Copy clone URL, Archive or Unarchive, Make
public or private, Delete. A verb its ability holds back stays in the menu `aria-disabled` with the
reason in its tooltip (`VerbSpec.reason`).

## The views

| View | What it draws | States |
| --- | --- | --- |
| Overview | At 48rem of reading width (`@3xl/reading`), the main column sits beside an 18rem side column (`RepoAbout`). A narrower panel starts with **Recent commits** and their checks, then **About**, **On this server**, **Languages** when available, **Pull requests** and the **README**. Main: **Recent commits** (5 on the default branch, `GET …/commits?sha=<default>&page=1`; face, subject linked to GitHub in the same tab, author · time, how the commit's checks stand, verified mark, short sha; **All commits** → Commits), **Pull requests** (the open ones, `GET …/pulls?state=open&page=1`, up to 5 `ChoiceRow`s without arrows opening `?tab=pulls&pull=<n>`, the count in the head, **All pulls** → Pull requests), the **README** headed by its file name (`Markdown` with `sameTab` and `readmeAddresses` as its `resolve`: the renderer makes a relative picture GitHub's `raw` address and a relative link GitHub's `blob` page as it reads them, in Markdown and in the HTML a README is laid out in, so code is whatever it draws as code and no second reading of the text can disagree with it; `GET …/readme`). A commit's checks: the latest run of each workflow at that commit (`GET …/actions/runs?branch=<default>&page=1`, `commitChecks`) said as the worst of them, a `Status` dot and word that opens that workflow in Actions (`?tab=actions&workflow=<id>`), each workflow's word in its tooltip; a commit without runs says nothing. Side: **About** (description, homepage, topics, then a `DetailList` of only the facts with a value: branch, language, stars, forks, open issues, template, fork of, created, pushed), **On this server** (one row: a checkout before a worktree, its folder → Local Git, branch, "N changes" in the warning ink; "N checkouts" in the head when there are more, `overviewCheckout`), **Languages** (only for a repository GitHub gave a language: `LanguageBar` and up to three names and shares in `LanguageList`). Below 16rem each language and its share get a row, with the remaining count beside the first. No picture, no frames, no tiles; what you may do is the Access view's. | It holds still while read with any repository's numbers. In a single column, the repository facts appear after the first commit result or error so a shorter list cannot move them. The side column is one height in every state: About is the repository's own facts, the checkout one row (a ghost while `/git/` is read), Languages one box (a ghost, the bar and names, the named language alone if GitHub lists none after all, or its failure). The main column is drawn top down: Pull requests stand once the commits have their final shape, the README once the pull requests have theirs, so nothing drawn moves; every read starts at once. Ghosts: 5 commit rows at the row's pitch, 2 pull rows, a 16rem README floor. Each failure is one line with Try again (`OverviewFailed`, the words giving way before the button), Local Git's too ("Local Git did not hand over the checkouts."). No README, an empty one, and one too long (with a link to it **on GitHub**) are one line each. No open pull requests is one line, and the section stays. No checkout: "No checkout yet." and **Clone** (not for an account without `service.control`). Refresh reads every section again with its rows kept up. |
| Commits | Workbench: the branches as a side column (`ResizeHandle`, width kept, giving way on a narrow desk so the history keeps 360px: `useSideColumn`, `listSideWidth`) beside the picked branch's history. Branches: the default first (the backend's first page carries it past a hundred branches; `branchRows` keeps each once), `default` mark, shield opening protection and rulesets beside the branch at a desk and on a full screen on a phone (`GET …/branches/protection`, read when opened, with a reason for any part GitHub withholds), head sha faint where the column is wide; the picked one the accent fill; **New branch** (name, from a branch: the picked one by default; the new one is picked, the keyboard on its row; the name held to the backend's rules before **Create** by `branchProblem`, and GitHub's refusal shown until the name is edited; held in a repository with no commits yet); per row `⋯`: Copy name, Open on GitHub, Delete (ordinary confirm; held for the default branch, a protected one ("Delete it on GitHub if its rules allow that": GitHub refuses it unless its protection allows deletions, which only an admin may read), and without `push`/`destructive`; deleting the picked branch picks the default with the keyboard on its row). 100 a page, the count `100+` while GitHub has more, **Show more**. Commits: `?branch=` (pushed; the default without it, so picking the default drops it), each commit's first line (whole message on hover), author (`ForgeFace` with a login), time in one unit, verified mark, short sha that copies. Below 20rem of tool width the subject can take two lines, the avatar drops away and the verified mark and Copy move below the author. The row links to the commit on GitHub; **Show older**; `⋯` Open on GitHub for the branch's history. Below 696px the active pane sits over a `PaneBar` (Branches · Commits), Branches first for `?tab=branches`. | Each pane: skeleton rows at the row's height, `ErrorState` with retry, one line when empty; a read again (Refresh, after a delete) that fails keeps the rows under a `Stale` strip ("Not updating", last reading of the branches or the commits, Try again). A `?branch=` GitHub does not know (deleted, mistyped), on the first read or a read again: "No branch <name>." with **Show <default>**, no Try again and no kept rows. |
| Pull requests | Workbench held to the window: the list (Segments Open, Closed, Merged, All, kept in `?state=`, replaced, the default left out; rows of one height: state mark, number and title, author and head → base, updated, draft; labels once the list is widened, the second line a label's height so a label or a draft tag moves no words; ↑, ↓, Home and End walk the rows), resizable and kept, giving way on a narrow desk so the request read keeps 360px (`useSideColumn`), beside the request read (`?pull=<n>`, pushed; when both panes fit and the address has no selection, the first row is read without writing it). The detail's head: state, number and title, **Merge** (held with the reason for a draft, a conflict, no method or the ability), **Close** or **Reopen**, `⋯` (Open on GitHub in the same tab, Copy link); under it the wrapping facts (who wants which branch where, +/−, files, commits, whether it merges, updated, labels), the body as `Markdown` with its links in the same tab (`sameTab`), **Checks** and **Reviews** as sections when they have rows. While GitHub has not worked out whether it merges, the request is read again every 3 s, five times at most. Starting a merge, close or reopen on the first row writes its number into the address (replaced) before the operation, so refreshing the list cannot move the pane to another request. A phone shows one pane: a row opens the request with a back arrow, which takes the keyboard and gives it back to the row; the arrow is the browser's Back only when the list is the step under it. Close/Reopen go in the `⋯`. | The list's own rows at their pitch, `EmptyNote`, `ErrorState`; a page more that fails says so under the rows, its Try again reading that page. Refresh keeps the rows drawn while it reads them, and a read again that fails keeps them under a `Stale` strip ("Not updating", last reading of the pull requests, Try again; `usePages`' `keepRows`). On a desk, while the list is read, the reading pane's head strip and `LoadingRows` stand where the first row will be read; with nothing listed, the strip alone. The detail's head at its height with a bar for the title, `LoadingRows`, `ErrorState`; a number GitHub does not have fails in the reading pane alone, with no bar for a title. |
| Issues | The same workbench: Segments Open, Closed, All, a label select (`?state=` and `?label=`; the labels read again with the page's refresh, the ones read kept until the answer lands), **New** (title, description, labels and **Create issue**, followed by a fresh read of the Issues count); rows with state mark, number and title, author, updated, comments (labels once widened). The detail (`?issue=<n>`): state, number and title, **Edit**, **Close** (as completed or not planned) or **Reopen**, `⋯`; facts (opened by, updated, labels) and the body, its links in the same tab. An act on the first row read keeps it, as for Pull requests. A phone: one pane, Edit in the `⋯`. | Issues switched off: `MissingThing`; **Settings**, and the sentence sending there, only for someone who may administer. Loading, empty and failed as Pull requests. |
| Actions | Workbench: workflows beside their runs. The side lists All workflows, then each workflow (name, its file in mono, a state word only when it is not active); it resizes and keeps its width, giving way on a narrow desk so the runs keep 360px (`useSideColumn`), and the picked one is in `?workflow=`. Refresh reads the workflows again with the list kept up (`useReadAgain`). The runs head names the workflow, with **Run** (inputs in a dialog) only where `dispatch.available`; otherwise a switched-off workflow's state word ("Disabled") or "Runs on its triggers", with GitHub's reason in a tooltip (`workflowNoRun`); and a `⋯` with Open on GitHub. Runs are one height each: state dot and word from `runState` in a fixed column, the title, the workflow when All, branch, event, actor and time. Both lines of the run form one link to GitHub in the same tab. When the runs pane is narrower than 20rem, the status moves above the link and the action keeps its own column. The loading rows follow the same arrangement. The title names the link. The second line supplies its accessible description, so a change in the time shown keeps the link name stable. The link has room for a full touch target in the first row and stays separate from the verbs. Verbs show on hover and are always drawn on touch: **Re-run** (all, or failed jobs, for a failed run; held while its request is out) once finished and **Cancel** (confirmed) while queued or running. While a run is live and the list shows its first page only, it is read again 15 s after each answer: one timer, never over a read still out, waiting while the tab is hidden (`armReread`). After Run, Re-run or Cancel it is read three more times 5 s apart, a live run beside it or not, as GitHub makes a started run a moment later. Below 696px a `PaneBar` switches between Workflows and Runs. | Workflows unreadable: GitHub's sentence in one line, with All workflows' runs still beside it. No runs: "No runs yet." A re-read or Refresh of the runs that fails keeps the rows under a `Stale` strip ("Not updating", last reading of the runs, Try again), and a live run's re-read is asked again 15 to 30 s on (`waitAfterFailure`, or GitHub's own wait). A `?workflow=` the list does not hold: "No workflow <id>." with **All workflows**. No workflows at all: "No workflows." alone, no panes and no bar. |
| Access | At 48rem of reading width (`@3xl/reading`), **You** sits beside **Collaborators** and **Invitations**. Below that width the sections stack. You: the role as the head's count; one sentence of what you may do (`accessSummary`: "You can do everything here.", the allowed acts joined, "You can unarchive it and delete it." on an archived repository, or "You can only read here."); the installation's selection and the App's grant in words with **Change what the App reaches on GitHub** (same tab); then only the held acts as rows of one height, each with its reason (truncated, the whole of it behind the row's ⓘ, which a press, a tap or the keyboard opens). The dashboard account's rights first: no `service.control` is one row "Every change"; no `destructive` is one row of what GitHub would allow that needs it (deleting the repository or a branch, its visibility, removing people). The acts an archive holds are one row, "Everything else", after any held for a reason of their own; acts all held for one reason (a suspended App) are one row, "Every change"; either is the last row. In a session Just Hub opened, deleting the repository is a held row with the danger zone's reason (`useHubSession`, asked as the page opens, beside the repository, so it is known before Access, the danger zone or `⋯` is first drawn), not in the sentence. Collaborators: face, login, `you` on the account this page acts as, `bot` tag, the role as a select where you may administer an organisation's repository (a word otherwise, and an organisation's own role as GitHub names it), a `⋯` with Open on GitHub and Remove; **Invite** on the head line. A person's repository has no roles (GitHub gives every collaborator write access and takes no `permission` there): no select, no Role in the Invite dialog, and its owner reads "Owner" with no Remove. Your own role change and your own removal ask first. An archived repository holds Invite, the roles, Remove and Cancel with the archive's reason (GitHub adds and removes no one there). Invitations when there are any: face, invitee, role · by inviter · age or expired (only what GitHub gave), **Cancel**. Both headings share one height. | People loading: two skeleton rows. `readable: false`: GitHub's sentence as one line, no count, no controls; You still reads. A list GitHub cut short says so under it (`message`). A failed read: `ErrorState` with Try again. No collaborators: one line. Refresh re-reads with the rows kept up. |
| Settings | `SettingsColumn` (centred in the panel, up to 48rem) under one save bar (D8): General (name, default branch, description, homepage, topics, template), Features (issues, wiki, projects, discussions), Pull requests and Commits only when GitHub stated those settings; reasons behind each ⓘ, no helper text. One `SettingForm` sends only the changed fields (`settingsChanges`). A rename lands on the new address (`router.replace`) and first points this server's checkouts of it at the new name (`moveCheckouts`): one `POST /git/remote/update` (Local Git's audited remote change, `service.control` as the save) per repository, a worktree going with its main checkout, each `origin` keeping its form and changing only owner and name (`renamedRemote`, `checkoutMoves` in `lib/github.ts`), so the new address lists them again. Each is sent with the address Local Git listed (`from`), and the backend changes the remote only while the repository is still set to exactly that one (`gitx.SetRemoteURL`): one changed since, or listed through the account's `url.<base>.insteadOf` (which `git remote get-url` applies), is left, so the account's rewrite never becomes the repository's own. A remote Local Git lists with its user part scrubbed (`scheme://***@…`, an `ssh://git@` remote too) is not written back, as that would drop what it hid. The page follows the rename once the checkouts have moved, only if it is still open, and onto the view shown by then. The *Saved* toast says how many now fetch from the new name and names by folder any still fetching from the old one (`checkoutsMovedWords`). The danger zone last: Archive or Unarchive, Make public or private, Delete, each one sentence, held with the reason in the sentence's place where it may not be taken (`repoActReasons`, shared with the identity line's `⋯`): visibility on an archived repository or a fork, Delete in a session Just Hub opened. | A refused save keeps the draft, toasts GitHub's words (above the save bar, as every toast stands above the bottom stack, so Save is pressed again without dismissing it), and marks only the sections holding a change it sent (an edit made after it waits as unsaved). The form stays mounted once opened, so an edit is kept (and the bar stays up) while another view is open, and the Settings view carries an *Unsaved* dot until it is saved or discarded. Without the right, or archived (`archivedReason`, Access's sentence), every value is read in place, disabled, with the reason as the form's note. At 390 the save bar stands over the foot of the screen and nothing scrolls sideways. |

Role changes and removals wait for the connected account's current login. While it is unknown,
any collaborator could be the account in use, whose own role change must ask first. On Access,
**Refresh** reads both the collaborators and `/github/connections` again, so a failed account
lookup can recover without leaving the page.

Every time on the page is in one unit ("5m ago", `ago` on a minute's clock), its full date on hover.
GitHub's own pages open in the same tab with no arrow out, and so do a README's own links and the
links in a request's or an issue's body (`Markdown`'s `sameTab`).

Issues and pulls use `RepoDetailHead` and `RepoDetailSummary`. Below 28rem of detail width, the
number and title have two lines above the row of state and actions. The summary keeps author,
time, wrapping labels and Markdown together. Branches, checks, reviews, permissions and actions
belong to the appropriate view. Opening an issue's **Close** menu or editing the first issue
pins its number before a refresh can remove the row. **Invite** names the owner, repository
and access being granted, including Write for personal repositories.

**Merge** shows the account, repository, branches and full commit. It offers only the methods
in `mergeMethods` and submits the `repository`, `base` and head `sha` from the request the dialog
opened on. `repositoryMergeTarget` checks the base repository against the page and validates the
branch and commit. A fresh read that changes the target or rules out the method disables Merge.
If the server reports `pull_request_changed` after polling stops, the dialog keeps the reviewed
target, disables confirmation and refreshes the detail for a new review. Other refusals remain
in the dialog. **Run** has a branch select and
the inputs by type: a switch for a boolean (its default read in any case, `True` as `true`), a select
for a choice, a box for the rest, required ones marked and holding **Run** until filled (unless the
file gives a default), and a number (in decimal, as the backend's `ParseFloat` reads one) and a
choice checked before it (`dispatchStart`, `dispatchInputProblem`, rule for rule the backend's
`checkInputs`). Inputs left blank are not sent, so the workflow's defaults apply (the backend refuses
an empty number), and a number goes without the spaces around it. Archive says it makes
the repository read-only and deletes nothing. Make public says the code and whole history become
visible and anyone can fork it. Make private says others' stars and watchers go and public forks may
be detached. Delete names the repository, says it cannot be undone from here, and asks for
`<owner>/<name>`, sent as `X-Confirm`; done, the page goes to `/github?account=<connection>`.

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
| `push` | **New branch**; delete a branch (plus `destructive`; never the default branch or a protected one) |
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
  addresses, a bare address on arrival and after moving about, a place with no view
  (`repoTabShown`), the settings diff (only changed, only stated), name, topic and branch rules
  (held to the backend's), the run word and its verbs, a workflow's state and why it cannot be run, a
  dispatch input's start and check (numbers, choices, a required one with a default) and the blanks
  left out, the branches in order and each once, a count with more to read, reasons, the grant in words,
  what you may do in one sentence and what is held (`accessSummary`, and every role × grant ×
  suspended × archived × issues × dashboard right × Just Hub session read as one sentence offering
  exactly what is allowed and not held, with no row twice, a folded row last and nothing unsaid), the
  danger acts' and the
  people's reasons (`repoActReasons`, `peopleReason`), a collaborator's role and an invitation's line,
  what a rename did to the checkouts here in words (`checkoutsMovedWords`), the failure kinds.
- `frontend/src/lib/github.test.js` (`bun test`): a remote matched to a repository, and rewritten
  for a renamed one in every form GitHub remotes take (`renamedRemote`), one change per repository
  with its worktrees, each from the address listed, and a scrubbed remote left alone
  (`checkoutMoves`). `src/lib/git-repos.test.js`: a remote with a `%` that starts no escape is read
  as written rather than thrown at the page (`parseRemote`).
- `frontend/src/components/github/repo/live-reread.test.js` (`bun test`): the runs' re-read fires once
  after its delay, waits while the tab is hidden and reads once on return, and leaves no timer or
  listener once disarmed.
- `frontend/src/components/github/repo/readme-model.test.js` (`bun test`): a README read through
  the renderer with `readmeAddresses`, its relative pictures and links made whole against its own
  folder and branch, side by side, as a badge (drawn as its picture, `raw`, under a link or an
  address) and in its HTML (`<img src>`, `<a href>`, `<video src>`); code is what the renderer
  draws as code, in fences, spans across lines, quotes, lists and tables, a fence or a table inside a
  quote too; a name written escaped is escaped once, one pair of parentheses in an address, absolute
  addresses kept, fragments, other schemes and paths that climb out of the repository (an escaped
  `..` too) left as words; bytes per language as shares; a commit's
  checks as each workflow's latest run there and the worst of them (`commitChecks`); the one
  checkout named and the rest counted (`overviewCheckout`).
- `frontend/src/components/markdown.test.js` (`bun test`): `Markdown`'s links (written, in angle
  brackets, bare, an HTML anchor), references, mentions and a picture left as its link (in a line and
  alone) open a new tab by default and this tab with `sameTab`.
- `frontend/tests/browser/github-repo.spec.ts` with `github-repo-fixture.ts` (every route of the
  views through `mockGitHub`'s `handle`, writes recorded in `calls`): the frame (no list of other
  repositories, no walk, local views aligned with the header, a draft preserved through Focus,
  old addresses, an unknown view, a view's place dropped on leaving,
  Back to the Overview and Forward again, a bare address's view written in so Back returns to it, a
  reload after Back staying on the Overview, a request named with no view, a view reached by a link
  remembered with no history write after it lands, the line's facts, nothing
  sideways on a phone, the account found or missing), recent commits and their checks before
  About on phones, the README's links in this tab, its
  links into the views, holding still while its reads land at 1440 and 390, and at 390, 820 and 1440
  with every read let go in four orders and with no runs, languages, README, commits, pull requests
  or checkout, and with many; the line's command held until Local Git answers, Local Git's failure
  with Try again, Refresh keeping the rows up, and its one-line states; Commits' branches beside the
  history, a branch picked in the address, one GitHub does not know, create and delete with the
  default and a protected branch held, deleting the picked branch, New branch's name rules, refusal
  and landing, the count with more and an empty repository, a Refresh that fails keeping both
  panes' rows as the last reading and one that finds the picked branch deleted saying so, branches
  kept wide giving way at 820
  and coming back at 1280 and 1440, and its phone panes; Actions' workflows beside their runs, the
  pick in the address, a switched-off workflow, one not listed and none at all, workflows kept wide
  giving way at 820, Refresh keeping the workflows up, dispatch only for a dispatchable workflow
  with its inputs (a number checked and sent without spaces, blanks not sent), re-run (pressed twice,
  asked once) and cancel, a late page of another workflow's runs, the live re-read on a held clock
  (one timer, never over a slow read, a hidden tab, stopping when nothing is live and on leaving; each
  answer drawn before the clock moves), the reads after a run is started and after Cancel beside a
  live run, a re-read that fails keeping the runs as the last reading and read again by the
  backoff, unreadable workflows, and its phone panes;
  Access for an admin (one line, people, invitations, remove, cancel, invite), a
  read-only role (held acts with reasons, unreadable people), the archived repository without the
  administration grant, an archived one an admin runs (people held, one row of the reason), a
  reading dashboard account, one without `destructive`, a person's own repository (no roles, the
  owner kept), a connection refresh with role changes held, Refresh after a failed account lookup,
  your own role change asking first, a held reason opened by a press, a list GitHub cut short,
  the two headings aligned, and a phone;
  Pull requests and Issues as a list beside one read, the merge sending the repository, base and
  sha shown, a change of base at the same commit after polling stops, an address to a
  closed request, the state and label in the address, labels in a request's facts and its body's
  links in the same tab, a number GitHub does not have, a merge GitHub has not worked out asked again,
  issues by state and label, an act on the first row keeping it, the labels read again with the page
  and the labels, the issue and the request kept while they are, the lists' rows kept through a
  Refresh and as the last reading when it fails, a held New at the head's edge,
  a new issue (and the repository read again), the list's kept width and its giving way at 820, the
  Issues head at the least width, rows' words at one place, a page more that fails, the reading pane
  holding still while the list is read, Back after rows pressed on a desk, the keyboard along the rows
  and across a phone's panes, browser Back restoring focus to the issue row on a phone, issues
  switched off (with Settings only for an
  admin); reasons on held controls; a settings save sending only what changed, a refused save keeping
  the edit with GitHub's words and marking only its section (a later edit unsaved, not refused), an
  edit kept and the Settings view marked while another view is open, the save bar on a phone,
  **Show older** above a pending save after rotation (`phone-actions.spec.ts`), a
  rename landing on the new address with its checkout pointed there (the fixture's `remotes`
  records each `/git/remote/update` with its `from`, and the page lists the checkout again), each
  repository once with its worktree and the scrubbed and refused ones named, a reader who left while
  the checkouts moved not brought back, the view shown by then kept, the shell staying still when
  the browser tries to centre Save, a refused save's toast standing above Save at 1440 and 390 with
  Save pressed again and sliding down with the bar when it goes,
  and on a phone above its home indicator,
  visibility's confirmation and its hold on an archived repository and a fork, the archived form's note, Delete held in a Just Hub session
  and said so in Access, from Access's first drawing, the typed delete sending
  `X-Confirm` and returning to the list; every list row one height in whole pixels.
- `frontend/tests/browser/design-system.spec.ts` lists `/github/northwind/api?account=1` with its
  Commits, Actions, Access (an admin's and a read-only role's) and Settings views among the item
  pages, the repository among the identity lines, and its Commits, Pull requests, Issues and Actions
  views among the pages held to the window.
