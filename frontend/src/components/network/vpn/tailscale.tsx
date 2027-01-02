"use client"

import { useState } from "react"
import { Explain } from "@/components/explain"
import { Fact } from "@/components/fact-line"
import { External, LockClosed, SignIn } from "@/components/icons"
import { plural, relativeTime } from "@/lib/format"
import type { HeadscaleView, TailscaleView } from "@/lib/types"
import { ChoiceList } from "@/components/choice-row"

import { IdentityHeader } from "@/components/identity-header"
import { SECTION_IDENTITY } from "@/components/network/vpn/tunnel-identity"
import { ProductLogo, ProductLogos } from "@/components/product-logo"
import { MissingThing } from "@/components/missing-thing"
import { Notice } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu, type Verb } from "@/components/verbs"
import { InstallHandoff, usePackageKnown } from "@/components/install-handoff"
import { keyExpiry, keyExpiryTip } from "./record-logic"
import { MachineRow, TailnetMachines, useMachineLayout } from "./tailnet-machines"
import { TailscaleOffers } from "./tailscale-offers"
import { offersReadable, tailnetState } from "./tunnel-reading"

const TAILSCALE_PITCH =
  "Tailscale joins this server to a private network of your devices without opening a port."

/**
 * Where Tailscale is not installed: the install in place where this server's
 * package manager has it, as WireGuard's is one section up, and where to get
 * it where it does not — Debian and Ubuntu carry it only once Tailscale's own
 * repository is added. The block keeps one height while the package manager
 * is asked: the sentence stands, and its button's place is held.
 */
function TailscaleMissing({ onInstalled }: { onInstalled: () => void }) {
  const known = usePackageKnown("tailscale")
  if (known === "known") {
    return (
      <InstallHandoff
        pkg="tailscale"
        products={["tailscale", "headscale"]}
        title="Tailscale is not installed"
        description={`${TAILSCALE_PITCH} Once it is in, sign in once; its peers, exit node and subnet routes appear here.`}
        onInstalled={onInstalled}
        phases={false}
      />
    )
  }
  // The same designed absence the install hand-off draws, so the block does
  // not change shape when the package manager answers; the link's place is
  // held by its skeleton while it is asked.
  return (
    <MissingThing
      size="block"
      reason="not-installed"
      mark={<ProductLogos ids={["tailscale", "headscale"]} />}
      title="Tailscale is not installed"
      step={
        known === "asking" ? (
          <Skeleton className="h-(--control-compact) w-44 rounded-full" />
        ) : (
          <Button size="sm" variant="outline" asChild>
            <a href="https://tailscale.com/download/linux" target="_blank" rel="noreferrer">
              <External className="size-4" />
              tailscale.com/download
            </a>
          </Button>
        )
      }
    >
      {known === "unknown"
        ? `${TAILSCALE_PITCH} This server's package manager does not carry it: add Tailscale's repository, install it, then sign in once.`
        : `${TAILSCALE_PITCH} Install it, then sign in once; its peers, exit node and subnet routes appear here.`}
    </MissingThing>
  )
}

/**
 * This server on its tailnet. It opens as the tunnel above it does: Tailscale's
 * mark, the name this server answers to there, who is online, then its
 * addresses, the tailnet, the control server, the version and when its key
 * expires. A server still waiting to be signed in says so in words and offers
 * the address it is waiting at as the line's command.
 *
 * Under the line: what Tailscale itself reports, what this server offers the
 * tailnet (`TailscaleOffers`), and every other machine with how it is
 * reached (`TailnetMachines`). A Headscale this server runs has the next
 * view to itself.
 */
