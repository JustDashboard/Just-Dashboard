"use client"

import { ROLE_NAME } from "@/components/account/role"
import Link from "@/components/link"
import { Key } from "@/components/icons"
import { plural } from "@/lib/format"
import { describeClient, keyProduct } from "@/lib/clients"
import type { ApiToken, SessionInfo } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import { ClientMark, NetworkFact } from "@/components/client-mark"
import { ProductLogo } from "@/components/product-logo"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { Disclosure } from "@/components/form"
import { SectionLink } from "@/components/section-link"
import { SettingSection } from "@/components/settings/setting-card"
import { activeNow, usableKeys } from "@/components/account/access"
import { SessionState, keyHint } from "@/components/account/marks"

/** How many rows each list shows before it counts the rest. */
const SHOWN = 4

/**
 * Keep the counts and both destinations on the profile, with the four most
 * recent sessions and usable keys available together on request. The last
 * reading in a row has the full width on a phone.
 */
export function SignedIn({
  sessions,
  keys,
}: {
  /** Undefined while they are read. */
  sessions?: SessionInfo[]
  /** Undefined while they could not be read: the list is left off rather than shown empty. */
  keys?: ApiToken[]
}) {
  const now = useNow(15_000)
  const loading = sessions === undefined

  // This device first, then whatever is open now, then the most recently seen.
  const ordered = [...(sessions ?? [])].sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      Number(activeNow(b, now)) - Number(activeNow(a, now)) ||
      b.lastSeenAt.localeCompare(a.lastSeenAt),
  )
  const usable = usableKeys(keys ?? [], now).sort((a, b) =>
    (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? ""),
  )

  return (
    <SettingSection
      title="Signed in"
      actions={
        <div className="flex flex-wrap items-center gap-4">
          <SectionLink href="/account/sessions">All sessions</SectionLink>
          {(loading || keys) && <SectionLink href="/account/keys">All keys</SectionLink>}
        </div>
      }
    >
      <Disclosure
        quiet
        summary={
          loading ? (
            "Reading activity…"
          ) : (
            <span className="numeric">
              {plural(ordered.length, "session")}
              {keys && ` · ${plural(usable.length, "API key")}`}
            </span>
          )
        }
      >
        <div role="region" aria-label="Sessions">
          {loading ? (
            <RowsSkeleton rows={3} />
          ) : (
            <RowList>
              {ordered.slice(0, SHOWN).map((session) => (
                <Row
                  key={session.id}
                  leading={<ClientMark userAgent={session.userAgent} />}
                  title={describeClient(session.userAgent)}
                  className="flex-wrap gap-y-1.5 px-0"
                  subtitle={<SessionState session={session} now={now} />}
                >
                  <span className="flex min-w-0 text-hint text-muted-foreground max-sm:basis-full">
                    <NetworkFact
                      ip={session.ip}
                      address={
                        <span className="min-w-0 font-id wrap-anywhere text-faint">
                          {session.ip}
                        </span>
                      }
                    />
                  </span>
                </Row>
              ))}
              {ordered.length > SHOWN && (
                <More href="/account/sessions" words={`${ordered.length - SHOWN} more sessions`} />
              )}
            </RowList>
          )}
        </div>
        {(loading || keys) && (
          <div role="region" aria-label="API keys" className="border-t border-hairline">
            {loading ? (
              <RowsSkeleton rows={2} />
            ) : usable.length === 0 ? (
              <RowList>
                <Row
                  href="/account/keys"
                  className="px-0"
                  leading={<ProductLogo size="sm" fallback={Key} />}
                  title={keys?.length === 0 ? "No API keys" : "No keys in use"}
                  subtitle="A script signs in with one"
                />
              </RowList>
            ) : (
              <RowList>
                {usable.slice(0, SHOWN).map((token) => (
                  <Row
                    key={token.id}
                    leading={<ProductLogo id={keyProduct(token.name)} size="sm" fallback={Key} />}
                    title={<span className="font-id">{token.name}</span>}
                    className="flex-wrap gap-y-1.5 px-0"
                    subtitle={ROLE_NAME[token.role]}
                  >
                    <span className="text-hint text-muted-foreground max-sm:basis-full">
                      {keyHint(token)}
                    </span>
                  </Row>
                ))}
                {usable.length > SHOWN && (
                  <More href="/account/keys" words={`${usable.length - SHOWN} more keys`} />
                )}
              </RowList>
            )}
          </div>
        )}
      </Disclosure>
    </SettingSection>
  )
}

function More({ href, words }: { href: string; words: string }) {
  return (
    <li className="min-w-0">
      <Link
        href={href}
        className="block py-3 text-body text-muted-foreground focus-ring-inset transition-colors hover:bg-row-hover hover:text-foreground"
      >
        {words}
      </Link>
    </li>
  )
}
