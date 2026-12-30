# Features: GitHub

The GitHub page and its callback: what each is responsible for, then, under **Implementation**, the
files that own it and the specs that check it. A repository's own page (`/github/[owner]/[repo]`)
is described by the lane that owns it, in its own section of this file.

## Local Git and GitHub

Two pages under the rail's Workspace group, side by side since 0.9.1:

| | **Local Git** (`/git`, `GitBranch`) | **GitHub** (`/github`, `GitHubMark`) |
| --- | --- | --- |
| What it lists | The checkouts on this server, under the git roots | The repositories a connected GitHub account reaches |
| Who answers | This server's own git, as each checkout's owner | GitHub's API, as the person who connected the account |
| Its GitHub sign-in | `gh` for the host account that owns a checkout (`GitHubAccountControl`), used by push and pull | A connection of this dashboard account, through the dashboard's repository App |
| Needs the other | No | No |

The route `/git` did not move; only its name did ("Git" became "Local Git" in the rail, the tab and
its `h1`). `github` is a section key of its own (`lib/sidebar-sections.ts`), in the "Work on the
server" purpose beside `git`, so an account that hid Git before 0.9.1 still sees GitHub until it
hides it. Command search finds both by "git" and "github" (the pages' addresses are keywords).

What joins them: a clone from GitHub lands in Local Git, and a GitHub card carries a mark when a
checkout of it is on this server — matched by the checkout's remote (`githubRemoteKey`,
`localCheckoutsOf` in `lib/github.ts`), never by folder name.

## `/github`

A reading page drawn as GitHub draws a person's own home, because that is the picture of it the
reader already has. It opens on its identity line in every state: the GitHub mark, "GitHub", and
facts. Connected, the facts are `@login · 9 repositories · 4 private · 1 archived` (`accountFacts`,
from `repositoryCounts`), a warning "Sign-in ended" first when the account's sign-in is over; with
several connections the login is the account picker (a menu of every connection with its state,
written to `?account=` with the view the page is on, `viewHref`; the default is the first active
one, `pickConnection`). Under a finger the picker anchors the menu outside its 44px touch
target so lifting the finger cannot select the first account. The command is
**New** (a repository; `service.control`), its icon alone on a phone. `⋯` holds Connect another
account, Sign in with a code, Refresh, Install on another account, App settings (administrator),
Disconnect @login (ordinary confirmation) and Remove GitHub setup (administrator, ordinary
confirmation; `s.destructive` on the server), as words without glyphs (**Menus are words**). `?`
ends the line.

Under the line, the one thing the state needs:

| State | What the page draws |
| --- | --- |
| Loading | The identity line's loading form and the Overview's shape (`HomeSkeleton` reserves the view controls, **Recently pushed** heading and four cards, calendar and account details); the route's Suspense fallback is the same (`GitHubListSkeleton`) |
| No App, administrator | `EmptyState` with the mark, one sentence and **Set up** (the setup dialog) |
| No App, anyone else | The same, saying an administrator sets it up once |
| No connection | `EmptyState` **Connect GitHub**; where this address is not a registered callback, the connect help in its place (below) |
| Sign-in ended (`expired`, `revoked`, or the list answering `github_reconnect`) | A warning `Notice` with GitHub's words and **Reconnect** |
| Connected | Any partial or truncated warning, then the four views |

### The views

The connected page has four views. `useDetailTab(HOME_TABS)` stores the choice in `?tab=`
and leaves the address bare for Overview. The view list sits beside the content and becomes
a picker when space is tight. Repositories shows the repository count.

**Overview** (`Overview` in `list-page.tsx`) puts the linked account's avatar and name on
the identity line. **Recently pushed** opens the view, followed by the contribution calendar.
From 72rem (`@6xl/github`), **Profile** and **App access** share a 16.5rem column beside
them. At smaller widths these sections follow the calendar, keeping the first repository in
place while profile data arrives.

