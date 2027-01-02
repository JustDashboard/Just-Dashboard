"use client"

import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
import { groupGrant } from "@/components/system-users/access"
import type { SudoLevel, SystemGroup } from "@/lib/types"

type Way = "key" | "github" | "password" | "none"

const WAY: Record<Way, { title: string; hint?: string }> = {
  key: { title: "An SSH key", hint: "the one pasted here" },
  github: { title: "GitHub's keys", hint: "what that account publishes" },
  password: { title: "A password", hint: "shown once, after it is made" },
  none: { title: "Nobody directly", hint: "until it is given a key or a password" },
}

/**
 * What the form is about to make, said as it is filled in: the way in, the
 * account, and how far it will reach. The form's own answers say this one
 * field at a time; this says the outcome, and it is where an account that
 * could become root with nothing asked, or one nobody can sign in to, is seen
 * before Create is pressed. It was a wired picture of the three; it is the
 * three as a record.
 */
export function NewAccountSummary({
  username,
  service,
  way,
  sudo,
  groups,
  hostGroups,
}: {
  username: string
  /** A service's account: nobody signs in as it, and it reaches nothing. */
  service: boolean
  way: Way
  sudo: SudoLevel
  groups: string[]
  hostGroups: SystemGroup[]
}) {
  const rootGroups = groups.filter((name) => {
    const group = hostGroups.find((g) => g.name === name)
    return group?.rootEquivalent || group?.sudoRules.some((rule) => rule.full)
  })
  // sudo asks for the account's own password, and one made without a password
  // has nothing to answer with.
  const stranded = sudo === "password" && way !== "password"
  const reach = service
    ? { tone: "idle" as const, title: "Nothing", hint: "It runs a program and owns its files." }
    : sudo === "nopassword"
      ? { tone: "danger" as const, title: "Root, nothing asked", hint: "its own sudo rule" }
      : sudo === "password" && !stranded
        ? {
            tone: "warning" as const,
            title: "Root, asks for its password",
            hint: "its own sudo rule",
          }
        : rootGroups.length > 0
          ? {
              tone: "warning" as const,
              title: "Root by another name",
              hint: `through ${rootGroups.join(" and ")}`,
            }
          : stranded
            ? {
                tone: "idle" as const,
                title: "Root it cannot use",
                hint: "sudo will ask for a password it lacks",
              }
            : { tone: "idle" as const, title: "No root access", hint: undefined }
  const other = groups.filter((name) => !rootGroups.includes(name))

  return (
    <section
      aria-label="Account summary"
      data-slot="new-account-summary"
      className="@container/summary min-w-0"
    >
      <h2 className="pb-3 text-title font-semibold tracking-tight">Account summary</h2>
      <DetailList
        ruled
        size="body"
        className="pt-2 @max-3xs/summary:grid-cols-1 @max-3xs/summary:wrap-anywhere @max-3xs/summary:[&>dd]:border-0 @max-3xs/summary:[&>dd]:pt-0"
      >
        <Detail label="Signs in with">
          {service ? "Nobody" : WAY[way].title}
          <span className="block text-hint text-muted-foreground">
            {service ? "a service's account has no login" : WAY[way].hint}
          </span>
        </Detail>
        <Detail label="Account">
          <span className="font-mono wrap-anywhere">
            {username || <span className="text-muted-foreground">not named yet</span>}
          </span>
          {other.length > 0 && (
            <span className="flex flex-wrap items-center gap-x-2 text-hint text-muted-foreground">
              in
              {other.map((name) => (
                <span key={name} className="font-mono wrap-anywhere" title={groupGrant(name)}>
                  {name}
                </span>
              ))}
            </span>
          )}
        </Detail>
        <Detail label="Access">
          <span
            className={cn(
              reach.tone === "danger" && "text-destructive",
              reach.tone === "warning" && "text-warning",
            )}
          >
            {reach.title}
          </span>
          {reach.hint && (
            <span className="block text-hint text-muted-foreground">{reach.hint}</span>
          )}
        </Detail>
      </DetailList>
    </section>
  )
}
