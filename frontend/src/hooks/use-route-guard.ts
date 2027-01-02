"use client"

import { useEffect, useEffectEvent } from "react"
import { useRouter } from "next/navigation"
import { CONFIRMED_TRAVERSAL, holdTraversal, isOverlayBack } from "@/hooks/use-phone-overlay"
import { guardLinks } from "@/lib/link-guard"
import { notify } from "@/lib/toast"

type Leaves = (to: URL, link?: HTMLAnchorElement) => boolean

/** A reload, close or cross-document trip belongs to the browser. */
export function useUnloadGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", ask)
    return () => window.removeEventListener("beforeunload", ask)
  }, [dirty])
}

/** Back and Forward move to a particular entry, even when two entries
 * have the same address. Never push a copy and lose the forward history. */
export function guardHistory(leaves: Leaves, ask: (resume: () => Promise<void>) => void) {
  const navigation = (
    window as Window & {
      navigation?: EventTarget & {
        traverseTo(key: string, options: { info: symbol }): { committed: Promise<unknown> }
      }
    }
  ).navigation
  if (!navigation?.traverseTo) return
  const traverse = (event: Event) => {
    const move = event as Event & {
      navigationType: string
      destination: { key: string; url: string; sameDocument: boolean }
      info?: unknown
    }
    if (move.defaultPrevented || !move.cancelable || move.navigationType !== "traverse") return
    if (move.info === CONFIRMED_TRAVERSAL || isOverlayBack(move)) return
    const { key, url, sameDocument } = move.destination
    if (!sameDocument || !key || !url || !leaves(new URL(url))) return
    holdTraversal(move)
    ask(async () => {
      await navigation.traverseTo(key, { info: CONFIRMED_TRAVERSAL }).committed
    })
  }
  navigation.addEventListener("navigate", traverse)
  return () => navigation.removeEventListener("navigate", traverse)
}

function leavesPage(to: URL) {
  return to.origin === window.location.origin && to.pathname !== window.location.pathname
}

/** The editor owns its question and whether to keep, review or discard.
 * The pending action carries the destination, never the edited value. */
export function useRouteGuard(
  active: boolean,
  onLeave: (go: () => void) => void,
  leaves: Leaves = leavesPage,
) {
  const router = useRouter()
  const leaving = useEffectEvent(leaves)
  const ask = useEffectEvent(onLeave)
  useEffect(() => {
    if (!active) return
    const matches: Leaves = (to, link) => leaving(to, link)
    const links = guardLinks(matches, (href, proceed) => ask(proceed ?? (() => router.push(href))))
    const history = guardHistory(matches, (resume) =>
      ask(() => {
        void resume().catch((error) => notify.error("Could not return to that page", error))
      }),
    )
    return () => {
      links()
      history?.()
    }
  }, [active, router])
}
