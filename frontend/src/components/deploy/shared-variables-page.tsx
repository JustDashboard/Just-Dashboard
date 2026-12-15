"use client"

import { Page, PageContext } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { SharedVariables } from "@/components/deploy/shared-variables"
import { sharedCount } from "@/components/deploy/shared-variables-reading"

/**
 * The server's shared variables, under Deployments. The list is the one a
 * project's Variables settings draws (`SharedVariables`), with the count on
 * its head; each row says who reads it and what is not live yet.
 */
export function SharedVariablesPage() {
  return (
    <Page>
      <PageContext back={{ href: "/deploy", label: "Deployments" }} title="Shared variables" />
      <SharedVariables
        scope={{ kind: "server" }}
        frame={({ variables, actions, body }) => (
          <Panel plain>
            <PanelHeader
              title="Server variables"
              actions={
                <span className="flex flex-wrap items-center gap-3">
                  {variables && variables.length > 0 && (
                    <span className="numeric text-hint text-muted-foreground">
                      {sharedCount(variables)}
                    </span>
                  )}
                  {actions}
                </span>
              }
            />
            <PanelBody>{body}</PanelBody>
          </Panel>
        )}
      />
    </Page>
  )
}
