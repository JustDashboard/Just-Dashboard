"use client"

import { useSyncExternalStore } from "react"

/** A client link can push just the fragment without firing hashchange. */
export function subscribeHash(onChange: () => void) {
  const navigation = (window as Window & { navigation?: EventTarget }).navigation
  function onEntry(event: Event) {
    // On a traversal Firefox and WebKit reset focus between currententrychange
    // and popstate. Opening a linked screen there would lose its first focus.
    if ((event as Event & { navigationType?: string }).navigationType !== "traverse") onChange()
  }
  navigation?.addEventListener("currententrychange", onEntry)
  window.addEventListener("hashchange", onChange)
  window.addEventListener("popstate", onChange)
  return () => {
    navigation?.removeEventListener("currententrychange", onEntry)
    window.removeEventListener("hashchange", onChange)
    window.removeEventListener("popstate", onChange)
  }
}

const readHash = () => window.location.hash
const noHash = () => ""

export function useLocationHash() {
  return useSyncExternalStore(subscribeHash, readHash, noHash)
}
