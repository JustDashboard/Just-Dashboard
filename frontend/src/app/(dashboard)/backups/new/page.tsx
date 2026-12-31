import { Suspense } from "react"
import { Page } from "@/components/page"
import { Skeleton } from "@/components/ui/skeleton"
import { NewBackup } from "@/components/backups/new-backup"

/**
 * A new backup, as three questions (`NewBackup`). `?resource=kind:id` arrives
 * with a thing on this server already picked, which is what a card in the
 * coverage list links; `?database=` with a saved connection's id and
 * `?source=` with a folder are what a deployment's settings, a database's
 * alerts and a volume's menu link. `?step=` is the screen.
 */
export default function NewBackupPage() {
  return (
    <Suspense
      fallback={
        <Page register="flow">
          <Skeleton className="h-96 rounded-group" />
        </Page>
      }
    >
      <NewBackup />
    </Suspense>
  )
}
