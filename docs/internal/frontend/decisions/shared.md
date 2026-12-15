# Decisions: Across the product

Why these pages look as they do. The stories were told in `design-system.md` §14 and §15 until 0.9.0
and are moved here verbatim, under a heading per page. They are history: a rule they state is in
[`../standard.md`](../standard.md) or the page it links to, and where a story and the standard
disagree, the standard wins.

## Names that no longer exist

Reference pages do not use these. They appear in the stories here and in the other files of this
folder, because that is when they existed.

| Name | What it was | Gone |
| --- | --- | --- |
| `StatusBadge` (removed), `ui/badge.tsx` (removed), `card.tsx` (removed) | the badge and the card primitives | the September 2026 unification pass |
| `SectionNav` (removed), `TabLink` (removed) | route-level tab strips | 0.6.7, when the rail began to drill into sections |
| `hooks/use-theme.tsx` (removed), `/appearance` (removed) | the light theme and its switch | when the product became one mode |
| `lib/docker-templates.ts` (removed), `create-container.tsx` (removed) | Docker's own create flow | 2026-09-12 and 2026-09-15; `/deploy/new` creates |
| `AccountCard` (removed) | System users' account card | 0.8.2, when the list became a table again and an account a page |
| `TopBar` (removed), `components/top-bar.tsx` (removed) | a top bar nothing rendered | 0.9.0, with the file moves |
| `StatLink` (removed) | a stat tile that was also a link | 0.9.0, with no caller left; a `Link` around a `StatTile` |
| `HostIdentity` (removed), `HostFact` (removed), `FactDot` (removed) | the identity line's old name, a fact with its product's glyph, and the dot between facts drawn as an item of its own | 0.9.1, with no caller left; `IdentityHeader`, `Fact` with `product`, and `FactLine` |
| `ShareBar` (removed) | a bar with the rows it shared out under it | after 0.8.5, for `BarReading` (§10) |
| `StandingBar` (removed) | a bar of standings with rows under it | after 0.8.5, for `BarReading` |
| `BarReading` (removed), `bar-reading-model.ts` (removed), `software-band.tsx` (removed), `pm2-band.tsx` (removed), `service-band.tsx` (removed) | a band's block: a head, one bar of parts, a readout line and a strip of marks, and the last bands drawn with it (Packages, PM2, Services, Metrics' memory, Network's traffic, IPAM and connection table) | 14 Dec 2026 (#722), after the operator's 30 Nov call to take it out of the product; a section head's count, the identity line's facts, a `ReadingLine` or a `RankList` |
| `container-table.tsx` (removed) | the Docker overview's table of every container | 0.8.7 |
| `stack-table.tsx` (removed) | a stack's containers as rows under it | 0.8.7, for a stack's own page |
| `posture-strip.tsx` (removed) | Security's strip of seven posture checks | 0.7.5, with the automatic findings |
| `SettingPicture` (removed), `LinkPicture` (removed), `ConnectPicture` (removed), `HubPicture` (removed), `AccessPicture` (removed), `SessionMap` (removed), `KeyMap` (removed), `SignInPath` (removed), `JobMap` (removed), `EnginePicture` (removed), `HomePicture` (removed), `ConsumerMark` (removed), `WiringLegend` (removed), `ReplicationPicture` (removed), `NowPicture` (removed), `DumpsPicture` (removed), `ArchivePathPicture` (removed), `GitHubAppPicture` (removed), `RuntimeMap` (removed), `AutomationWiring` (removed), `StrategyPicture` (removed), `ServerPicture` (removed), `WiringPicture` (removed), `NewAccountPicture` (removed), `RootPicture` (removed), `AccountWireMark` (removed), `GroupWireMark` (removed) | the wiring pictures pages opened on outside Network, Proxy and Alerts: a settings section's marks, the account's sessions and keys, a backup job, a database's readers and operations, the deploy section pages and settings, the first-run answer, a process's neighbours, the ways to root | 14 Dec 2026 (issue #721), when the operator took every diagram out but a project's Overview chain and the sign-in art; words, rows, facts and `Neighbours` say what they drew |
| `WireFlow` (removed), `WireLane` (removed), `WireLaneTitle` (removed), `WireMarks` (removed), `MoreTile` (removed) | the parts every hub-shaped and hand-laid wiring picture was drawn with, and their phone form | 0.9.22, once the Network and Proxy pages lost their pictures (#749) and nothing drew one; the project Overview's chain is laid with `WireNode`, `WireMark` and `AnimatedBeam` alone |
| `WireLink` (removed), `WireLabel` (removed), `UpdateWire` (removed) | a mark that was a link and a caption along a line, for the pictures that went; and the update notice's and dialog's line with a pulse between the installed and the newest version | 0.9.22 (#746): nothing called the first two, and the two versions are said in words, "0.9.21 to 0.9.22" |

## Attention sections removed (0.7.5)

Since 0.7.5, automatic Attention/Needs attention sections, recommendation comparisons, Advisor and
navigation attention marks have been removed. Historical layout examples
below describe the earlier pages; their attention blocks are no longer part of those page passes.
Requested diagnostic reports and operational validation remain.

## The last rows of tiles (14 Dec 2026, #724)

Issue #724 found pages still opening on, or carrying, a row of `StatTile`s after §15 pass 2 said a
reading page has none. Each was said in words rather than named an exception; the Security pages'
day counts, approved on 13 Dec 2026 (#717), are the one row left.

- **Metrics.** The five readings are `ReadingLine`s in the Overview's words and hues ("38.0% busy",
  "12 GB free", "0.42, 0.11 a core", "1.2 MB/s in", the disks' rate with how busy they are), each
  with the window on screen at its end, a `ReadingLevel` meter where there is no trend yet, and on
  a recorded range the delta against the window before at the end of its detail. A server with a
  GPU adds a sixth line (`GraphicsReading`). The project Runtime's five, which the operator asked to
  read as Metrics does, moved with it.
- **A container's Overview.** Its four readings are the lines its Usage tab already drew (#696 took
  that tab's five tiles out); #696's Overview kept tiles without the operator asking for them.
- **A Docker network's Traffic.** In and out are lines led by their key dot and word, not a glyph
  mark: the network page's own decision of 10 Dec 2026 took its glyph-marked reading lines out with
  its picture. The address count is a line with its meter at the end.
- **A process's Overview.** CPU, memory, disk, network and open files are lines; GPU memory leads
  the Memory line's detail, and Open files ends on its meter against the limit.
- **A log's Insights.** Lines, words, errors, warnings, the busiest minute and the clients are
  lines; the errors and the warnings keep their press that narrows the lines (`PressedLine`, a
  toggle laid over the line as `LensReadingLine` lays one), so the axe gate's two known
  label-in-name misses on them went too.
- **A run's Railpack step** is one sentence: the release pinned by digest, the provider and where it
  came from, the packages resolved, the plan written or refused.
- **A cron job's and a timer's pages** say Next run, This week, Last run and Took as lines.
- **A service's Limits and security** says its exposure, what would lower it, what is in place and
  who it runs as in two sentences over the settings list.

The `stat-grid` lint rule's homes are now `stat-tile.tsx` and `security/day-counts.tsx` alone.