- *The profile* (`home/profile.tsx`) shows the bio, followers, following and available company,
  location and website at every width. The website goes through `blogHref`, which adds a scheme
  and allows HTTP and HTTPS. **App access** lists the installations below the profile.
  Each installation shows the account's face, login, All or Selected (or Suspended), and
  **Change** (that installation's settings on GitHub). The list ends with **Install** and
  **Refresh access** (`POST …/connections/{id}/refresh`, then the list read again past the
  server's cache). Arriving with `?installed=1` refreshes every active connection once and takes
  the flag off the address.
- *Recently pushed* shows the four most recently pushed repositories, excluding archives
  (`recentRepositories`). **All repositories** opens the Repositories view.
- *The year* (`home/contributions.tsx`, the page's picture, D2): the number of contributions
  counting up, the longest and current streaks, and GitHub's calendar as an SVG, a week a column in
  five `--contribution-*` greens. It draws as many of the latest weeks as its width holds
  (`weeksThatFit`; the year on a desk, the last months on a phone, never a sideways scroll) at one
  height in every state. Under it, the day under the pointer, or the busiest day, and the key.
  Where GitHub did not share the calendar (`contributionsMessage`), its sentence stands in the
  calendar's box.
- *Your pull requests*, *Review requests* and *Assigned issues* (`InboxPreview`): each the first
  five open of one filter as rows, its section head counting GitHub's total and leading to the
  view. Nothing open is one quiet line.
- *Public activity* (`home/activity.tsx`): the last ten of `GET …/events` (public events only:
  the App asks for no account permission, so GitHub hands over nothing private). Each event fits on
  one line on a desk. It shows the event's mark in GitHub's colour (merged violet, opened green, closed red, a star
  amber), the sentence (`eventWords`) with its object linked to GitHub, the repository (here when
  the page lists it, else GitHub) and how long ago. On a phone the repository and the time take a
  second line under the sentence. Give each line 44px on touch. The event object and the
  repository are separate links. The links for the profile site and for changing each
  installation’s access have independent press boxes too. `github-ui.spec.ts` checks
  these targets at the default text size and the activity links at twice that size.

**Repositories**: the toolbar and every repository as a card.

- *The toolbar* (`ListToolbar`): the search, then Owner and Language selects (only when the list
  has more than one of either), the sort (`GITHUB_SORT_LABEL`), and a refresh that asks GitHub
  again (`?refresh=1`). All, Public and Private set visibility. **Archived** narrows any of
  them independently. The counts cover the whole account. An old session with Archived
  selected opens on all visibilities with that filter applied. The filters live in
  `useSessionState(GITHUB_LIST_FILTERS_KEY)` and go through `narrowRepositories`, so the way back
  from a repository's page finds the list as it was left.
- *The cards* (`home/repo-card.tsx`, `RepoCard`), one, two then three to a row
  (`REPO_CARD_GRID`), ordinarily `h-40`. When enlarged text leaves less than 16rem for
  the shelf, allow cards to grow and give the name its own line. Recent activity lets
  the repository and event links wrap too. The card shows the language's logo (`RepoMark`),
  the name (the link, `Open owner/name`) with Private or Internal, the owner's face and login with
  the kind tags (`rowTags`: Archived, Fork, Template, "Shared with you", and a role below
  maintain); the description in two lines, or the topics, or "No description"; and a floor of the
  language by its logo, stars, forks, open issues, the "On this server" mark when a checkout
  matched, and when it was pushed. The shared `OpenCard` uses the repository's account-specific
  link (`githubRepoHref(fullName, { account })`) as the primary keyboard target. The title supports
  native link actions. Pressing the card also opens it, except when selecting text or using its
  menu. Its `⋯` holds Open on GitHub, Clone to server…, Open in Local Git (when a checkout
  matched) and Copy clone URL. **Show more** adds thirty cards at a time and leaves the existing
  ones in place.
- No repositories: `EmptyState` "No repositories yet" with **New**. Nothing matches: one line and
  **Clear filters**. First read failed: `ErrorState`. Rate limit spent (`github_rate_limited`):
  "GitHub asks to wait", GitHub's sentence and the local time it lifts, from `Retry-After`
  (`listFailure`, `clockTime`).

**Pull requests** and **Issues** (`InboxView`): GitHub's own lists of the account's, across every
repository it reaches (`GET …/pulls` and `…/issues`, GitHub's issue search). Chips for which part
— Created, Review requests (pull requests only), Assigned, Mentioned — with GitHub's total on the
chosen one; Open or Closed as segments; a refresh, which reads the list past the server's minute of
memory (`?refresh=1`). The chip and the state are in the address (`?filter=`, `?state=`, read by
`inboxFilterOf` and `inboxStateOf`, the defaults left out, written with `replaceState`), so the
Overview's **All pull requests** under Review requests opens on Review requests, and Back from a
request finds the list as it was left; switching views drops both, and the next view starts on its
own defaults. Rows (`InboxRow`, `ChoiceRow` without an arrow, one height): the state as GitHub's
glyph in its colour (a request open, draft, merged or closed; an issue open, closed as completed, or
closed as not planned), the title, `owner/name #n ·` then GitHub's words (`inboxWhen`): `opened 2
days ago by login` while open, `by login was merged 2 days ago` once not (the login is who opened
it; search does not say who closed or merged it), and from a tablet two labels in their colours,
the comment count and the author's face. A row in a repository the page lists opens on that repository's page with the
request or issue open (`?tab=pulls&pull=n`, `?tab=issues&issue=n`, `inboxHref`); any other opens on
GitHub. Thirty a page, **Show more**. An `incomplete` search is a warning over the list.

The selected relationship reserves space for its count while GitHub answers.
On a touch screen the relationship and state rows have separate 44px press
areas, including when the selected chip is scrolled into view.

Nothing here polls: GitHub's rate limit is the reader's own. The App and the connections are read
on arrival; the list, the profile and the events on arrival and on Refresh (each past the server's
cache then); the pull requests and issues when their view or preview is drawn (the server keeps
each answer a minute), and again past that cache on Refresh (`usePages`' `kept` and `round`) or
their own refresh button; Local Git's list once, for the marks.

### Setting up the App

**Set up** opens a `Modal`: an optional App name, the owner (my account, or an organisation by
login, checked against GitHub's login rule), "Let organisations and other accounts install it"
(on by default; an `Explain` says nothing reaches this dashboard without a person's own sign-in
here), and what the App will ask for, in words (`permissionWords(MANIFEST_PERMISSIONS)`).
**Continue on GitHub** posts `/github/app/manifest` with `origin: window.location.origin` and then
posts the manifest to GitHub as a form, as the deploy App's card does. GitHub sends the browser back
to `/github/callback`.

### Signing in

Two of GitHub's own flows, both from the page:

- **The web sign-in** (the default): **Connect GitHub** posts `/github/connections/authorize`
  `{ origin }` and goes to the address it answers. GitHub only redirects to a callback URL
  registered on the App, so the page checks first (`githubCallbackRegistered`); where this address
  is not one (a dashboard opened at an IP or another name), and where the server answers
  `github_callback_unregistered`, the **connect help** says so, lists the registered addresses and
  offers **Sign in with a code** — and for an administrator **App settings** and **Add this
  address** (`POST /github/app/callback-urls`, after adding `<origin>/github/callback` on GitHub).
- **Sign in with a code** (the device flow): a dialog with the code large and copyable, **Open
  GitHub** (the verification address) and a countdown. It asks the server how the flow stands
  (`GET /github/connections/device/{flow}`) no faster than GitHub's `interval`, one ask at a time;
  `complete` lands on the new account, `denied`/`expired`/`failed` say so with Try again. An App
  without "Enable Device Flow" (`github_device_flow_disabled`) says where to tick it, with a link
  to the App's settings. The device code stays on the server. The page holds an opaque flow id.
  Both the App and the checkout owner's GitHub CLI sign-in use `DeviceCode` for the user code,
  copy, verification link and expiry. Returning from GitHub checks the actual elapsed time.
  Cancel drops that attempt, including any local token input. Polling and credentials stay
  separate between the two sign-ins.

## `/github/callback`

Where GitHub returns after creating the App or a web sign-in. It reads `code` and `state`, or
`error` and `error_description` (Cancel on GitHub), and takes them off the address at once. Only a
code exchange posts to `/github/callback`, once per page load. `takeGitHubReturn` keeps the
promise across Strict Mode renders and remounts. `kind: "connection"` goes to
`/github?account=<id>`, `kind: "app"` to `/github` with a toast. A refusal is an `ErrorState` with
the server's reason and **Back to GitHub**; a cancel or an empty return is a sentence
(`deniedWords`) and the same way back. It holds one shape while it works.

## New repository

`CreateRepositoryDialog` (`components/github/create-dialog.tsx`), a `Modal` from the command:
the owner (`create-options`; an owner that cannot take one is listed disabled with its note, and a
selected-repositories installation's note is the field's hint), the name with GitHub's rule held as
it is typed and the name GitHub will use said when it differs (`githubRepoName`), a description,
visibility (`Segments`, Private first, with an `Explain`), Add a README (on), a `.gitignore`
template and a licence. The chosen owner, final repository name and visibility are repeated
beside the template choices. A `github_validation` refusal about the name lands on the field; anything
else is a `Notice`. On success the list is read again, and the page opens the new repository —
unless `reachable` is false (an installation on selected repositories), when the dialog stays and
says why.

## Clone to server

GitHub and Local Git share `CloneDestination` for the configured root and folder. The App
clone shows the selected GitHub account and repository, the branch and the clone depth.

`CloneToServerDialog` (`components/github/clone-dialog.tsx`; its props are the contract the
repository page opens it with): into one of Local Git's roots (`/git/roots`; only the roots, not a
sub-folder of one), a folder named by the server's rule (`cloneFolderProblem`: one segment, not
hidden, no leading dash, ref characters only; the repository's name by default), the branch
(default branch prefilled) and "Latest commit only" (depth 1). It says where the checkout lands, and
for a private repository that it is fetched with a one-time read-only token and that later pulls use
this server's own git sign-in. **Clone** posts `…/clone`, opens the job it answers
(`useJobConsole().open`) and streams `git clone --progress` in a `JobConsole` inside the dialog.
After a success Local Git's list is read again; **Open in Local Git** is offered only when that list
has the target, and `onCloned(path)` is called then. A refusal is a `Notice` and a failed job keeps
its console and the form for another try.

## Implementation

`app/(dashboard)/github/page.tsx` (Suspense around the list), `app/(dashboard)/github/callback/page.tsx`;
`components/github/list-page.tsx` (the page, the connect help, the views, the Overview, the
Repositories toolbar), `home/` (`profile.tsx`, `contributions.tsx`, `repo-card.tsx`, `inbox.tsx`,
`activity.tsx`, and `model.ts`: the views, the calendar's fit, months and streaks, the recent
repositories, where a request or issue opens, the events in words; unit-tested in
`home/model.test.js`), `list-model.ts` (names, facts, failures, tags, permission words; unit-tested
in `list-model.test.js`), `callback.ts` (unit-tested in `callback.test.js`), `setup-dialog.tsx`,
`device-dialog.tsx`, `create-dialog.tsx`, `clone-dialog.tsx`; shared with the repository page:
`lib/github-types.ts` (the API), `lib/github.ts`, `lib/github-list.ts`. The rail rows are in
`components/shell/nav.ts`, the section key in `lib/sidebar-sections.ts`, the palette's logo for the
page in `components/command-search/marks.tsx`.

Checked by `tests/browser/github-ui.spec.ts` over `github-fixture.ts` (this page's routes, through
the shared `github-fixture-data.ts`, which also answers the profile with a seeded year
(`contributionYear`), the pull requests and issues by filter and state, the events, a README and
languages): the rail's two pages and `/git` as Local Git, search for both, setup as an administrator
and as read-only, Connect posting the origin, the code sign-in through to the new account and with
device flow off, the callback clearing its query and posting once on success or nothing on cancel
at 390 and 1440px, the identity line's counts,
search, chips, owner, language and sort, Show more holding still, every card one height at 1440 and
390, the server mark on exactly the two cloned repositories and a menu of words, the expired
account's Reconnect and the account picker (which keeps the view), the rate limit's time, a
partial installation, the access list and `?installed=1`, Disconnect; the Overview's profile,
calendar (53 weeks at 1440 and 1920px, fewer at the same height on a phone, the day under the
pointer), recent cards, previews and activity. The spec checks the two visible cards above the
calendar on a phone, keyboard and modified link presses, text selection and independent menus.
The calendar keeps its position and size as the account and profile arrive at 1440 and 390px.
The tests also cover the pull requests' and issues' filters,
states, glyphs, where a row opens, and rows of one height, the filter and state kept in the address,
the list's refresh button and the page's Refresh both reading past the server's minute of memory,
and a failed first page keeping no other filter's total; the create dialog's rule, refusal and
unreachable result, the clone streaming to Open in Local Git and a failed clone, and no sideways
scroll on any view at a phone's width with the icon command. `design-system.spec.ts` holds `/github` to the item-page rules, the identity line's rules
and the layout-shift budget at both widths.
