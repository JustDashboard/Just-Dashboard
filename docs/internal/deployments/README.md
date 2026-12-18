# Deployment guides

- [`Deployment creation audit`](../../audits/2026-09-22-deploy-new/README.md) — wizard state, template
  usability, encrypted draft inputs, database connections and local acceptance evidence.
- [`implementation.md`](implementation.md) — current implementation, invariants, feature joins, automation, and topology.
- [`caddy-ingress.md`](caddy-ingress.md) — the decision to share a public Docker Caddy as the deployments'
  ingress: provisioning and ownership, access logging, replicas, canaries, skew protection, the route's
  limits, headers, maintenance and error pages, sleep, sign-in, certificates, Cloudflare Tunnel, and the
  live test.
- [`redesign-plan.md`](redesign-plan.md) — the dated record of the deployment pages' redesign passes
  (2026-09-16 to 2026-09-24): what each pass changed and what replaced it.
- [`smart-stacks.md`](smart-stacks.md) — several applications deployed as one Compose template and then set up and linked by the dashboard: the media stack's presets, the `loopback` exposure for private web interfaces, the step graph run after every live release, the runner's retries and actions, credentials sealed for the stack, the Stacks tab and the Stack page, and what is not done yet.
- [`game-servers.md`](game-servers.md) — the Minecraft templates as releases: install-time files and pinned artifacts written into a managed volume by a helper container before start, UDP published on the plan's bind address (loopback until the operator opens it), the `game_handshake` and `udp_probe` readiness checks, the reach readout and the Console, Players and Server settings pages.
- [`tailnet-apps.md`](tailnet-apps.md) — environments published on the tailnet alone, and access per person from Tailscale identity: the plan's list of logins and tags, the address from the previews' range, the gate (nginx or the dashboard's loopback Caddy) that asks the whois route about every request, the route itself, audit, and what the pages say.
- [`edge-rules.md`](edge-rules.md) — what a deployment's route decides at the proxy before the application sees a request: an ordered list of edge rules (path, method, user agent and address matches; block, status, allow or redirect), a rate limit per client address (nginx's 429 with Retry-After; host-level on the Docker Caddy ingress), CrowdSec's bans refused at the route, and the per-rule hits read from the request record.
- [`preview-isolation.md`](preview-isolation.md) — exact-revision approval, previews tested from the dashboard, Compose previews with every service isolated, copied production variables, database branches (a preview's own masked copy of a linked database), tailnet-only addresses, reconciliation with GitHub, storage, network and cleanup.
- [`backup-coverage.md`](backup-coverage.md) — immutable archive manifests and persistent-data coverage limitations.
- [`restore-verification.md`](restore-verification.md) — native SQLite snapshots and artifact-bound isolated application recovery checks.
- [`recipes.md`](recipes.md) — build variable delivery, the framework catalogue (JavaScript, Python, Go, Rust, Java, .NET, Deno, PHP), environment discovery, Procfiles, where a server listens and whom it trusts behind the proxy, repository shape and candidate selection, other platforms' deployment files, background processes, ecosystems without a recipe, Railpack (the build method beside the recipes: its planner container, the pinned frontend, detection's fallback and what it does not pin), submodules and LFS, the single-page fallback and toolchain selection.
- [`git-policy.md`](git-policy.md) — shared polling/hook policy, manual-only mode, promotion-only production, complete path comparison and decision evidence.
- [`canary-and-replicas.md`](canary-and-replicas.md) — replicas: several containers of one release behind one route, which plans may have them and why, how the runtime owner starts, names, stops and keeps them warm as one release, readiness on every replica, the nginx and Caddy pools and their passive health; canary releases: the strategy's terms, the canary step and its side-by-side judgement, abort and promotion, restart and cancellation, the split on each proxy, routes, CLI and UI; skew protection: the jd_release cookie, the route on each proxy, the warm release kept running for its visitors and every way it leaves the route; and the live proofs of all three.
- [`staging-promotion.md`](staging-promotion.md) — the staging environment (what it copies from production and why), promoting a staging release's exact image into production with no build — and a pull request preview's approved image into staging — promotion-only production, retention of a promotion's image, removal, routes, UI and the decision record.
- [`database-networks.md`](database-networks.md) — logical database URLs, owned networks, replacement reconciliation and cleanup.
- [`data-aware-rollback.md`](data-aware-rollback.md) — where each linked database stood when a release went live, a side copy of it restored on the deployment's network for a bounded time, the comparison with the live database, the restore-in-place hand-off and the sweeps.
- [`cloudflare-tunnel.md`](cloudflare-tunnel.md) — Cloudflare Tunnel as an ingress: a pasted token or a
  tunnel created with the saved Cloudflare API token, the cloudflared connector as a managed container,
  a domain served through it (no certificate here, no public-address check), its routes and CNAME
  records, health in cloudflared's own words and the Tunnel down alert.
