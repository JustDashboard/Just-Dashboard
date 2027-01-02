"use client"

import { Page, PageContext } from "@/components/page"
import { Fact } from "@/components/fact-line"
import { Linked } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { SharedVariables } from "@/components/deploy/shared-variables"
import { sharedCount } from "@/components/deploy/shared-variables-reading"

/**
 * The server's shared variables, under Deployments. The list is the one a
 * project's Variables settings draws (`SharedVariables`), with the count on
 * its head; each row says who reads it and what is not live yet.
 */
export function SharedVariablesPage() {
  return (
    <Page rise>
      <PageContext back={{ href: "/deploy", label: "Deployments" }} title="Shared variables" />
      <SharedVariables
        scope={{ kind: "server" }}
        frame={({ variables, failed, actions, body }) => (
          <>
            <IdentityHeader
              slot="panel-header"
              label="About server variables"
              title="Shared variables"
              fallback={Linked}
              oneLine
              loading={!variables && !failed}
              facts={
                variables ? (
                  <>
                    <Fact>Server</Fact>
                    <Fact>{sharedCount(variables)}</Fact>
                  </>
                ) : failed ? (
                  <Fact className="text-warning">Server variables unavailable</Fact>
                ) : undefined
              }
              command={variables ? (actions ?? false) : Boolean(actions)}
            />
            {body}
          </>
        )}
      />
    </Page>
  )
}
