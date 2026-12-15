"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { ArrowRight } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import { nearestPage } from "@/components/missing-page-model"
import { Button } from "@/components/ui/button"

/**
 * An address no page claims: the page opens on what happened and the address
 * that was asked for, whole, then the way on. Under a section the reader was a
 * press from, the way on is that section's own page (`missing-page-model`),
 * and the Overview is the second way.
 */
export function MissingPage() {
  const pathname = usePathname()
  const { can } = useAuth()
  const nearest = nearestPage(pathname, can)

  return (
    <div
      data-slot="empty-state"
      data-kind="missing-page"
      className="mx-auto flex w-full max-w-3xl min-w-0 flex-col items-center gap-8 pt-2 text-center lg:pt-8"
    >
      <div className="space-y-2">
        <p className="text-2xl leading-tight font-semibold tracking-tight">Page not found</p>
        <p className="mx-auto max-w-md text-sm leading-relaxed text-pretty text-muted-foreground">
          Nothing is at <span className="font-mono break-all text-foreground">{pathname}</span>. It
          may have moved in an update, or the link may be mistyped.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        {nearest && (
          <Button asChild>
            <Link href={nearest.href}>
              Open {nearest.title} <ArrowRight className="size-3.5" />
            </Link>
          </Button>
        )}
        <Button variant={nearest ? "outline" : "default"} asChild>
          <Link href="/">Back to the Overview</Link>
        </Button>
      </div>
    </div>
  )
}