export function TailscaleBlock({
  tailscale,
  onChanged,
}: {
  tailscale: TailscaleView
  onChanged: () => void
}) {
  // The other VPNs can refresh even when this read fails. Keep the form and
  // its guard mounted against the last real offers until preferences return.
  const [last, setLast] = useState<TailscaleView>()
  const readable = offersReadable(tailscale)
  if (readable && last !== tailscale) setLast(tailscale)
  const offers = readable ? tailscale : last
  return (
    <section aria-label="Tailscale" className="flex min-w-0 flex-col gap-8">
      {tailscale.error ? (
        <Notice title="Tailscale could not be read">{tailscale.error}</Notice>
      ) : !tailscale.installed ? (
        <TailscaleMissing onInstalled={onChanged} />
      ) : (
        <TailnetIdentity tailscale={tailscale} />
      )}
      {offers && (
        <div className="min-w-0 [&>form>div]:max-w-none">
          <TailscaleOffers tailscale={offers} stale={!readable} onChanged={onChanged} />
        </div>
      )}
      {/* A daemon that is not running knows no machine. */}
      {!tailscale.error && (tailscale.running || tailscale.peers.length > 0) && (
        <TailnetMachines machines={tailscale.peers} controlServer={tailscale.controlServer} />
      )}
    </section>
  )
}

function TailnetIdentity({ tailscale }: { tailscale: TailscaleView }) {
  const self = tailscale.self
  const state = tailnetState(tailscale)
  const reports = [...tailscale.warnings, ...tailscale.health]
  const hosted = tailscale.controlServer === "tailscale"
  const verbs: Verb[] = hosted
    ? [
        {
          key: "console",
          label: "Tailscale admin console",
          icon: External,
          run: () =>
            window.open("https://login.tailscale.com/admin/machines", "_blank", "noreferrer"),
        },
      ]
    : []

  return (
    <>
      <IdentityHeader
        label="About this server on the tailnet"
        slot="tailnet-identity"
        className={SECTION_IDENTITY}
        mark="tailscale"
        fallback={LockClosed}
        title={
          <span className="truncate">
            {self ? self.dnsName.replace(/\.$/, "") || self.hostName : "Tailscale"}
          </span>
        }
        state={<Status tone={state.tone} label={state.label} live={state.live} />}
        facts={
          <>
            <Fact>
              <span className="block truncate font-id">
                {self?.tailscaleIps.join(", ") || "no address"}
              </span>
            </Fact>
            {tailscale.tailnet && <Fact>{tailscale.tailnet}</Fact>}
            <Fact product={hosted ? "tailscale" : "headscale"}>
              {hosted ? "Tailscale's coordination" : tailscale.controlUrl}
            </Fact>
            {tailscale.version && <Fact>v{tailscale.version.split("-")[0]}</Fact>}
            {self?.keyExpiry ? (
              <Fact>
                <span className="inline-flex min-w-0 items-center gap-1.5 align-top">
                  <span className="truncate">{keyExpiry(self.keyExpiry).label}</span>
                  {keyExpiryTip(tailscale) && (
                    <Explain label="Disable key expiry for this machine">
                      Tailscale gives every new machine a key that expires, 180 days later by
                      default. When this server&apos;s does, the server drops off the tailnet, and a
                      dashboard or Just Hub reached through it goes with it. Turn off key expiry for
                      it {hosted ? "in the Tailscale admin console" : "on the control server"}, and
                      it never will. This page warns two weeks before it expires.
                    </Explain>
                  )}
                </span>
              </Fact>
            ) : null}
          </>
        }
        command={
          tailscale.authUrl ? (
            <Button size="sm" asChild>
              <a href={tailscale.authUrl} target="_blank" rel="noreferrer">
                <SignIn aria-hidden className="size-3.5" />
                Sign in
              </a>
            </Button>
          ) : undefined
        }
        menu={verbs.length > 0 && <VerbMenu verbs={verbs} label="Tailscale actions" />}
      />

      {reports.length > 0 && (
        <Notice
          title="Tailscale reports"
          tone={tailscale.warnings.some((w) => /key expire/.test(w)) ? "warning" : "default"}
        >
          <ul className="space-y-1" aria-label="Tailscale health">
            {reports.map((report) => (
              <li key={report}>{report}</li>
            ))}
          </ul>
        </Notice>
      )}
    </>
  )
}

