"use client"

import { useEffect } from "react"
import type { Fail2banStatus } from "@/components/security/intrusion-model"
import { useViewState } from "@/lib/view-state"

/**
 * How many each jail held the last time fail2ban's status was read, kept
 * as the page's engines are (`security.intrusion.engines`). A jail's page
 * waits on that many rows for its bans before the status answers (D11):
 * the bans are asked for only once the status names the jail, and three
 * guessed rows moved Policy and What it does as the table took its height.
 * Written wherever the status is read, Intrusion's page and a jail's, so a
 * jail opened from Intrusion already knows.
 */
export function useRememberedBans(status?: Fail2banStatus): Record<string, number> {
  const [remembered, remember] = useViewState<Record<string, number>>(
    "security.fail2ban.banned",
    {},
  )
  const held = status?.jails?.map((jail) => [jail.name, jail.currentlyBanned] as const)
  const key = held ? JSON.stringify(held) : undefined
  useEffect(() => {
    if (key === undefined) return
    remember(Object.fromEntries(JSON.parse(key) as [string, number][]))
  }, [key, remember])
  return remembered
}
