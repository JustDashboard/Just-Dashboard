# Page views and layout

20 December 2026 · `patch/0.10.2` · [Route measurements](routes.csv) · [Screenshots and recording](https://github.com/JustDashboard/Just-Dashboard/tree/826ab28c63c8ab33ddf1e94e8bbb56cc938eced6)

## What changed

Packages had a separate navigation strip. TLS and Assistant used links, some database
tools used pressed buttons, and several detail pages kept horizontal tabs because they
had only two choices. A page with local views could also grow 200px wider than a page
without them, shifting the title 100px when both were at their maximum width.

The [page view rule](../../internal/frontend/components/tabs-chips-segments.md#page-views)
now follows what the choice changes. Switching the whole page gets a side list or a
picker, including a pair of views. On a wide screen the list uses 176px and the gap
uses 24px. It appears from `xl` when at least 1024px is left inside the gutters. Waiting
for the global sidebar avoids losing the local list when widening through 1280px.

| Area | Additional coverage |
| --- | --- |
| Administration | Packages inventory, updates, installation and log |
| Proxy and Assistant | Live TLS report, fleet report and request tester. Chat and Settings. These remain native links. |
| Network | Capture details, Connections and address details, namespace details and the removed-tunnel state |
| Processes and Security | Cron and timer details, intrusion jail overview and log |
| Databases | Performance on SQL, MongoDB and Redis, account and performance details, MongoDB Users and Roles |
| Database workbenches | A toolbar picker in MongoDB Schema and Aggregations and Redis Console keeps room for the collection browser and editor. |

## What the measurements cover

An automated Chromium pass opened one example of each of the 186 Next.js route templates
against a production build with mocked browser fixtures. The inventory matches the
`page.tsx` files in `frontend/src/app` after removing route groups. It includes the login
page, onboarding and both catch-all routes. The viewports were 1920 × 1050 and 390 × 844
CSS pixels. The two process examples use a running PID and an existing cron line.
The TLS report was measured again after correcting its empty header.

**All 372 route and viewport combinations fit the page width.** The overflow columns
give the larger of the document and shell scroll widths in excess of their client widths.
Tables, code and chip strips can scroll inside their own containers.

| Desktop frame | Routes | How to read it |
| --- | ---: | --- |
| Standard | 161 | 1640px maximum outer width, 24px top inset and gap, 32px side insets. A flow can centre its steps within this space. Settings start at the content edge and stop at 48rem. |
| Fixed header | 5 | Packages and the four Security pages use the same outer measure with independently scrolling panels. |
| Full workspace | 16 | The sheet is available to the tool, including Terminal, Files, Git, maps, database editors and Remote Desktop. |
| Inset tool | 3 | Database Assistant, database Logs and deployment Assistant keep their resource context and use the remaining height. |
| Sign-in | 1 | The login screen has its own layout. |

**51 route examples showed local navigation.** On desktop all 51 lists started at x = 292px.
The group containing the list and panel measured 1576px, or 1566px when the detail scroller
reserved 10px for a scrollbar. The left edge stayed fixed. Six of these pages support Focus
and two use native links. On the phone, 50 examples showed a picker and Assistant chat kept
its bottom pane bar. The view groups started at x = 20px and measured 350px.

Blank navigation fields mean that the sampled state had no shared page chooser. Permissions,
the selected database engine, installed features and resource state can change the choices.
Focused browser tests exercise those variants, keyboard access, deep links, resize, loading
and switching. The measurements describe the sampled states only.

## What stays horizontal

A document, query, log mode, form choice or filter only changes part of a workspace.
For example, **Installed** changes the Packages page while **Dependencies** filters the
installed rows. [The source check](../../../frontend/src/page-navigation.test.js) records
the reviewed local controls in 35 files, including editor modes and custom tab lists.
[Browser checks](../../../frontend/tests/browser/page-views.spec.ts) measure the page and
detail edges and verify that resizing keeps the active panel mounted.
