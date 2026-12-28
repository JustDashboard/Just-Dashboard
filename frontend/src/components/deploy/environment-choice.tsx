"use client"

import { Segments } from "@/components/segments"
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
