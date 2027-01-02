# Network

See what the server's links and tunnels carry, what the firewall admits and where a connection stops.

<a href="../readme/network.png"><img src="../readme/network.png" alt="The network topology from the uplink and tunnels through the server to its Docker networks"></a>

<p align="center"><sub><b>Topology</b> — the server's links and their live traffic</sub></p>

## What you get

- Live rates for devices, tunnels and Docker networks. **Paths in use** counts the flows the server is tracking
- Interfaces, bridges, VLANs, namespaces and routing. In **Routing**, choose IPv4 or IPv6 for the lookup and to see that family's **Policy rules** first. Without a target, **Routes** shows both families
- Firewall, port forwarding, NAT, rate limits and blocklists. On a phone, switch between
  **Rules**, **Activity** and **Defaults** without losing staged rules or edits to the defaults
- In **Gateway**, review **What saving does** before saving a port forward or NAT entry.
  Each edit starts a new check. If the check fails, you can retry without losing your edits.
  Turning on forwarding checks the draft again and leaves it open for you to save.
  If someone changes an entry while you edit it, reopen it to review the change before
  saving or removing it.
- A link or **Search** asks before you leave the firewall with staged rules or changes to
  **Defaults**. **Keep editing** keeps both. You get the same choice for unsaved changes to
  forwarding, Tailscale routes, DNS resolvers and host records, including when you open
  a connected engine from **DNS → Services**. If you have just connected an engine,
  **Keep editing** keeps the new connection and your unfinished DNS changes.
- Closing a rate limit, blocklist, exception or trusted address asks before losing what you entered
- In **DNS → Settings**, resolver and host record edits survive a switch to read-only.
  **Discard** stays available and **Save** waits until editing resumes. Saving checks for
  overlaps again if you edit a record or the page detects a change to `/etc/hosts`.
- If the link's profile changes while you edit **Split DNS**, **Use the latest profile**
  updates untouched fields and keeps your edits. Resolve each conflict with **Keep my draft**
  or **Use current value** before applying.
- Closing **Split DNS** asks before discarding edits even if the link becomes read-only.
  **Search** also protects unsaved changes to split DNS, a DNS connection or an owned setup.
  After **Discard**, you get a separate choice for any unsaved DNS settings underneath.
- In **VPN**, opening a tunnel's **History** asks before discarding Tailscale edits. The save
  bar takes you back to an invalid route. If a refresh fails, your draft stays beside the last
  known offers until **Refresh VPN** or the next automatic check reads them again.
- WireGuard and Tailscale, DNS and ad-blocking. Connected DNS engines show whether access is read-only or allows reviewed changes
- Egress groups with failover. Review the members, traffic, probes and recovery settings before creation. A new group measures its paths and leaves traffic on its current route until you enable the group
- Reserve subnets for Docker networks and WireGuard in **Address planning**. **Coverage unknown** warns that an unread allocation may overlap a block shown as free
- Traffic per device, program and container, plus speed limits and SQM. On a phone, switch the chart between devices to compare the same time window
- Tap the missed count under **Programs** to see which connections the rates exclude and whether Socket history is recording.
- On a phone, open an address in **Connections** and tap **…** for a full-screen list of tools.
  **Reverse lookup** opens the DNS tool with the address filled in.
- 27 diagnostics, packet captures, connection paths, drift and saved runs, and reachability checks from probe agents you enrol elsewhere. **Save this result** keeps an existing measurement. **Run and save** takes a new one

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/network-firewall.png"><img src="../readme/network-firewall.png" alt="The firewall drawn from the internet through its rules to the services it allows"></a>
<p align="center"><b>Firewall</b><br><sub>What gets in, and what stops it</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/network-vpn.png"><img src="../readme/network-vpn.png" alt="A WireGuard tunnel with its peers and its internet exit, with Tailscale as the view beside it"></a>
<p align="center"><b>VPN</b><br><sub>WireGuard and Tailscale, peer by peer</sub></p>
</td>
</tr>
</table>

<a href="../readme/network-tools.png"><img src="../readme/network-tools.png" alt="The diagnostics page with DNS, ping, traceroute, port checks and more"></a>

<p align="center"><sub><b>Diagnostics</b> — find a fault from the server's side of it</sub></p>

---

<p align="center"><a href="workspace.md">← Workspace</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="proxy-tls.md">Proxy & TLS →</a></p>
