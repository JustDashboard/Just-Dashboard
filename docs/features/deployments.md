# Deployments

Ship from a repository, an image, a Compose file or a template, with releases you can roll back in one click.

<a href="../readme/deployments.png"><img src="../readme/deployments.png" alt="Deployment projects as cards with their state, source, traffic and recent runs"></a>

<p align="center"><sub><b>Projects</b> — every project, its traffic and its runs</sub></p>

On a phone, tap **…** at the top of **Deployments** to see **Notifications**, **Archived**
and, for administrators, **Credentials** in a full-screen list. If a credential lists more
than three projects, tap the **+** count to open one of the remaining projects.

## Deploy almost anything

- Deploy from a repository, an image, a Compose stack or **157 reviewed templates**, 56 of them multi-service stacks — an application with its own database, cache or worker
- Smart stacks: a media server — Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, FlareSolverr, qBittorrent, Bazarr and Recyclarr — deployed from one form and set up and connected to each other by the dashboard: every app at its own HTTPS address beside the domain, one login for all of them, and every API key generated here; it fetches only from sources you add, and says so until you have; you pick one you are allowed to use from the stack's own Sources page, where the dashboard has Prowlarr test it and share it with Radarr and Sonarr; sources behind Cloudflare are opened through FlareSolverr without anything to set; and a stack deployed before an app came with it says so on its page and adds it with one press, keeping its library, settings, domains and login
- Templates of your own beside them: a pasted Compose file or a running deployment saved as one, validated as a built-in is, its passwords made secrets each deployment generates or is asked for, exported and imported as JSON
- Minecraft Java and Bedrock servers with their console, players and settings file, kept on loopback until you open the port and its firewall rule
- Detects Node, Bun, Deno, Python, PHP, Go, Rust, Java, .NET, Ruby, Elixir and more, and builds what no recipe does with Railpack, the builder Railway and Coolify use, pinned to a reviewed release
- Push to deploy, plus pull-request previews only your tailnet can reach — Compose stacks too, every service isolated on the preview's own network and storage
- Database branches for previews: a preview's own copy of a linked PostgreSQL, MySQL or MariaDB, restored from its newest backup with chosen columns masked, removed with the preview, never for a fork
- Lean JavaScript images: a Next.js server ships its standalone output, and any other Node or Bun app ships without its development dependencies — no eslint, TypeScript or esbuild in production — keeping only the tools its start command and release tasks run, such as `drizzle-kit migrate`, so a start never downloads anything
- Builds that read their database work as they do on Vercel: a page prerendered from a linked database reaches it on the project's own network, a table the migrations create is created before the build reads it, and a new, empty database gets the project's seed when the build needs its rows

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/deployment.png"><img src="../readme/deployment.png" alt="A project with a live preview of its site, its release, runtime, domains and traffic"></a>
<p align="center"><b>A project</b><br><sub>Live preview, release, runtime and domains</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/deploy-new.png"><img src="../readme/deploy-new.png" alt="The new project flow choosing an application template"></a>
<p align="center"><b>New project</b><br><sub>A repository, Docker, a template, a stack or a standalone database</sub></p>
</td>
</tr>
</table>

On a project’s **Overview**, choose **Desktop** or **Phone** to check how the site fits. The tab
remembers this choice for each environment. **Open site** takes you to the site even if the
preview cannot load.

Before merging a pull request from **Overview**, check its repository, target branch and commit.
If any of them changed, the dashboard stops the merge and refreshes the list. Cancel the dialog
and review the updated request.

On **New project → Stacks**, compare presets by service count, memory and disk. Select one to see
its services and limitations, then expand **Service details and pinned images** to inspect the
versions. Expand **HTTPS addresses** under the domain to check each app's address before continuing.

On the project's **Stack** page, failed checks appear above the apps. **Repair** runs setup again
without reinstalling them. When every check passes, select the passed check count to inspect each result.
Open **Setup → Details** to review completed steps.

## Releases you can trust

