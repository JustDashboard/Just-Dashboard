"use client"

import { useEffect, useId, useRef, useState } from "react"
import Link from "next/link"
import { Check, Copy, Eye, EyeOff } from "@/components/icons"
import type { DbConnection } from "@/lib/types"
import { FlowActions, FlowPanel, FlowPanelBody, FlowPanelHeader } from "@/components/flow"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Field, FormFact, FormFacts } from "@/components/form"
import { engineFor, sectionHref } from "@/components/database/engine"
import { EngineMark } from "@/components/database/kit"
import { SidePanelFooter, useInSidePanel } from "@/components/side-panel"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { useCopy } from "@/hooks/use-copy"

export type CreatedDatabase = { connection: DbConnection; url: string; reference?: string }

/** The connection is only offered after adoption and a fresh ping both succeeded. */
export function DatabaseReady({
  created,
  target = "host",
  canConnect = true,
  onConnect,
  onReset,
}: {
  created: CreatedDatabase
  target?: "host" | "container"
  canConnect?: boolean
  onConnect?: (connection: DbConnection, url: string) => void
  onReset: () => void
}) {
  const id = useId()
  const heading = useRef<HTMLSpanElement>(null)
  const inSheet = useInSidePanel()
  const [revealed, setRevealed] = useState(false)
  const { copy, copied } = useCopy()
  const { connection } = created
  const engine = engineFor(connection)
  const address = connection.host
    ? `${connection.host}${connection.port ? `:${connection.port}` : ""}`
    : undefined

  useEffect(() => {
    // Create has left the page. Respect a move to another control while it ran.
    if (document.activeElement === document.body) heading.current?.focus()
  }, [])

  const title = (
    <span
      ref={heading}
      tabIndex={-1}
      className="flex min-w-0 items-center gap-2.5 focus-ring-inset"
    >
      <EngineMark engine={engine} size="sm" />
      <span className="min-w-0 wrap-anywhere whitespace-normal">{connection.name} is ready</span>
    </span>
  )
  const state = <Status tone="running" label="Accepting connections" />
  const details = (
    <>
      <FormFacts>
        <FormFact label="Engine">{engine.label}</FormFact>
        {address && (
          <FormFact label="Host" mono>
            <span className="block wrap-anywhere whitespace-normal">{address}</span>
          </FormFact>
        )}
        {connection.database && (
          <FormFact label="Database" mono>
            <span className="block wrap-anywhere whitespace-normal">{connection.database}</span>
          </FormFact>
        )}
      </FormFacts>
      <Field
        label="Connection string"
        htmlFor={id}
        className="@container/input-actions"
        hint={
          target === "container"
            ? "The app connects over its private network. The saved reference follows replacement containers."
            : onConnect
              ? "Use this address for an app running directly on this server."
              : "Use this address on the host. For an app in Docker, choose Add database during project setup."
        }
      >
        <InputGroup>
          <InputGroupInput
            id={id}
            type={revealed ? "text" : "password"}
            readOnly
            autoComplete="off"
            spellCheck={false}
            value={created.url}
            className="font-mono"
          />
          <InputGroupAddon align="inline-end" className="gap-0 p-0">
            <InputGroupButton
              aria-label={revealed ? "Hide connection string" : "Reveal connection string"}
              aria-controls={id}
              className="pointer-coarse:min-w-11"
              onClick={() => setRevealed(!revealed)}
            >
              {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </InputGroupButton>
            <InputGroupButton
              aria-label="Copy connection string"
              className="pointer-coarse:min-w-11"
              onClick={() => copy(created.url, "Connection string copied")}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              Copy
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </Field>
    </>
  )
  const open = <Link href={sectionHref(connection.id)}>Open in Databases</Link>
  const actions = onConnect ? (
    <>
      <Button variant="outline" asChild>
        {open}
      </Button>
      <Button
        disabled={!canConnect}
        onClick={() => onConnect(connection, created.reference || created.url)}
      >
        Use this database
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" className="max-sm:w-full" onClick={onReset}>
        Create another
      </Button>
      <Button className="max-sm:w-full" asChild>
        {open}
      </Button>
    </>
  )

  if (inSheet) {
    return (
      <Panel plain className="animate-rise">
        <PanelHeader title={title} actions={state} />
        <PanelBody className="space-y-4">{details}</PanelBody>
        <SidePanelFooter>{actions}</SidePanelFooter>
      </Panel>
    )
  }

  return (
    <FlowPanel className="w-full max-w-3xl animate-rise xl:max-h-full">
      <FlowPanelHeader title={title} actions={state} className="shrink-0" />
      <FlowPanelBody className="space-y-4 xl:min-h-0 xl:overflow-y-auto">{details}</FlowPanelBody>
      <FlowActions className="shrink-0 max-sm:[&>div]:w-full">{actions}</FlowActions>
    </FlowPanel>
  )
}
