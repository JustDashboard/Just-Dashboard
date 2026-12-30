# Internal documentation

This directory is the engineering reference for Just Dashboard. Its source coverage and factual
inventories were reverified against the worktree on 2026-09-09, and the package map and file-group
counts again on 2026-11-26. `AGENTS.md` is the short, canonical
operating guide; the documents here explain the implementation, rationale, security boundaries, test
strategy, and feature ownership behind those rules.

## Start here

- [`overview.md`](overview.md) — product scope, repository-wide commands, test strategy, browser testing,
  and local-development constraints.
- [`reference/repository-map.md`](reference/repository-map.md) — source-tree map covering every backend
  package and every frontend, deployment, build, test, and operations area.
- [`reference/finding-things.md`](reference/finding-things.md) — where to look: one feature traced through
  every layer, the naming rules between layers and where they break, a table from each sidebar page to its
  route, components, handler files, packages, specs and document, recipes for adding a route, page,
  setting, store column, module or destructive action, and the file each security boundary is checked in.
- [`codebase.md`](codebase.md) — compatibility landing page for older links.

## Architecture and security

- [`architecture/request-lifecycle.md`](architecture/request-lifecycle.md) — middleware order, route
  capabilities, handler rules, destructive actions, and content-dependent authorization.
- [`architecture/runtime-boundaries.md`](architecture/runtime-boundaries.md) — server/module lifecycle,
  optional degradation, host execution, path containment, authentication, encryption, audit, and SQLite.
- [`security/invariants.md`](security/invariants.md) — the invariants that must not regress, the complete
  typed-confirmation policy, and what a role is and is not.
- [`security/master-key.md`](security/master-key.md) — what `JD_MASTER_KEY` seals and derives, where its
  copies are, and how offline rotation and recovery work.

## Backend features

- [`backend/app-domains.md`](backend/app-domains.md) — `<app>.<handle>.just-dashboard.com` addresses through the account
  link: the handle's state and background work, the REST API, the wildcard over DNS-01 through certbot's manual hooks
  and `jd app-domain challenge`, the deployment integration and the lifecycle table.
