"use client"

import { Page, PageContext } from "@/components/page"
import { Fact } from "@/components/fact-line"
import { Linked } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { SharedVariables } from "@/components/deploy/shared-variables"
import { sharedState } from "@/components/deploy/shared-variables-reading"
import { Status } from "@/components/status-dot"
import { plural } from "@/lib/format"

/**
 * The server's shared variables, under Deployments. The list is the one a
 * project's Variables settings draws (`SharedVariables`), with what is not
 * live yet beside its name; each row says who reads it.
 */
export function SharedVariablesPage() {
  return (
    <Page rise>
      <PageContext title="Shared variables" />
      <SharedVariables
        scope={{ kind: "server" }}
        frame={({ variables, failed, actions, body }) => {
          const state = variables?.length ? sharedState(variables) : undefined
          return (
            <>
              <IdentityHeader
                slot="panel-header"
                label="About server variables"
                title="Shared variables"
                fallback={Linked}
                oneLine
                loading={!variables && !failed}
                state={
                  state ? <Status tone={state.tone} label={state.label} /> : !variables && !failed
                }
                facts={
                  variables ? (
                    <>
                      <Fact>Server</Fact>
                      <Fact>{plural(variables.length, "variable")}</Fact>
                    </>
                  ) : failed ? (
                    <Fact className="text-warning">Server variables unavailable</Fact>
                  ) : undefined
                }
                command={variables ? (actions ?? false) : Boolean(actions)}
              />
              {body}
            </>
          )
        }}
      />
    </Page>
  )
}
