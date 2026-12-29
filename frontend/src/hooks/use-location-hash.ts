"use client"

import { useSyncExternalStore } from "react"

/** A client link can push just the fragment without firing hashchange. */
export function subscribeHash(onChange: () => void) {
  const navigation = (window as Window & { navigation?: EventTarget }).navigation
  navigation?.addEventListener("currententrychange", onChange)
  window.addEventListener("hashchange", onChange)
  window.addEventListener("popstate", onChange)
  return () => {
    navigation?.removeEventListener("currententrychange", onChange)
    window.removeEventListener("hashchange", onChange)
    window.removeEventListener("popstate", onChange)
  }
}

const readHash = () => window.location.hash
const noHash = () => ""

export function useLocationHash() {
  return useSyncExternalStore(subscribeHash, readHash, noHash)
}