/**
 * A Headscale this server runs, as a binary or in a container, read and never
 * changed: where it runs, its users, and its nodes as cards with their key
 * expiry and each node's routes as advertised against approved. Enrolment,
 * keys, approval and policy stay on the control server.
 */
export function Headscale({ headscale }: { headscale: HeadscaleView }) {
  const { ref, wide } = useMachineLayout()
  const online = headscale.nodes.filter((n) => n.online).length
  return (
    <section ref={ref} aria-label="Headscale" className="flex min-w-0 flex-col gap-4">
      <IdentityHeader
        slot="headscale-identity"
        className={SECTION_IDENTITY}
        mark="headscale"
        fallback={LockClosed}
        title="Headscale"
        state={
          headscale.error ? (
            <Status tone="warning" label="Not read" />
          ) : (
            <Status
              tone={online > 0 ? "running" : "stopped"}
              label={`${online} of ${headscale.nodes.length} online`}
            />
          )
        }
        facts={
          <>
            <Fact>
              {headscale.container ? `container ${headscale.container}` : "on this server"} ·{" "}
              {plural(headscale.nodes.length, "node")} · {plural(headscale.users.length, "user")}
            </Fact>
            {headscale.users.length > 0 && (
              <Fact aria-label="Headscale users" className="min-w-0 truncate">
                {headscale.users.map((u) => `${u.name} (${u.nodes})`).join(" · ")}
              </Fact>
            )}
          </>
        }
      />
      {headscale.error && <Notice title="Headscale could not be read">{headscale.error}</Notice>}
      {headscale.nodes.length > 0 && (
        <ChoiceList aria-label="Headscale nodes">
          {headscale.nodes.map((n) => {
            const expiry = n.expiry ? keyExpiry(n.expiry) : undefined
            const expired = Boolean(expiry?.expired)
            const approved = n.routesKnown ? (n.approvedRoutes ?? []) : []
            const pending = n.routesKnown
              ? (n.availableRoutes ?? []).filter((r) => !(n.approvedRoutes ?? []).includes(r))
              : []
            const approvedRoutes = approved.length ? (
              <span>
                Approved routes <span className="font-id">{approved.join(", ")}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">
                {n.routesKnown ? "No approved routes" : "Routes unknown"}
              </span>
            )
            const pendingRoutes = pending.length ? (
              <span className="text-warning">
                awaiting approval <span className="font-id">{pending.join(", ")}</span>
              </span>
            ) : n.routesKnown ? (
              <span className="text-muted-foreground">Nothing awaiting approval</span>
            ) : null
            return (
              <MachineRow
                key={n.id}
                wide={wide}
                logo={<ProductLogo id="headscale" size="sm" />}
                name={n.givenName || n.name}
                line={
                  <>
                    <span className="font-id">{n.ipAddresses[0] ?? "no address"}</span>
                    {[n.user, expiry?.label].filter(Boolean).map((word) => ` · ${word}`)}
                  </>
                }
                readings={[
                  {
                    key: "routes",
                    className: "w-48 whitespace-normal wrap-anywhere",
                    node: approvedRoutes,
                  },
                  {
                    key: "pending",
                    className: "w-56 whitespace-normal wrap-anywhere",
                    node: pendingRoutes,
                  },
                ]}
                narrow={
                  <span className="flex min-w-0 flex-col gap-1 text-xs wrap-anywhere">
                    {pendingRoutes}
                    {approvedRoutes}
                  </span>
                }
                state={
                  <Status
                    tone={expired ? "danger" : n.online ? "running" : "stopped"}
                    label={
                      expired
                        ? "Key expired"
                        : n.online
                          ? "Online"
                          : n.lastSeen
                            ? `Seen ${relativeTime(new Date(n.lastSeen * 1000).toISOString())}`
                            : "Offline"
                    }
                  />
                }
              />
            )
          })}
        </ChoiceList>
      )}
    </section>
  )
}
