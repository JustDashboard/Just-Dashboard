# Alerts

The [host](../features/host.md#metricsalerts), [proxy](../features/proxy-security.md),
[database](../features/databases.md) and [traffic](../features/deploy.md) editors use
`components/alerts/`. Each feature decides who can change a rule, which kinds are offered,
how to validate its fields, what to send and when to refresh.

## Choosing and saving a rule

The database editor uses joined radio choices for *Watch*. A saved connection name can
span several lines. Each choice keeps its own space, including *Every database*, at
enlarged text sizes. Changing the scope updates the offered kinds without saving the rule.

- `AlertChoice` takes a glyph, label, hint and click handler. A database or traffic starter
  gives its default condition in full. Supply `selected` inside a single-choice `ChoiceGrid`
  for the same face as a radio, with the kind name allowed to wrap. The grid owns arrow keys
  and the tab stop. The feature owns the number of columns, defaults and threshold units.
- `AlertChannels` takes the available channels, selected IDs and a change handler.
  The *Tell* group names each switch by its channel. Database and traffic rules show the
  service beside the target (`detail="service"`). Host and proxy rules count selected
  channels (`detail="count"`). A paused channel can remain selected. A saved ID absent from
  the list keeps its own *Unavailable channel* switch. Clearing it is explicit and reversible
  while editing. When all selected channels are missing, the warning explains that an empty
  selection reaches every enabled channel. An empty list links to Notification channels.
- `RuleEditor` wraps the feature's fields in a form. Its footer repeats the rule above the
  commands on phones, and keeps Cancel and Add or Save tied to that form even when the
  footer is rendered outside the body. The feature supplies the sentence, editing and
  saving states and callbacks. The database form passes `noValidate` to report its own field errors.
  Each caller keeps its sheet width, heading and focus return, including the second entry
  from the project's Logs.

`tests/browser/database-alerts.spec.ts` and `deploy-alerts.spec.ts` check both entry points,
keyboard selection, enlarged phone text, validation and the requests sent on save.

## Reading the host and proxy

`AlertList` in `metrics/alerts-page.tsx` and `proxy/alerts-page.tsx` draws *Firing*, *Rules*
and *Muted*. Its children occupy the second column, below the first on a phone. The page
passes its own kind table, readings, quiet state, header actions and rule details. Its
`lineFor` supplies the condition, audience, exceptional state and actions for that rule.
On the host, `subjectHref` links a reading to the affected resource. Mute stays a separate
button. A paused rule says *Paused*. An enabled rule shows its firing count before any exceptional
state. A host rule the server cannot judge puts the reason on the condition line. Proxy
keeps *Not on this server* and its coverage disclosure. The host keeps its watched areas
above the list, its heartbeat between history and channels and its own loading placeholders.

`groupSubjects` puts firings before pending readings, in server order within each group.
A mute leaves an active reading in place but excludes it from the rule's firing count.
Only quiet mutes belong in *Muted*. Each page keeps its own totals, cadence, source queries,
history limits, permission gates, destructive confirmations and delivery actions.

`AlertHistory` receives the page's window of events, the count and a predicate for a firing.
It retains the raw name of a kind no longer offered. `AlertChannelPanel` uses `ChannelTests`
with the page's retry and test handlers. Leave the rules undefined until read so that
channels arriving first do not claim that no rule tells them. `ALERT_CARDS` gives actions
their own line when a subject or channel is too narrow to share it.

For an administrator editing a rule, `useRuleSheet` supplies `RuleSheet` and a fresh key for
each form. `RuleForm` draws the page's choice of kinds around its own fields. The page
remains mounted, so closing the sheet returns focus without resetting expanded coverage.
The narrower database and traffic forms take just the editor parts above.

`components/alerts/kinds.test.js` checks grouping and eligibility. The host and proxy
browser specs cover loading, denied access, empty and firing lists, mutes, refresh failures,
unavailable kinds, focus return and channel delivery.
