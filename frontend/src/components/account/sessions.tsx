"use client"

import { Fact, FactLine } from "@/components/fact-line"
import { DesktopDevice, Terminal } from "@/components/icons"
import { del, get, post } from "@/lib/api"
import { useBelow } from "@/lib/breakpoints"
import { notify } from "@/lib/toast"
import { plural, relativeTime } from "@/lib/format"
import { describeClient, parseAgent } from "@/lib/clients"
import type { SessionInfo } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { DimActions } from "@/components/icon-action"
import { IdentityHeader } from "@/components/identity-header"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ClientMark, NetworkFact } from "@/components/client-mark"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { useNow } from "@/hooks/use-now"
import { activeNow } from "@/components/account/access"

export function useSessions() {
  return usePoll((signal) => get<SessionInfo[]>("/account/sessions", undefined, signal), 20000)
}

function factorLabel(session: SessionInfo) {
  switch (session.authMethod) {
    case "password":
      return session.twoFactorPassed ? "password only" : "password · second factor pending"
    case "totp":
      return "password and authenticator code"
    case "recovery":
      return "password and recovery code"
    case "passkey":
      return "passkey"
    case "passkey+totp":
      return "passkey and authenticator code"
    case "passkey+recovery":
      return "passkey and recovery code"
    case "hub":
      // "by hub user", as the grants on Settings → Hub say it: "as" would read as the account.
      return session.hubUser
        ? `signed in through Just Hub by hub user ${session.hubUser}`
        : "signed in through Just Hub"
    default:
      return "authentication method not recorded"
  }
}

/**
 * The session this page is being read through, as one identity line: the
 * shape the Overview gives the machine and the profile gives the account.
 * It is the one row that cannot be signed out from here, and the one the
 * reader compares every other row against.
 */
export function CurrentSession({ session }: { session: SessionInfo }) {
  const agent = parseAgent(session.userAgent)
  return (
    <IdentityHeader
      mark={agent.product ?? agent.osProduct}
      fallback={agent.device === "program" ? Terminal : DesktopDevice}
      title={<span title={session.userAgent}>{agent.client}</span>}
      facts={
        <FactLine className="w-full wrap-anywhere [&>span]:gap-y-1">
          {agent.os && <Fact product={agent.osProduct}>{agent.os}</Fact>}
          <Fact className="[&_.inline-flex]:flex-wrap">
            <NetworkFact ip={session.ip} />
          </Fact>
          <Fact>signed in {relativeTime(session.createdAt)}</Fact>
          <Fact>{factorLabel(session)}</Fact>
          <Fact>expires {relativeTime(session.expiresAt)}</Fact>
        </FactLine>
      }
      aside={<Status tone="running" label="this device" />}
    />
  )
}

/**
 * Every session but this one, most recently seen first. A reading, not a
 * destination — a session has no page of its own — so these are rows with a
 * hairline between them rather than cards with an edge (§16), each drawn as
 * the browser and system that hold it.
 */
export function OtherSessions({ sessions }: { sessions: ReturnType<typeof useSessions> }) {
  const { data, refresh } = sessions
  const stacked = useBelow("lg")
  const now = useNow(15_000)
  const others = (data ?? [])
    .filter((s) => !s.current)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))

  return (
    <Panel plain className="@container/sessions">
      <PanelHeader
        title="Other sessions"
        count={others.length > 0 && plural(others.length, "session")}
        actions={others.length > 0 && <SignOutOthersButton sessions={sessions} />}
      />
      <PanelBody flush>
        {others.length === 0 ? (
          <EmptyNote className="py-4">Signed in nowhere else.</EmptyNote>
        ) : (
          <RowList className="animate-rise">
            {others.map((session) => {
              const signedIn = `signed in ${relativeTime(session.createdAt)}`
              const seen = activeNow(session, now) ? (
                <Status tone="running" label="active now" />
              ) : (
                <span className="text-hint text-muted-foreground">
                  seen {relativeTime(session.lastSeenAt)}
                </span>
              )
              return (
                <Row
                  key={session.id}
                  className="group max-lg:flex-wrap max-lg:gap-y-2 @max-3xs/sessions:mx-0! @max-3xs/sessions:px-0!"
                  leading={<ClientMark userAgent={session.userAgent} />}
                  title={<span title={session.userAgent}>{describeClient(session.userAgent)}</span>}
                  subtitle={
                    <FactLine nowrap>
                      {!stacked && (
                        <Fact>
                          <NetworkFact ip={session.ip} />
                        </Fact>
                      )}
                      <Fact className="shrink-0">{signedIn}</Fact>
                      <Fact className="hidden shrink-0 md:block">{factorLabel(session)}</Fact>
                    </FactLine>
                  }
                  trailing={!stacked && <span className="flex w-24 justify-end">{seen}</span>}
                >
                  <DimActions className="@max-3xs/sessions:order-last @max-3xs/sessions:basis-full @max-3xs/sessions:justify-end">
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      aria-label={`Sign out ${describeClient(session.userAgent)} from ${session.ip}`}
                      onClick={async () => {
                        try {
                          await del(`/account/sessions/${session.id}`)
                          notify.success("Session signed out")
                          refresh()
                        } catch (err) {
                          notify.error("Could not sign that session out", err)
                        }
                      }}
                    >
                      Sign out
                    </Button>
                  </DimActions>
                  {stacked && (
                    // A network and a full address cannot share the name's width with Sign out.
                    <span className="flex min-w-0 basis-full items-center justify-between gap-3 text-hint text-muted-foreground @max-3xs/sessions:flex-col @max-3xs/sessions:items-start @max-3xs/sessions:gap-1 @max-3xs/sessions:[&>.inline-flex]:flex-wrap">
                      <NetworkFact
                        ip={session.ip}
                        address={
                          <span className="min-w-0 font-mono wrap-anywhere text-faint">
                            {session.ip}
                          </span>
                        }
                      />
                      <span className="shrink-0">{seen}</span>
                    </span>
                  )}
                </Row>
              )
            })}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}

/** The sessions page's body: this device, then everywhere else. */
export function SessionsView({ sessions }: { sessions: ReturnType<typeof useSessions> }) {
  const { data, error, loading, refresh } = sessions
  if (loading && !data) return <LoadingRows rows={4} />
  if (error && !data) return <ErrorState error={error} onRetry={refresh} />
  const current = data?.find((s) => s.current)
  return (
    <>
      {current && <CurrentSession session={current} />}
      <OtherSessions sessions={sessions} />
    </>
  )
}

/** The other sessions list's command: everywhere but here. */
function SignOutOthersButton({ sessions }: { sessions: ReturnType<typeof useSessions> }) {
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-auto min-h-(--control-h) max-w-full py-1 text-balance whitespace-normal"
      onClick={async () => {
        try {
          const res = await post<{ revoked: number }>("/account/sessions/revoke-others")
          notify.success(
            res.revoked === 1
              ? "1 other session signed out"
              : `${res.revoked} other sessions signed out`,
          )
          sessions.refresh()
        } catch (err) {
          notify.error("Could not sign the other sessions out", err)
        }
      }}
    >
      Sign out other sessions
    </Button>
  )
}