- Immutable releases, one-click rollback and health-gated cutover; each environment keeps the images of its live release and the five before it, and older ones are removed for you, never one a container still uses
- Up to eight replicas of a stateless release behind one route, cut over and rolled back together
- Canary releases: a new release takes a share of the requests beside the live one, read side by side, and is removed if it does worse or promoted when it does not
- Skew protection: a visitor stays on the release that first answered them for the warm window after a cutover, so a page loaded before it never asks the new release for scripts it does not have
- A staging environment on its own branch, promoted to production as the exact image it ran, with no rebuild
- When you promote from staging, **Continue** keeps the release you chose for review even if a newer one arrives.
- If a link points to a staging environment that is gone, choose **Check again** or **Open production**. Production commands stay hidden until you switch.
- Before rollback, review the current release's public domains. **Domains not confirmed**
  means the dashboard could not verify the full list. Rolling back restores the selected
  release's own domain settings.
- Migrations rehearsed on a throwaway copy of the database, restored from its backup, before production
- Real recent requests replayed against a new release before traffic moves, so a page it broke stops it
- Open a release comparison from Deployments or a run and share a link to the same two releases, even after another goes live
- Each release remembers where its database stood when it went live: bring that data back into a side copy to compare or restore from

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/deployment-releases.png"><img src="../readme/deployment-releases.png" alt="How delivery went as one sentence with its facts, releases per day and the list of deployments"></a>
<p align="center"><b>Delivery</b><br><sub>How releases went, release time and why releases failed</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/deployment-runtime.png"><img src="../readme/deployment-runtime.png" alt="A project's Runtime: its services with their release, state and usage, then its resources as lines in words and its charts"></a>
<p align="center"><b>Runtime</b><br><sub>Services and storage, with live usage</sub></p>
</td>
</tr>
</table>

## Runtime

- Right-sizing from what each app actually used: the memory and CPU limits it should have, applied in one click
- The container flags `docker run` has, per deployment: the user it runs as, a read-only root with writable paths in memory, ulimits, the container's own sysctls and NVIDIA GPUs
- Sleep when idle: an app nobody visits is stopped, and the next visitor's request starts it and gets the page after a pause.
  The dashboard opens the wake socket only while a live release can sleep or an app is asleep.
  On upgrade, host nginx routes move automatically to [the configured wake directory](../guides/configuration.md)
- A maintenance page switched on at once, without a deploy, and the app's own error pages

## Domains and the edge

