<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="frontend/public/brand-logo/just-dashboard-horizontal-blue.svg"><img src="frontend/public/brand-logo/just-dashboard-horizontal.svg" width="300" alt="Just Dashboard"></picture>

# Features

**Everything one Linux server needs, in one private control panel.** Free, with nothing held back for a paid tier.

[README](README.md) · **Features** · [Install](docs/guides/install.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

</div>

[Essentials, Full and Custom](docs/guides/install.md#choose-a-setup) give you different starting
workspaces. Open **Dashboard settings → Features** to add individual pages and choose how many tabs to show.
Use the bookmark beside Search to pin a page or project above the main sidebar groups. Select a
group heading to collapse it. Your browser remembers both choices separately for each account.
On an existing host, [Server migration](docs/guides/install.md#review-one-service-at-a-time) guides
you through managing containers, Compose projects, databases and proxy sites in place.
Open [Virtual machines](docs/features/vms.md) to find existing guests.

<table>
<tr>
<td width="25%" valign="top"><b>Readings and controls</b><br><sub>See what the server is doing through live readings, recorded events and logs. Open the owning controls to review and apply a change.</sub></td>
<td width="25%" valign="top"><b>Private by design</b><br><sub>Root-equivalent power belongs behind Tailscale or an SSH tunnel. The allowlist runs before the login, and every change is audited.</sub></td>
<td width="25%" valign="top"><b>One server, done properly</b><br><sub>No fleet, no cloud account, no AI model or API key required. One <code>docker compose</code> stack that knows its machine.</sub></td>
<td width="25%" valign="top"><b>Free, every feature</b><br><sub>Self-hosted and AGPL-3.0. Every feature is free and stays free.</sub></td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top">
<a href="docs/features/monitoring.md"><img src="docs/readme/overview.png" alt="The server overview"></a>
<h3><a href="docs/features/monitoring.md">Overview & monitoring</a></h3>
Live readings, seven days of history, a server map, capacity forecasts and an optional heartbeat. Follow jobs in Operations and see which alert deliveries need a retry.
</td>
<td width="50%" valign="top">
<a href="docs/features/deployments.md"><img src="docs/readme/deployments.png" alt="Deployment projects"></a>
<h3><a href="docs/features/deployments.md">Deployments</a></h3>
Repositories, images, Compose, 157 templates or a media server stack the dashboard sets up and connects itself, with previews, canaries, one-click rollback, an address under just-dashboard.com for every app and an assistant that can run it for you.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/features/docker.md"><img src="docs/readme/stacks.png" alt="Docker stacks"></a>
<h3><a href="docs/features/docker.md">Docker</a></h3>
Inspect containers, stacks, images, volumes and networks. Reconnect to a running Compose command after closing the tab.
</td>
<td width="50%" valign="top">
<a href="docs/features/databases.md"><img src="docs/readme/databases.png" alt="The database control center"></a>
<h3><a href="docs/features/databases.md">Databases</a></h3>
Nine engines, a SQL editor and assistant, point-in-time recovery and an MCP server for AI clients.
</td>
</tr>
<tr>
<td colspan="2" valign="top">
<h3><a href="docs/features/vms.md">Virtual machines</a></h3>
Find local guests and connected cloud instances. Set up a provider, create or resize a machine, take a snapshot and open its display, serial console or shell. <a href="docs/guides/vms.md">Check provider support</a>.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/features/workspace.md"><img src="docs/readme/terminal.png" alt="Split terminal panes"></a>
<h3><a href="docs/features/workspace.md">Workspace</a></h3>
A terminal that survives restarts, files, full Git and GitHub, live drawings and your own computers in a tab.
</td>
<td width="50%" valign="top">
<a href="docs/features/network.md"><img src="docs/readme/network.png" alt="The network topology"></a>
<h3><a href="docs/features/network.md">Network</a></h3>
Live topology, firewall, WireGuard and Tailscale, DNS, traffic per program and 27 diagnostics.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/features/proxy-tls.md"><img src="docs/readme/proxy.png" alt="The proxy overview"></a>
<h3><a href="docs/features/proxy-tls.md">Proxy & TLS</a></h3>
Every domain nginx or Caddy serves with its app, whether it answers, certificates and a live TLS report.
</td>
<td width="50%" valign="top">
<a href="docs/features/security-backups.md"><img src="docs/readme/backups.png" alt="Backups and what they cover"></a>
<h3><a href="docs/features/security-backups.md">Security & backups</a></h3>
Review host security, fail2ban, CrowdSec and Suricata. Check encrypted backups, restore tests and remote destinations in Recovery.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="docs/features/server-accounts.md"><img src="docs/readme/system-users.png" alt="System users"></a>
<h3><a href="docs/features/server-accounts.md">Server & accounts</a></h3>
Package updates, system users, roles, passkeys, API keys, an audit log and signed updates with prebuilt images.
</td>
<td width="50%" valign="top">
<a href="docs/features/everywhere.md"><img src="docs/readme/command-palette.png" alt="The command palette"></a>
<h3><a href="docs/features/everywhere.md">Everywhere</a></h3>
Ctrl/⌘K search with previews, keyboard shortcuts and a server assistant. On phones, navigation, search and forms
fill the screen, with touch controls and home screen launch where supported.
</td>
</tr>
</table>

<p align="center"><sub>Screenshots show example data at 0.9.1. What changed in each release is in the <a href="CHANGELOG.md">changelog</a>.</sub></p>
