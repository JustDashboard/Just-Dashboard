# Alerts

The [host](../features/host.md#metricsalerts), [proxy](../features/proxy-security.md),
[database](../features/databases.md) and [traffic](../features/deploy.md) editors use
`components/alerts/`. Each feature decides who can change a rule, which kinds are offered,
how to validate its fields, what to send and when to refresh.

## Choosing and saving a rule

- `AlertChoice` takes a glyph, label, hint and click handler. A database or traffic starter
  gives its default condition in full. Supply `selected` inside a single-choice `ChoiceGrid`
  for the same face as a radio, with the kind name allowed to wrap. The grid owns arrow keys
  and the tab stop. The feature owns the number of columns, defaults and threshold units.
- `AlertChannels` takes the available channels, selected IDs and a change handler.
  The *Tell* group names each switch by its channel. Database and traffic rules show the
  service beside the target (`detail="service"`). Host and proxy rules count selected
  channels (`detail="count"`). A paused channel can remain selected. An ID absent from the
  list stays in the selection and the editor warns about it. Only an empty selection means
  every enabled channel. An empty list links to Notification channels.
- `RuleEditor` wraps the feature's fields in a form. Its footer repeats the rule above the
  commands on phones, and keeps Cancel and Add or Save tied to that form even when the
  footer is rendered outside the body. The feature supplies the sentence, editing and
  saving states and callbacks. Databases passes `noValidate` to report its own field errors.
  Each caller keeps its sheet width, heading and focus return, including the second entry
  from the project's Logs.

`tests/browser/database-alerts.spec.ts` and `deploy-alerts.spec.ts` check both entry points,
keyboard selection, enlarged phone text, validation and the requests sent on save.
