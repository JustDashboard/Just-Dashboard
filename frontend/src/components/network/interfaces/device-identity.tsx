"use client"

import { Explain } from "@/components/explain"
import { useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { ArrowUp, LockClosed } from "@/components/icons"
import { del, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { NetworkLink } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"

import { IdentityHeader } from "@/components/identity-header"
import { Fact, FactLine } from "@/components/fact-line"
import { Status, StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { LinkMark, OWNER_LABEL, ROLE_LABEL, kindLabel } from "@/components/network/marks"
import { describeDevice, deviceState } from "./device-facts"

/**
 * The line a device's page opens on, laid out as a project's header: the
 * mark of what made it, its name as the kernel spells it, whether it is up,
 * then what it is and who keeps it. Setting a device up is the one
 * command the line shows, and only for a device that is down; setting one
 * down and deleting it can cost the operator the server, so they are words
 * in the menu, held with the guard's own sentence under them when the server
 * would refuse.
 */
export function DeviceIdentity({
  link,
  onChanged,
  onDeleted,
  onOpenNamespace,
}: {
  link: NetworkLink
  onChanged: () => void
  onDeleted: () => void
  onOpenNamespace: (kind: "named" | "container", name: string) => void
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const destructive = admin && can("destructive")
  const { confirm, dialog } = useConfirm({ refresh: onChanged }, link)
  const [busy, setBusy] = useState(false)
  const state = deviceState(link)
  const name = encodeURIComponent(link.name)

  const setUp = async () => {
    setBusy(true)
    try {
      await post(`/network/links/${name}/up`)
      notify.success(`${link.name} is up`)
      onChanged()
    } catch (err) {
      notify.error(`${link.name}: not changed`, err)
    } finally {
      setBusy(false)
    }
  }
  const setDown = () =>
    confirm((link) => ({
      title: `Set ${link.name} down`,
      confirmLabel: "Set down",
      description: (
        <p>
          Everything on <span className="font-id">{link.name}</span> stops until it is set up again
          {link.managed
            ? "."
            : ", and a device the dashboard did not make comes back up at the next boot."}
        </p>
      ),
      action: async () => {
        await post(`/network/links/${name}/down`)
        notify.success(`${link.name} is down`)
        onChanged()
        return "reported"
      },
    }))
  const remove = () =>
    confirm({
      title: `Delete ${link.name}`,
      confirmLabel: "Delete",
      description: (
        <p>
          The device goes now and is not made again at boot. Anything using{" "}
          <span className="font-id">{link.name}</span> (a bridge port, a route, a container) loses
          it.
        </p>
      ),
      action: async () => {
        await del(`/network/links/${name}`)
        notify.success(`${link.name} deleted`)
        onDeleted()
        return "reported"
      },
    })

  const inside = link.peerNamespace
    ? ({ kind: "named", name: link.peerNamespace } as const)
    : link.container
      ? ({ kind: "container", name: link.container } as const)
      : undefined
  const destinations: MenuVerb[] = []
  if (inside) {
    destinations.push({
      key: "namespace",
      label:
        inside.kind === "named"
          ? `Open namespace ${inside.name}`
          : `Open ${inside.name}’s namespace`,
      run: () => onOpenNamespace(inside.kind, inside.name),
    })
  }
  if (admin && link.container) {
    destinations.push({
      key: "investigate",
      label: `Investigate a connection from ${link.container}`,
      href: `/network/investigate?container=${encodeURIComponent(link.container)}`,
      internal: true,
    })
  }
  const changes: MenuVerb[] = []
  if (destructive && link.adminUp) {
    changes.push({ key: "down", label: "Set down", disabled: !!link.guard, run: setDown })
  }
  if (destructive && link.managed) {
    changes.push({
      key: "delete",
      label: "Delete",
      danger: true,
      disabled: !!link.guard,
      run: remove,
    })
  }

  return (
    <>
      <IdentityHeader
        slot="device-identity"
        label={`About ${link.name}`}
        logo={<LinkMark link={link} size="md" />}
        title={<span className="truncate font-id">{link.name}</span>}
        state={
          <>
            {busy ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <StatusDot tone="notice" />
                <TextShimmer>Setting up…</TextShimmer>
              </span>
            ) : (
              <Status tone={state.tone} label={state.label} />
            )}
            {link.guard && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <LockClosed aria-hidden className="size-3" />
                Guarded
                <Explain label={`Why ${link.name} is guarded`}>{link.guard}</Explain>
              </span>
            )}
          </>
        }
        facts={
          // One line at every width, so the line is as tall with a device on
          // it as while it waits for one. The address total opens Addresses
          // from the traffic view.
          <FactLine nowrap className="h-lh w-full">
            <Fact className="shrink-0!">{ROLE_LABEL[link.role]}</Fact>
            {kindLabel(link).toLowerCase() !== ROLE_LABEL[link.role].toLowerCase() && (
              <Fact className="shrink-0!">{kindLabel(link)}</Fact>
            )}
            {link.managed && <Fact className="shrink-0!">made here</Fact>}
            <Fact>{describeDevice(link, OWNER_LABEL)}</Fact>
          </FactLine>
        }
        command={
          admin && !link.adminUp ? (
            <Button size="sm" pending={busy} disabled={busy} onClick={() => void setUp()}>
              <ArrowUp aria-hidden />
              Set up
            </Button>
          ) : undefined
        }
        menu={
          destinations.length || changes.length ? (
            <VerbMenu
              label={`More for ${link.name}`}
              phoneTitle={destinations.length ? link.name : undefined}
              groups={[destinations, changes]}
              contentClassName="[--menu-min:--spacing(52)]"
              note={changes.length ? link.guard : undefined}
            />
          ) : (
            false
          )
        }
      />
      {dialog}
    </>
  )
}

/** The line while the devices are being read: the same line, its name known, "Reading…" for its state, the rest bones. */
export function DeviceIdentityLoading({ name }: { name: string }) {
  return (
    <IdentityHeader
      loading
      slot="device-identity"
      title={<span className="truncate font-id">{name}</span>}
      // What the line is doing is said, as a state word, until it has one.
      state={<TextShimmer className="text-xs font-medium">Reading…</TextShimmer>}
      // The menu's place: a bridge's long name breaks where it leaves off on a
      // narrow phone, and one that broke when it arrived moved the page.
      menu
    />
  )
}
