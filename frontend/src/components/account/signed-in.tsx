"use client"

import Link from "next/link"
import { Key } from "@/components/icons"
import { describeClient, keyProduct, networkOf } from "@/lib/clients"
import type { ApiToken, SessionInfo } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import { ClientMark } from "@/components/client-mark"
import { ProductLogo } from "@/components/product-logo"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { Section } from "@/components/section"
import { activeNow, usableKeys } from "@/components/account/access"
import { SessionState, keyHint } from "@/components/account/marks"
import { ROLE_NAME } from "@/components/account/capabilities"

/** How many rows each list shows before it counts the rest. */
const SHOWN = 4

/**
 * Everything signed in as this account, as two short lists: the sessions as
 * the browsers and programs they are, with where each is from, and the API
 * keys this account holds, with their role and when each was used. Each list
 * is the way to its page, where the rest are. It was a picture of the two
 * wired into the account's face; the face and its second factor are the
 * identity line's already.
 *
 * While the sessions are read both lists wait as rows (pass no `sessions`),
 * so the page has its shape before they land (D11).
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
    <div className="grid min-w-0 gap-x-8 gap-y-8 lg:grid-cols-2 [&>*]:min-w-0">
      <div role="region" aria-label="Sessions">
        <Section
          title="Sessions"
          count={sessions?.length}
          link={{ href: "/account/sessions", label: "All sessions" }}
        >
          {loading ? (
            <RowsSkeleton rows={3} />
          ) : (
            <RowList>
              {ordered.slice(0, SHOWN).map((session) => (
                <Row
                  key={session.id}
                  leading={<ClientMark userAgent={session.userAgent} />}
                  title={describeClient(session.userAgent)}
                  subtitle={
                    <>
                      <SessionState session={session} now={now} /> · {networkOf(session.ip).label} ·{" "}
                      <span className="numeric font-mono">{session.ip}</span>
                    </>
                  }
                />
              ))}
              {ordered.length > SHOWN && (
                <More href="/account/sessions" words={`${ordered.length - SHOWN} more sessions`} />
              )}
            </RowList>
          )}
        </Section>
      </div>
      {(loading || keys) && (
        <div role="region" aria-label="API keys">
          <Section
            title="API keys"
            count={keys ? usable.length : undefined}
            link={{ href: "/account/keys", label: "All keys" }}
          >
            {loading ? (
              <RowsSkeleton rows={2} />
            ) : usable.length === 0 ? (
              <RowList>
                <Row
                  href="/account/keys"
                  arrow={false}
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
                    title={<span className="font-mono">{token.name}</span>}
                    subtitle={`${ROLE_NAME[token.role]} · ${keyHint(token)}`}
                  />
                ))}
                {usable.length > SHOWN && (
                  <More href="/account/keys" words={`${usable.length - SHOWN} more keys`} />
                )}
              </RowList>
            )}
          </Section>
        </div>
      )}
    </div>
  )
}

function More({ href, words }: { href: string; words: string }) {
  return (
    <li className="min-w-0">
      <Link
        href={href}
        className="block px-5 py-3 text-body text-muted-foreground focus-ring-inset transition-colors hover:bg-row-hover hover:text-foreground"
      >
        {words}
      </Link>
    </li>
  )
}