- [`dns-records.md`](dns-records.md) — a domain's DNS record written from here with the DNS-01
  credentials saved under Certificates: A and AAAA to this server or the tunnel's proxied CNAME, the
  longest zone a saved credential reaches, the eight providers' APIs (RFC 2136 over signed DNS UPDATE),
  the plan that never deletes, the dry-run and write routes, what was written and by whom, preflight's
  `dns_record_writable` / `dns_record_missing` and the DNS record page's Create the record.
- [`request-observability.md`](request-observability.md) — what a deployment served: ingress access
  logs, the 30-day request history (`requests.db`), trace context, the request readings, traffic alerts, the traffic replay before a cutover,
  security intel and blocking, container lifecycle events, availability and the Prometheus
  exposition, the three container-output fixes, and a project's Logs page.
- [`image-vulnerabilities.md`](image-vulnerabilities.md) — each release's image and the bases it was
  pinned on, scanned by Trivy offline after the build and daily: the database fetched and checked by the
  dashboard, what is kept per release, the newer-base check, the terms, the `image_vulnerable` alert and
  the one-click rebuild through the runs route.
- [`right-sizing.md`](right-sizing.md) — the memory and CPU limits each environment should have, read
  from its retained container samples (percentiles, headroom, throttling and OOM kills, verdicts, the
  apply through the configuration PUT), and the capacity forecast: days until each disk is full and the
  fastest-growing deployment volumes.
- [`scale-to-zero.md`](scale-to-zero.md) — sleep when idle: the terms and what refuses them, the idle
  decision, stopping without removing, the route's wake on nginx and Caddy, the on-demand wake
  socket and its migration, waking on the first request, runs and repair, and what reads asleep as not down.
- [`operator.md`](operator.md) — the dashboard's assistant: asked anything about a deployment or the whole server,
  acting as the person with their whole role through the dashboard's own API as far as their mode lets it, what it
  cannot reach and what it masks, saved chats and taking one over, shortcuts to what it changed, a new deployment
  handed to it, and the providers set up once for every page.
- [`log-drains.md`](log-drains.md) — copying deployments' container output and requests to OpenTelemetry
  (OTLP), Loki or a JSON-lines endpoint, and the requests as OTLP trace spans: formats, severity,
  traces, sealed headers, delivery, retries and status.
- [`secret-stores.md`](secret-stores.md) — Vault, OpenBao, Infisical, Doppler, AWS Secrets Manager and Azure
  Key Vault connections, the `${{store.NAME/path#KEY}}` reference and each kind's shape of it, when a run
  reads it, what a rollback reads, previews, routes and audit.
- [`notifications.md`](notifications.md) — run observers, chat (Discord, Slack, Teams, Mattermost, Telegram), push (ntfy, Gotify, Pushover), e-mail and webhook channels, durable alert delivery, delivery history, commit statuses and preview comments on GitHub, GitLab, Gitea and Forgejo, and what Settings and Credentials say about them.
- [`github-app.md`](github-app.md) — the dashboard's GitHub App: manifest flow, installation credentials for clones, App-delivered triggers, statuses and pull request comments.
- [`gap-closure-plan.md`](../../audits/2026-09-16-deployments/gap-closure-plan.md) — second-pass re-evaluation, defects D1–D7, competitive position and remaining phases.
- [`third-pass-plan.md`](../../audits/2026-09-16-deployments/third-pass-plan.md) — third-pass review: defects D10–D16, blueprint deployment, native database dumps, delivery insights, notification retries, and evidence.
- [`2026-09-16 deployment audit`](../../audits/2026-09-16-deployments/README.md) — point-in-time capability map, fresh test evidence, confirmed gaps, competitor comparison, and prioritized acceptance criteria.
- [`permanent-deletion.md`](permanent-deletion.md) — archived record deletion and resource-retention contract.
- [`../backend/deploy-api.md`](../backend/deploy-api.md) — the OpenAPI 3.1 description of every deployment route: how it is generated, served and kept honest, and how to regenerate the committed copy.
