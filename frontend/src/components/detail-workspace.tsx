"use client"

import { createContext, useCallback, useContext, useEffect, useRef } from "react"
import { DetailFrame } from "@/components/detail-frame"
import { Workspace } from "@/components/workspace/workspace"

type Refresh = () => void
const RegisterRefresh = createContext<((refresh: Refresh) => () => void) | null>(null)

/** Keep workspace shortcuts mounted when the selected Docker or GitHub resource changes. */
export function DetailWorkspace({
  name,
  stateKey,
  children,
}: {
  name: string
  stateKey: string
  children: React.ReactNode
}) {
  const current = useRef<Refresh | null>(null)
  const register = useCallback((refresh: Refresh) => {
    current.current = refresh
    return () => {
      if (current.current === refresh) current.current = null
    }
  }, [])
  return (
    <Workspace
      name={name}
      stateKey={stateKey}
      refresh={() => current.current?.()}
      search={false}
      rows={false}
    >
      <RegisterRefresh.Provider value={register}>
        <DetailFrame>{children}</DetailFrame>
      </RegisterRefresh.Provider>
    </Workspace>
  )
}

/** The active detail owns which readings to fetch again, including secondary tabs. */
export function useDetailRefresh(refresh: Refresh) {
  const register = useContext(RegisterRefresh)
  useEffect(() => register?.(refresh), [register, refresh])
}
