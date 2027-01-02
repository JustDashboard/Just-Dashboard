"use client"

import { Segments } from "@/components/segments"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import type { ProjectEnvironmentKind } from "@/components/deploy/project-context"
import { cn } from "@/lib/utils"

// Leave room for the address, status and controls, including Promote on staging.
export const INLINE_ENVIRONMENT_WIDTH = 52

/** Keep the selected environment in place while its project details load. */
export function EnvironmentChoice({
  value,
  onChange,
  className,
}: {
  value: ProjectEnvironmentKind
  onChange?: (kind: ProjectEnvironmentKind) => void
  className?: string
}) {
  return (
    <Segments<ProjectEnvironmentKind>
      id="project-environment"
      label="Environment"
      value={value}
      disabled={!onChange}
      onChange={onChange ?? (() => {})}
      options={[
        { value: "production", label: "Production" },
        { value: "staging", label: "Staging" },
      ]}
      className={cn("[&>button]:px-2.5 [&>button]:text-hint", className)}
    />
  )
}

/** When the selected environment disappears, opening production is a separate choice. */
export function StagingUnavailable({
  onProduction,
  onRefresh,
}: {
  onProduction?: () => void
  onRefresh: () => void
}) {
  return (
    <Notice title="This project has no staging environment" live="status">
      <div className="mt-2 flex flex-wrap gap-2">
        {onProduction && (
          <Button size="sm" onClick={onProduction}>
            Open production
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onRefresh}>
          Check again
        </Button>
      </div>
    </Notice>
  )
}