- HTTPS issued during the deploy, wildcard domains too, through the DNS credentials under Certificates
- An address for every app under just-dashboard.com, `shop.acme.just-dashboard.com`, from a handle the linked server holds: one wildcard record and one wildcard certificate, nothing to create per app ([app domains](../guides/linking-and-usage.md#app-domains))
- A domain's DNS record created from its settings with those same credentials: the A and AAAA to this server, or a tunnel's CNAME, written into its zone at Cloudflare, Route 53, DigitalOcean, Google Cloud DNS, Linode, OVH, Gandi or your own RFC 2136 server, shown as a dry run first and never deleting a record
- Domains served through Cloudflare Tunnel from a server with no public address or open port: the connector runs as a container, and its routes and DNS records are set as each release goes live
- A Compose stack's other services at addresses of their own: a domain that names a service is sent to it, with the certificate, the password and every other rule of the deployment's domains
- Edge rules per deployment: block, answer or redirect by path, method, user agent or address, a rate limit per visitor, and CrowdSec's bans refused at the route
- Sign-in in front of an app or only its previews through Authelia, Authentik or oauth2-proxy
- In **Settings → Domains**, **Cancel** keeps your maintenance or error page draft in memory
  while the project stays open. Links within the project keep the draft even when a dashboard
  update is ready to load. Switch between Production and Staging with the arrow keys
  and reopen the same response to resume each environment's draft. **Reset draft** and
  **Discard** restore the saved version of that response alone.
- Apps that exist only on your tailnet, opened only by the Tailscale logins and tags you list, with no public domain, no sign-in server and no certificate to order

## Variables and secrets

- Define variables per environment or share them across a project or the server. Open
  **Deployments → Shared variables** for server-wide values. A shared variable's
  copy button always copies its reference. To copy the value, an administrator chooses **Reveal value**
  from the row menu, then **Copy value** from the same menu. The dashboard audits the reveal.
- When you save migration rehearsal, image scanning, rollback or preview database settings, the
  dashboard checks the policy again. If it changed or the check couldn’t confirm the current
  terms, your edits stay in place for review.
- In **Settings → Variables** on supported phones, Back keeps an unsaved environment variable in
  this tab's memory. Reopen **Add variable** or edit the same variable to resume with any secret
  masked. **Cancel** discards the draft.
- Variables read from HashiCorp Vault, OpenBao, Infisical, Doppler, AWS Secrets Manager or Azure Key Vault, fresh for each run

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/deployment-domains.png"><img src="../readme/deployment-domains.png" alt="A project's domains with their HTTPS, password and tunnel switches"></a>
<p align="center"><b>Domains</b><br><sub>HTTPS, DNS, passwords and tunnels per domain</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/deployment-notifications.png"><img src="../readme/deployment-notifications.png" alt="Notification channels as cards for the services they reach, with their last deliveries and the recent messages"></a>
<p align="center"><b>Notifications</b><br><sub>Every channel, with its last fourteen deliveries</sub></p>
</td>
</tr>
</table>

## Knowing what happened

- Build logs, runtime, console, request logs and traffic alerts per project, with every request kept for 30 days, recorded whether or not anybody has the page open and through restarts
- A build says where its time went (install, compile, image export and how many steps were cached), and a run in flight how long runs like it usually take
- A failed run named from its own output, and on request explained by your own model, secrets masked
- An assistant on your own model, with a page of its own for each project and a chat for the whole server: ask it anything, as you would any assistant, with a screenshot pasted in if that says it better, and it reads your project's code, logs, requests, metrics and your databases, changes settings, domains and variables, runs backups and deploys, fixes the code itself when a deploy fails (a checkout of its own on the server, the change, a build, a push and the run it starts, followed to the end), and reaches the rest of the dashboard, as you and with your whole role. It asks before changes unless you give it full access, every change is audited as the assistant's, known secrets and recognisable credentials are masked in tool results before your model sees them, and each change comes with a shortcut to where it shows
- Paste a series of screenshots into a project chat to compare them. The preview and the question keep the order you added them.
- Chats are saved: open one again later, from another browser or after a restart, and take over one still running in another tab
- Hand a new deployment's settings to it: pick a repository, and it configures the rest while you press Deploy
- Each release's image and the base images it was built on scanned for known vulnerabilities after the build and daily, offline; the overview says only what you can fix (an upgrade, or a rebuild on a newer base, in one click), and the report sorts the rest into your app's packages, tools the start command runs, development tools shipped with it and the base image
- Request insights that count real visitors apart from bots, with their devices and pages, and every request read as people or bots in one press
- Request history kept for 30 days whether or not anybody has the page open, so "last 7 days" is seven days; the list scrolls back through all of it and says where the record starts
- A request opened whole: who sent it, its address and query, the connection's TLS, every header the proxy logged with credentials withheld, and the log entry itself
- In **Events**, open **Last lines** beside an exit to see what the container printed before it stopped. **Open in Output** takes you to that container's log when it is still available.
- Notifications to Discord, Slack, Microsoft Teams, Mattermost, Telegram, ntfy, Gotify, Pushover, e-mail and webhooks.
  When you add a signed webhook, copy its signing secret before choosing **Done**. If copying
  fails, you can retry while the sheet stays open.
- Host, database, proxy and traffic alerts retry failed channels independently across restarts.
  Each channel's history shows its attempts and when it will try again.
- Commit statuses and preview comments on GitHub, GitLab, Gitea and Forgejo
- Log drains send container output and requests to OpenTelemetry, Grafana Loki or a JSON-lines endpoint.
  A [linked Just Hub](../guides/linking-and-usage.md#connecting-to-just-hub) can set up its own drain with
  your permission. OpenTelemetry can also receive every request as a span under the `traceparent` the ingress sends your app

## Automate it

- The [`jd` command line](../guides/cli.md) and deploy keys for CI: create, configure, deploy, follow, roll back, promote, keep or switch back, maintenance, status, set variables

---

<p align="center"><a href="monitoring.md">← Overview & monitoring</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="docker.md">Docker →</a></p>