- [`backend/account-link.md`](backend/account-link.md) — linking this server to a just-dashboard.com account: the
  protocol it implements (the site repository's `server-link-protocol.md`), the trust model, the three doors
  (Settings, `install.sh`, `manage.sh link`), the scope table and what the heartbeat carries, command
  verification and audit, automatic-update policy, the local API, configuration and failure modes.
- [`backend/hub-link-protocol.md`](backend/hub-link-protocol.md) — **normative**: hub link protocol versions 1
  and 2, the contract between a dashboard and a Just Hub on its tailnet (the URL rule, signing, the hub's endpoints,
  the heartbeat reply's fleet and notices, commands, protocol 2's capabilities, results with data, result outbox,
  jobs and heartbeat keys, the dashboard's routes and terminal commands, hub sign-in),
  with its vectors in [`backend/hub-link-vectors.json`](backend/hub-link-vectors.json).
- [`backend/hub-link-errata.md`](backend/hub-link-errata.md) — a snapshot of the Just Hub repository's record of
  the 2026-11-05 amendments to that protocol and hub sign-in, entry by entry, with who implements each; its paths
  are the hub's, and the hub's copy is the record.
- [`backend/hub-link.md`](backend/hub-link.md) — how the dashboard implements it: the account link's engine run
  as a second instance with the hub's profile and sharing none of its state, the tailnet rule and the tailnet-only
  dialer, the hub's pinned machine and the idle link, the test origin, the cached fleet and notices, the discovery
  probe, `/dashboard/hub` and its `check`, the session's `hub` field, `manage.sh hub`, and hub sign-in: grants, the
  redeem, hub sessions, the routes they are refused and the sockets that end with them.
- [`backend/tailnet-shares.md`](backend/tailnet-shares.md) — a container's loopback port opened from another
  machine over Tailscale: the share range, the front, how a share follows its container, the routes and
  their audit, the start-up sweep and the uninstall.
- [`backend/usage-ping.md`](backend/usage-ping.md) — the optional daily count of servers: the three fields it
  sends, why there is no ID, how it decides to send, its switches, routes and surfaces, and the site's side.
- [`backend/network.md`](backend/network.md) — the network module: the spec restored at boot, the
  client-path guard, devices and namespaces, routing and forwarding, the gateway table and forward
  admission, blocklists, kernel protections, shaping, WireGuard and Tailscale, the resolver and traffic.
- [`backend/network-recovery.md`](backend/network-recovery.md) — durable network change phases,
  independent recovery, prerequisites and verification limits.
- [`backend/network-native-managers.md`](backend/network-native-managers.md) — selected native profile
  ownership, bounded persistent edits, reconnection confirmation and terminal cleanup.
- [`backend/network-native-structure.md`](backend/network-native-structure.md) — the preparatory
  contract for editing an existing native bond or VRF; structural writes stay refused until verified.
- [`backend/network-boot-recovery.md`](backend/network-boot-recovery.md) — reconstructing prior managed
  dependencies before interrupted-change recovery after a cold start.
- [`backend/gateway-health.md`](backend/gateway-health.md) — checked firewall layers, per-family
  admission health and blocklist cache/render/runtime evidence.
- [`backend/network-investigator.md`](backend/network-investigator.md) — source/container connection
  explanations, pinned native DNS/route/TCP evidence and unknown foreign/provider layers.
- [`backend/network-diagnostics.md`](backend/network-diagnostics.md) — bounded saved probe runs,
  cancellation, restart interruption, comparison, export and retention.
- [`backend/network-captures.md`](backend/network-captures.md) — bounded private PCAP jobs, native cleanup,
  artifact integrity, incident references and redacted support export.
- [`backend/network-file-durability.md`](backend/network-file-durability.md) — owned file identity and durable restoration of prior absence.
- [`backend/network-external-checks.md`](backend/network-external-checks.md) — scoped signed controlled-source DNS/TCP/TLS checks and enrollment.
- [`backend/network-flow-accounting.md`](backend/network-flow-accounting.md) — opt-in native socket history, counter quality, bounds and attribution.
- [`backend/network-ipam.md`](backend/network-ipam.md) — shared IPv4/IPv6 pools, overlap coverage and native-owner reservation handoffs.
- [`backend/network-dns-evidence.md`](backend/network-dns-evidence.md) — retained native split-DNS policy, fresh-network answers and scoped resolver trust evidence.
- [`backend/network-dns-services.md`](backend/network-dns-services.md) — sealed native engine connections, reviewed changes, bounded filter metadata and owned Docker provisions.
- [`backend/network-dns-domain-decisions-fixture.md`](backend/network-dns-domain-decisions-fixture.md) — the opt-in test-only fixture prepared for measured native custom-domain decisions; not an engine pass.
- [`backend/evidence/`](backend/evidence/) — dated native-manager and DNS-service run evidence (2026-10-09) that the network guides cite.
- [`backend/network-sqm.md`](backend/network-sqm.md) — explicit IFB/CAKE download queues, provenance and independent recovery.
- [`backend/network-egress.md`](backend/network-egress.md) — monitored egress groups, hysteresis, guarded failover/failback, connection handling and the gating simulation.
- [`backend/wireguard-dual-stack.md`](backend/wireguard-dual-stack.md) — opt-in IPv6 peer addressing and separately verified dual-family egress.
- [`backend/wireguard-lifecycle.md`](backend/wireguard-lifecycle.md) — the WireGuard record, alerts, transport anchors, peer editing, budgets, site verification, archive restore, the Linux kill switch and Tailscale/Headscale inspection.
- [`backend/network-flow-observer.md`](backend/network-flow-observer.md) — explicit bounded kernel
  telemetry, owned link recovery, durable batch acknowledgement, transport byte subtotals and quality.
- [`backend/network-drift.md`](backend/network-drift.md) — owned render/runtime comparison,
  measured unit activation and generation-bound repair review.
- [`backend/observability-security.md`](backend/observability-security.md) — metrics, exposure, login history, sshd and its pending apply,
  firewall/fail2ban policy, merged blocks, CrowdSec enforcement, Suricata setup, the access boundary,
  and six package managers.
- [`backend/vms.md`](backend/vms.md) — local managers, personal cloud accounts, provider setup, guest operations and consoles.
- [`backend/docker-files-logs.md`](backend/docker-files-logs.md) — Docker, compose, file management,
  archives, previews, log discovery/search/tailing, the lenses that read each kind of log, and the
  service logs every page embeds.
- [`backend/processes-terminal-github.md`](backend/processes-terminal-github.md) — processes, systemd, PM2,
  cron, PTYs, terminal organization, and GitHub device authentication.
- [`backend/git-backups-users.md`](backend/git-backups-users.md) — Git working copies and mutations,
  backup scheduling/storage/restore, and host accounts/SSH keys.
- [`backend/github-page.md`](backend/github-page.md) — the GitHub page's repository App: why it is a second
  App, the manifest with no webhook, the web sign-in with PKCE and the device flow for addresses GitHub
  cannot return to, state, token rotation and reconnecting, per-account connections, the route table,
  the account's own profile, contribution calendar, pull requests, issues and activity, abilities,
  caching and rate limits, and cloning with a downscoped token.
- [`backend/github-page-repository.md`](backend/github-page-repository.md) — what is inside one repository
  on the GitHub page: its route table, branches, protection and rulesets, commits, pull requests and
  merging, issues, Actions with dispatch detection, collaborators, the README and languages, and what
  is not offered.
- [`backend/git-workspace-expansion.md`](backend/git-workspace-expansion.md) — conflict resolution,
  partial staging, recovery, local rebase, worktrees, provider reviews, LFS and patch exchange.
- [`backend/databases.md`](backend/databases.md) — the Databases section: the inventory of what is on
  the machine, connections and protected connections, the capability table, the SQL workbench, schema
  and operations, the Redis and MongoDB surfaces, code generation, transfer, the MCP server, and the
  complete `/databases` route table.
- [`backend/proxy.md`](backend/proxy.md) — nginx sites, certificates and TLS, DNS, streams and ports.
- [`backend/platform.md`](backend/platform.md) — streaming, jobs, secrets, agent mode, configuration,
  releases, self-update, and the dashboard's own settings (restart, rebuild, rollback, Tailscale
  certificates) and uninstalling it.
- [`backend/databases-proxy-platform.md`](backend/databases-proxy-platform.md) — where those three were
  one document until 2026-11-13; kept as a pointer so older links land.
- [`boards.md`](boards.md) — the Excalidraw page: the embedded editor, server-side drawing storage,
  images stored apart, the derived preview and the list, save conflicts and merge saves, the live
  room, live resource cards and embeds, the server-kept library and its download, text to diagram,
  the menu, and route permissions.
- [`server-map.md`](server-map.md) — the server map: one diagram per system (each deployment, stack,
  PM2 app, this dashboard), how a system is found from the links and what it takes, the columns and
  the shape of each kind of box, satellites and stack frames, moving the canvas like a whiteboard,
  dragging boxes and carrying systems, the one read and its held sources, the links and how each is
  known, who is sent what, the per-account arrangement and the tests.
- [`backend/deploy-api.md`](backend/deploy-api.md) — the deployment API's OpenAPI 3.1 description:
  generated from the router and the handlers' types, served at `GET /deploy/openapi.json`, committed
  under `docs/api/`, the tests that keep it honest, and what is generated from it: the Go and
  TypeScript clients in `sdk/` and the MCP tools.
- [`backend/remote-desktop.md`](backend/remote-desktop.md) — Remote Desktop: guacd as a container the
  dashboard owns on loopback, the Guacamole handshake done server-side and the relay, sealed computer
  sign-ins, the session history and the route table; Stream mode's Sunshine pairing and the Moonlight
  Web bridge proxied under the dashboard's own sign-in.

## Deployments and frontend

- [`deployments/caddy-ingress.md`](deployments/caddy-ingress.md) — automatic public Docker Caddy sharing,
  fresh-host provisioning, certificates, route recovery and ownership boundaries.
- [`deployments/implementation.md`](deployments/implementation.md) — implemented deployment model through
  C7, execution/activation/recovery, feature joins, automation, previews, production topology, and
  compatibility after removing existing-workload import.
- [`deployments/redesign-plan.md`](deployments/redesign-plan.md) — deployment experience redesign,
  delivered workflows, and validation evidence.
- [`deployments/README.md`](deployments/README.md) — the index of the deployment subsystem's other
  guides: preview isolation, tailnet-only deployments and identity-aware access, staging and promotion,
  backup coverage, restore verification, recipes, Git policy, database networks, request observability,
  notifications, the GitHub App and permanent deletion.
- [`frontend/README.md`](frontend/README.md) — build a page in five steps, and the map of the
  frontend guides.
- [`frontend/standard.md`](frontend/standard.md) — the operator's decisions and the deploy standard
  (D1 to D14), each with the lint rule, spec or convention that holds it. It wins over every other
  frontend page.
- [`frontend/foundations/`](frontend/foundations/README.md) — tokens and scales: colour, surfaces,
  type, spacing, motion, words, layout and the phone.
- [`frontend/components/`](frontend/components/README.md) — the component catalogue, one page per
  family; [`frontend/contributing-a-component.md`](frontend/contributing-a-component.md) for adding
  one.
- [`frontend/patterns/`](frontend/patterns/README.md) and [`frontend/recipes/`](frontend/recipes/README.md)
  — rules that span components (registers, the identity line, data flow, keyboard and place), and
  one recipe per page shape.
- [`frontend/decisions/`](frontend/decisions/README.md) — why each page looks as it does, by section.
- [`frontend/design-system.md`](frontend/design-system.md) — the index from each `§n` the code cites
  to its page.
- [`frontend/shell.md`](frontend/shell.md) — App Router shell, navigation, the sections an account
  keeps out of its sidebar, the first-run question and sign-in, the hub link, command search and
  Monaco.
- [`frontend/features/`](frontend/features/README.md) — every route area, its user-facing
  responsibility, component owner and specs, one file per section (the terminal workspace is in
  [`features/workspace.md`](frontend/features/workspace.md#the-terminal-panel)).

## Contributor reference

- [`../audits/README.md`](../audits/README.md) — the index of every dated audit, redesign and
  verification record, and where their pictures and recordings are kept. The entries below pick out
  the records the guides lean on.

- [Page performance audit](../audits/2026-12-20-page-performance/README.md) — route sizes, controlled
  delays, scaling measurements and the order in which to reduce page and server work.

- [`../audits/2026-10-15-api-keys/README.md`](../audits/2026-10-15-api-keys/README.md)
  — researched key lifecycle improvements, discovery filters, replacement handoff, inactive-record
  deletion with retained audit, focused verification and before/after images.

- [`../audits/2026-10-14-current-non-network-fixes/README.md`](../audits/2026-10-14-current-non-network-fixes/README.md)
  — follow-up repairs for retained board/proxy drafts, image revisions, streamed authentication,
  measured account/security wording and atomic concurrent backup edits.

- [`../audits/2026-10-14-non-network-fixes/README.md`](../audits/2026-10-14-non-network-fixes/README.md)
  — all 34 non-network audit findings, their fixes, focused regressions and operational limits.

- [`../audits/2026-10-08-network-capability-report/README.md`](../audits/2026-10-08-network-capability-report/README.md)
  — scored networking feature map, current implementation gaps, official competitor research and
  prioritized proposals from single-host recovery through an optional future network fabric.
- [`../audits/2026-10-08-docker-networks-overhaul/README.md`](../audits/2026-10-08-docker-networks-overhaul/README.md)
  — the Docker Networks page's band, address pool, two tables and live sheet, with before/after
  screenshots.
- [`../audits/2026-10-08-docker-overview/README.md`](../audits/2026-10-08-docker-overview/README.md)
  — the Docker overview before and after it lost its tiles: the band, Recent and the container table.

- [`../audits/2026-10-12-onboarding/README.md`](../audits/2026-10-12-onboarding/README.md)
  — the first-run question: why a hidden section leaves the sidebar but never becomes unreachable,
  the three steps 0.7.3 shipped (two since 0.7.4), and the recording from sign-in to a deployment's
  domain opening a hidden proxy.

- [`../audits/2026-10-11-log-filters-insights/README.md`](../audits/2026-10-11-log-filters-insights/README.md)
  — the log panes' one filter row and time window, Insights' readings and request visitors, and the
  logs each page's pane now offers, with before/after screenshots.

- [`../audits/2026-10-08-network-audit/README.md`](../audits/2026-10-08-network-audit/README.md)
  — complete networking UI/API inventory, fixed findings, competitor research and compatibility limits.

- [`../audits/2026-10-07-process-refresh/README.md`](../audits/2026-10-07-process-refresh/README.md)
  — mounted inventory refreshes, stable inspection order, cron focus and interaction recordings.

- [`../audits/2026-10-07-pm2-overhaul/README.md`](../audits/2026-10-07-pm2-overhaul/README.md)
  — PM2 screenshots and the Files history regression found during merge verification, with replays.

- [`../audits/2026-10-07-packages-overhaul/README.md`](../audits/2026-10-07-packages-overhaul/README.md)
  — Packages' software-size band, update queue, catalogue and single-scroll inspector, with screenshots.

- [`../audits/2026-10-08-docker-images-overhaul/README.md`](../audits/2026-10-08-docker-images-overhaul/README.md)
  — Docker Images' disk and registry band, the image table and sheet, two reclaim and pull defects
  fixed, with before/after screenshots.

- [`../audits/2026-10-04-dropdowns/README.md`](../audits/2026-10-04-dropdowns/README.md) — shared
  select/menu inventory, single-column option layout, opening behavior and verification coverage.

- [`../audits/2026-10-04-terminal-window-docking/README.md`](../audits/2026-10-04-terminal-window-docking/README.md) — terminal pane detachment, window docking and live overlay recording with native PTY checks.
- [`../audits/2026-10-06-command-palette-overhaul/README.md`](../audits/2026-10-06-command-palette-overhaul/README.md)
  — the palette's one-line results without hue tiles, the selected result's preview with its
  connected resources, and before/after screenshots.
- [`../audits/2026-10-04-command-search/README.md`](../audits/2026-10-04-command-search/README.md) — global
  command search research, keyboard navigation plan, metadata inventory and recorded workflow.
- [`operations/terminal-tools.md`](operations/terminal-tools.md) — installer stages and completion guide,
  local root account recovery, password handling, audit, and terminal stack commands.
- [`../audits/2026-09-22-deploy-new/README.md`](../audits/2026-09-22-deploy-new/README.md) — deployment
  creation audit, template/framework coverage, implementation plan and verification evidence.
- [`../audits/2026-09-16-deployments/README.md`](../audits/2026-09-16-deployments/README.md) — deployment capability audit, fresh verification results, competitor comparison, and prioritized gaps.
- [`../audits/2026-09-17-proxy/README.md`](../audits/2026-09-17-proxy/README.md) — proxy and TLS audit: defects fixed under the hood, capability map, competitor comparison, and ranked gaps.
- [`../audits/0.6.7/remediation-report.md`](../audits/0.6.7/remediation-report.md) — audit fixes,
  verification evidence and remaining operational/dependency limits on `patch/0.6.7`.
- [`reference/verification-findings.md`](reference/verification-findings.md) — open discrepancies found by
  source revalidation; these are findings, not exceptions to the security contract.
- [`contributing/conventions.md`](contributing/conventions.md) — comment, formatting, commit, and licensing
  conventions.
- [`../../CONTRIBUTING.md`](../../CONTRIBUTING.md) — contribution terms and the complete pre-PR gate.
- [`../../README.md`](../../README.md) — operator-facing behavior, installation, configuration, and use.

## Keeping these docs current

Documentation is part of the change. When code changes behavior, architecture, security boundaries,
configuration, commands, tests, or contributor workflow, update the owning document in the same change.
Before every push, compare the complete diff with this directory, `AGENTS.md`, `README.md`, `FEATURES.md`,
`SECURITY.md`, `docs/features/`, `docs/guides/`, and `CONTRIBUTING.md`; update every affected document or explicitly record that no update is needed.

For repository-wide verification:

1. Compare `backend/internal/` packages and `frontend/src/app/` route areas with
   [`reference/repository-map.md`](reference/repository-map.md).
2. Compare route mounts in `backend/internal/api/routes.go` with the request-lifecycle and feature docs.
3. Compare `moduleSet`, `Config`, the SQLite schema, `frontend/package.json`, and `backend/go.mod` with
   their documented inventories and versions.
4. Check every Markdown link and every named source file, then run the checks in [`overview.md`](overview.md)
   appropriate to the changed surface.

New detailed guidance belongs in the narrowest matching document. Add a new document and index entry when
an existing file would need to cover a second independent concern.
