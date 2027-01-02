# Tailnet shares: a loopback port opened from another machine

A container published on `127.0.0.1` is reachable from this server alone. That is the right default,
and the one the dashboard's own starting points and every deployment use, but its address is no use to
a browser anywhere else: the Docker pages used to link `http://127.0.0.1:<port>`, which opens the
reader's own computer when the dashboard is reached over Tailscale or any other way. A **share** puts
one such port on the host's tailnet, the way a pull request preview is published
([tailnet-only deployments](../deployments/tailnet-apps.md)), and nowhere else.

`internal/tailnetshare` owns it; `api/handlers_docker_tailnet_shares.go` mounts its routes, adapts
`selfcfg.TailnetServe` to it and starts its follower.

## The arrangement

```
browser on the tailnet ──https://<node>.<tailnet>.ts.net:22000──▶ tailscaled (tailscale serve)
        ──http://127.0.0.1:22000──▶ the share's front (gate Caddy or host nginx, loopback only)
        ──http://127.0.0.1:43589──▶ the container's own loopback publication
```

- **The port** is the lowest free one of the share range, **22000–22999**
  (`selfcfg.TailnetSharePortMin`/`Max`), beside the previews' 21000–21999: free means no share holds
  it, tailscale serves nothing on it (whatever that is), and nothing on the host answers at
  `127.0.0.1` on it, since the front will. `UNIQUE(port)` in `tailnet_shares` is the authority. The
  free-port policy reserves the range on a tailnet address, as it does the previews' (`previewCheck`).
- **The front** is the same front a preview's address has (`proxysvc.TailnetGateRoute`, written by
  `ApplyTailnetGate` on host nginx or the dashboard's loopback Caddy, whichever this host's tailnet
  fronts use), named `just-dashboard-share-<id>.conf` (`proxysvc.TailnetShareRouteName`). It never
  checks anybody (`ValidateTailnetGate` refuses a check on a share's front): the tailnet is the fence.
  It exists because the address is a port of the node's MagicDNS name, which may be the name the
  dashboard is reached by, and a browser sends the dashboard's session cookie to every port of it; the
  front takes the dashboard's cookies out ([the dashboard's session
  cookie](../deployments/tailnet-apps.md#the-dashboards-session-cookie)). The name is reserved like a
  deployment's route (`reservedRouteName`): the Proxy page cannot create, rename onto or away from it.
- **The mapping** is `tailscale serve --bg --https=<port> http://127.0.0.1:<port>` (`--http` on a
  tailnet without HTTPS certificates), read back, refused or withdrawn when funnelled, and never
  written over a port served with anything else (`selfcfg.TailnetServe.Publish`).

Making a share is all or nothing: a front that cannot be written, a publish that fails or a record that
cannot be written takes back what was done before it, so a failed share leaves no row, front or mapping.

## What may be shared

`POST /docker/tailnet-shares {containerId, hostPort}` shares a **running** container's TCP publication
on `127.0.0.1:<hostPort>` (not `::1`, which the front cannot forward to; not a port on every interface,
which is reachable already). Refused:

| Refusal | Answer |
| --- | --- |
| Tailscale not installed, stopped or signed out on the host | `409 tailnet_unavailable`, with `selfcfg.DetectTailscale`'s sentence |
| Not a running container, or not one of its loopback publications | `422 not_loopback` |
| The dashboard's own Compose project, its tailnet gate or a Compose project whose ownership could not be checked (`refuseTailnetShare`). `selfupdate.Service.ProtectsProject` checks a fresh listing even with Compose overrides, a missing checkout or ambiguous backend mounts | `403 tailnet_share_refused` |
| A deployment whose live release keeps visitors out at its front: a password on one of its domains, or a tailnet address that admits only the people it names (`deploy.OrchestrationStore.LiveAccessRule`). The share's front forwards to the container itself, past that check | `403 tailnet_share_refused`, with the rule in a sentence |
| Every port of the range in use | `409 tailnet_ports_exhausted` |
| The chosen port served by something else between the read and the write | `409 tailnet_port_taken` |
| tailscale, the proxy or the store failing | `502 tailnet_share_failed`, with the reason |

Asking again for a port that is already shared returns that share, pointed at the publication asked
about and put back on the tailnet if it was off.

## Following the container

A share names its container by what survives the container being created again (`FollowKey`): a
deployment's environment (`io.just-dashboard.environment-id` on a managed container), whose every release
is a new container on a new port; a Compose service (`compose:<project>/<service>`); otherwise its name.
With the port inside the container (`container_port`) that is the share's identity,
`UNIQUE(follow_key, container_port)`.

`Service.Run` runs from `Server.Start`, after the deploy engine: a **sweep** first, then a **pass** two
seconds after each container start, stop, kill, removal, rename or pause in Docker's event stream
(debounced, so a release's start and stop are one pass), and one a minute for whatever a reconnected
stream missed. A pass, for each share:

- the container it follows is the running one with its key that publishes its port on `127.0.0.1`
  and that may still be shared: the refusals above are asked again every pass, so a deployment that
  gains a password or a list of who may open it has its share taken off the tailnet once that release
  is live, with the refusal as the share's reason, and back on when the rule goes.
  While a release runs beside its predecessor there are two, and the one already followed is kept
  until it goes; otherwise the newest.
- found: the front is pointed at that container's publication when it moved, and the mapping put back
  when it is missing (over a front written again, since what took the mapping may have taken the front).
  A port tailscale now serves with something else is left alone and the share says so.
- not found: the mapping is withdrawn and the share kept, off the tailnet, with the reason. Docker hands
  a freed host port to the next container that asks, so a share that kept its mapping could forward its
  address to some other container; withdrawing it closes that window to the two-second debounce after
  the event. The share comes back when a container it follows publishes the port again.

If the pass cannot list running containers or read the serve config, it changes nothing. If the
separate check for the dashboard's own project fails, it refuses that Compose candidate and tries
again on the next pass.

**The sweep** at start withdraws a plain loopback mapping in the share range that no share vouches for
(no row, or the row's port is not the mapping's upstream): a crash between a publish and its record, or
a removal that never finished. A mapping that is not a plain loopback proxy (a directory, a funnel, text,
a raw forwarder) is the operator's and is never touched, nor is any port outside the range: the previews'
sweep owns 21000–21999 and this one 22000–22999, so neither judges the other's mappings against a table
that does not list them.

## Routes

| Route | Capability | Audit |
| --- | --- | --- |
| `GET /docker/tailnet-shares` → `{status, shares}` | read | — |
| `POST /docker/tailnet-shares` | `system.admin` | `docker.tailnet.share` (container, host port, tailnet port, URL) |
| `DELETE /docker/tailnet-shares/{id}` | `system.admin` | `docker.tailnet.unshare` |

Making or removing a share writes the host's proxy and its tailscale serve config, so it is an
administrator's, as the Proxy page is. Removing one withdraws only its own mapping (one whose upstream
is its own port; a mapping the operator re-pointed is left), removes its front and deletes its row.
`status` is `selfcfg.DetectTailscale`, kept 15 seconds so the poll of every port tag does not run the CLI
each time. A wipe uninstall takes every share away with its front (`Teardown.WithdrawShares`), before the
gate Caddy goes; an uninstall that keeps the deployments keeps the shares, as it keeps the previews.

## The pages

The port tags on the Docker containers list and a container's company (`PortTag`, `PortList` in
`components/docker/exposure.tsx`) draw a TCP port on `127.0.0.1` as a button, not a link, unless the page
was opened on this server itself (`onThisServer`: `localhost`, `127.x`, `::1`, an SSH tunnel included),
where the 127.0.0.1 link still reaches it. The button opens a popover that says why the address is
this server's alone and offers **Share on tailnet** (an administrator), says Tailscale is not running (and
that an SSH tunnel still works), or, once shared, gives the tailnet address as a plain link (same tab,
as links are) with **Stop sharing**. A shared port wears a link glyph. The shares are one poll for the
whole page (`useTailnetShares`, key `/docker/tailnet-shares`). A Compose stack's service table shows published ports
as labels in `stack-services-table.tsx`. Sharing is offered on the container.

