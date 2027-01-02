"use client"

import { InOut } from "@/components/in-out"
import type { NetworkLink } from "@/lib/types"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Cidr } from "@/components/address"
import { LinkMark, OWNER_LABEL, kindLabel } from "@/components/network/marks"
import {
  describeDevice,
  deviceHref,
  deviceState,
  groupDevices,
  primaryDeviceAddress,
} from "./device-facts"

export { GROUPS } from "./device-facts"

/**
 * A card's second line as a box of the line's own height, set on the top of
 * its line: its height then does not depend on which fonts stand in it.
 */
export const SECOND_LINE =
  "inline-flex h-lh max-w-full min-w-0 items-center gap-2 align-top @max-3xs/choice:h-auto @max-3xs/choice:flex-wrap @max-3xs/choice:gap-y-1"

/**
 * Every device, grouped by what it is for. Each row opens the device's page
 * (its traffic, its addresses, its settings), so each is a lit card (§16):
 * the mark it was made by, its name and kind, a primary address with the
 * number of others, and its in and out live. A row's edge takes its role's
 * hue, the same hue the topology's lane gives it.
 */
export function DeviceList({
  links,
  everything,
  query,
}: {
  links: NetworkLink[]
  everything: boolean
  query: string
}) {
  const groups = groupDevices(links, { everything, query })

  if (groups.length === 0) {
    return (
      <p className="py-6 text-body text-muted-foreground">
        {query.trim() ? `Nothing matches “${query}”.` : "No devices to show."}
      </p>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-8">
      {groups.map((group) => (
        <Panel key={group.key}>
          <PanelHeader
            title={group.title}
            actions={
              <span className="numeric text-hint text-muted-foreground">
                {group.members.length}
              </span>
            }
          />
          <PanelBody>
            <ChoiceList>
              {group.members.map((link) => (
                <DeviceRow key={link.name} link={link} />
              ))}
            </ChoiceList>
          </PanelBody>
        </Panel>
      ))}
    </div>
  )
}

function DeviceRow({ link }: { link: NetworkLink }) {
  const state = deviceState(link)
  const address = primaryDeviceAddress(link.addresses)
  const longAddress = address?.cidr.includes(":") && !state.up
  const unjoined = link.dockerJoin === "unresolved" || link.dockerJoin === "unknown"
  return (
    <ChoiceRow
      className="@max-2xs/choice:gap-x-1.5 @max-2xs/choice:px-2"
      // The role is said by the Tag and the section, not by a tick under the mark.
      leading={<LinkMark link={link} />}
      title={
        // One line high: a tag that does not fit beside the name goes whole
        // rather than being cut through its word.
        <span className="flex max-h-lh min-w-0 flex-wrap items-center gap-x-2 overflow-hidden @max-3xs/choice:max-h-none">
          <span className="truncate font-id @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal">
            {link.name}
          </span>
          {!state.up && (
            <Status tone={state.tone} label={state.label} className="shrink-0 @2xl/choice:hidden" />
          )}
          <Tag className={!state.up ? "@max-2xl/choice:hidden" : undefined}>{kindLabel(link)}</Tag>
          {link.managed && (
            <Tag className={!state.up ? "@max-2xl/choice:hidden" : undefined}>made here</Tag>
          )}
        </span>
      }
      verb={`Open ${link.name}`}
      description={
        // One height whether it holds a mono address or "no address": a mono
        // word raised the line a pixel, so a card with an address was taller.
        <span
          className={
            longAddress
              ? "inline-flex max-w-full flex-wrap items-center gap-x-2 align-top whitespace-normal"
              : SECOND_LINE
          }
        >
          {address ? (
            <>
              <Cidr
                cidr={address.cidr}
                className={
                  longAddress
                    ? "min-w-0 wrap-anywhere"
                    : "min-w-0 truncate @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal"
                }
              />
              {link.addresses.length > 1 && (
                <span className="numeric shrink-0">+{link.addresses.length - 1}</span>
              )}
            </>
          ) : !unjoined ? (
            "no address"
          ) : null}
          {unjoined && (
            <span className="truncate text-warning @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal">
              {describeDevice(link, OWNER_LABEL)}
            </span>
          )}
        </span>
      }
      trailing={
        <span className="flex items-center gap-4">
          <InOut rx={link.rxRate} tx={link.txRate} unit="rate" layout="stacked" />
          <Status
            tone={state.tone}
            label={state.label}
            className="hidden w-20 @2xl/choice:inline-flex"
          />
        </span>
      }
      href={deviceHref(link.name)}
    />
  )
}
