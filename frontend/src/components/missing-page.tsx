"use client"

import Link from "@/components/link"
import { usePathname } from "next/navigation"
import { ArrowRight } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import { nearestPage } from "@/components/missing-page-model"
import { Button } from "@/components/ui/button"
import { NAMES_PAGE } from "@/components/names-page"
import { MonoValue } from "@/components/wire/mono-value"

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
      {...NAMES_PAGE}
      className="mx-auto flex w-full max-w-3xl min-w-0 flex-col items-center gap-8 pt-2 text-center lg:pt-8"
    >
      <div className="w-full min-w-0 space-y-2">
        <p className="text-page font-bold">Page not found</p>
        <p className="mx-auto max-w-md font-id text-sm wrap-anywhere text-muted-foreground">
          <MonoValue value={pathname} />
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