## Verification

Unit: `tailnetshare` against fakes of tailscale, the proxy and Docker over a real store — a share through
its front, never straight to the container (`TestShareServesTheContainerThroughItsFront`); what is refused
and that a refusal changes nothing; a failed publish leaving nothing behind; a deployment's releases
followed, the predecessor kept while it runs, the share withdrawn when its container is gone and a port
reused by another container not followed (`TestAShareFollowsItsContainerAcrossReleases`); a container
refused after it was shared parked with the refusal and back when it lifts
(`TestAShareWhoseContainerIsRefusedNowIsParkedWithTheReason`); `deploy` — a password on a domain and a
named tailnet list read as access rules (`TestAPasswordOnADomainIsAnAccessRule`, the tailnet-only
activation tests); `netsec` — the boundary check counting and policing the share range; removal
withdrawing only its own mapping; the sweep withdrawing only unvouched loopback mappings in its range.
`proxysvc` — the share's front on both proxies, never a gate, its name reserved
(`TestASharedPortsFrontIsAFrontAndNothingElse`). `selfcfg` — the ranges checked before argv. `store` —
the table on a fresh install and its two unique constraints. `bun test` — `onThisServer` and `shareOf`. Browser (`docker-tailnet-share.spec.ts`, the page opened under a name
Chromium maps to the suite's server): no `127.0.0.1` link from elsewhere, the offer, share and stop
sharing, the tailnet address a plain link, the sentence without Tailscale, and the link kept on this
server.

Not verified here: a real tailnet. As for previews, no tailnet is available on the development host, and
`tailscale serve` is exercised through its recorded status shapes.
