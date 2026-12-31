"use client"

import { useEffect, useRef } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import type { SiteSpec } from "@/lib/types"
import { Page } from "@/components/page"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { FlowHeader, FlowSteps, FlowPanel, FlowPanelBody, FlowActions } from "@/components/flow"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Button } from "@/components/ui/button"
import { Tag } from "@/components/tag"
import { KIND } from "./kind"
import { cn } from "@/lib/utils"
import {
  focusSiteField,
  newSiteHref,
  SITE_STEPS,
  siteStep,
  target,
  type SiteStep,
} from "./validation"

export const SITES = { href: "/proxy/sites", label: "Sites" }

/**
 * The answers travel with the tab. Only the step and the source of a copy
 * belong in the address. Browser Back can revisit a decision without losing
 * the draft, and a reload on Review still needs a fresh server preview.
 */
export function CreateSiteFlow({
  step,
  spec,
  dirty,
  copyFrom,
  loading,
  loadError,
  retry,
  problem,
  busy,
  note,
  onCancel,
  saves,
  children,
}: {
  step: SiteStep
  spec: SiteSpec
  dirty: boolean
  copyFrom: string | null
  loading: boolean
  loadError: Error | null
  retry: () => void
  problem: string | undefined
  busy: boolean
  note: React.ReactNode
  onCancel: () => void
  saves: React.ReactNode
  children: React.ReactNode
}) {
  const router = useRouter()
  const at = SITE_STEPS.findIndex((item) => item.key === step)
  const { question } = SITE_STEPS[at]
  const go = (next: SiteStep) => router.push(newSiteHref(next, copyFrom))
  const panel = useRef<HTMLDivElement>(null)
  // A shorter step can leave the phone at the foot of the previous one.
  // Announce the new question when focus has no field to go to.
  useEffect(() => {
    const header = panel.current?.closest('[data-register="flow"]')?.querySelector("h1")
    if (!header || loading) return
    if (step !== "routing") {
      header.tabIndex = -1
      header.focus({ preventScroll: true })
    }
    header.scrollIntoView({ block: "nearest" })
  }, [step, loading])

  return (
    <Workspace
      name="New site"
      stateKey="proxy.site.new"
      rows={false}
      search={false}
      openItems={false}
    >
      <Page register="flow" fill="xl" rise className="@container/new-site xl:overflow-y-auto">
        <FlowHeader
          // The question is only ever sent focus, to be read out: no ring round it.
          className="[&_h1]:outline-none"
          back={SITES}
          eyebrow={copyFrom ? `New site from ${copyFrom}` : "New site"}
          question={question}
          steps={<FlowSteps steps={[...SITE_STEPS]} current={at} />}
          actions={
            <>
              {dirty && <Tag tone="warning">unsaved</Tag>}
              <WorkspaceHelp />
            </>
          }
        />
        <div className="grid min-w-0 shrink-0 gap-6 xl:@4xl/new-site:min-h-0 xl:@4xl/new-site:shrink xl:@4xl/new-site:grid-cols-[minmax(0,1fr)_18rem] xl:@4xl/new-site:grid-rows-[minmax(0,1fr)]">
          <FlowPanel
            aria-label="New site"
            className="xl:@4xl/new-site:max-h-full xl:@4xl/new-site:self-start"
          >
            <FlowPanelBody
              ref={panel}
              key={step}
              className="space-y-6 xl:@4xl/new-site:min-h-0 xl:@4xl/new-site:overflow-y-auto"
            >
              {loadError ? (
                <ErrorState error={loadError} retryable onRetry={retry} />
              ) : loading ? (
                <LoadingRows rows={6} />
              ) : (
                children
              )}
            </FlowPanelBody>
            {/* On a phone two commands halve the row; the review's third, the one
                that puts the site live, takes a row of its own under them. */}
            <FlowActions
              className="shrink-0 max-sm:[&_button]:min-h-11 max-sm:[&_button]:flex-1 max-sm:[&_button:nth-child(3)]:basis-full max-sm:[&>div]:w-full max-sm:[&>div]:gap-2"
              note={
                step === "review" ? (
                  <>
                    {!loading && !loadError && (
                      <span className="mb-1 block wrap-anywhere text-foreground xl:@4xl/new-site:hidden">
                        <span className="block font-medium">
                          {spec.domains.join(", ") || spec.name}
                        </span>
                        {KIND[spec.kind]} · {target(spec) || "Choose a target"} ·{" "}
                        {spec.tls ? "HTTPS" : "HTTP"}
                      </span>
                    )}
                    {note}
                  </>
                ) : (
                  step === "routing" && <span aria-live="polite">{problem}</span>
                )
              }
              secondary={
                at === 0 ? (
                  <Button variant="outline" disabled={busy} onClick={onCancel}>
                    Cancel
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => go(SITE_STEPS[at - 1].key)}
                  >
                    Back
                  </Button>
                )
              }
            >
              {step === "review" ? (
                saves
              ) : (
                <Button
                  disabled={busy || loading || !!loadError || (step === "routing" && !!problem)}
                  onClick={() => go(SITE_STEPS[at + 1].key)}
                >
                  {step === "kind" ? "Continue" : "Review"}
                </Button>
              )}
            </FlowActions>
          </FlowPanel>
          {!loading && !loadError && (
            <section
              aria-label="Site plan"
              className={cn(
                "min-w-0 xl:@4xl/new-site:min-h-0 xl:@4xl/new-site:overflow-y-auto",
                step === "review" && "hidden xl:@4xl/new-site:block",
              )}
            >
              <h2 className="text-title font-semibold">Site plan</h2>
              <dl className="mt-1 divide-y divide-hairline text-body">
                {[
                  ["Serves", KIND[spec.kind]],
                  ["Target", target(spec) || "Choose a target"],
                  ["Domains", spec.domains.join(", ") || "Choose a domain"],
                  [
                    "Protocol",
                    spec.tls
                      ? spec.forceHttps
                        ? "HTTPS with HTTP redirected"
                        : "HTTP and HTTPS"
                      : "HTTP",
                  ],
                  ...(spec.name ? [["File", spec.name]] : []),
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="grid gap-1 py-2.5 @3xs/new-site:grid-cols-[5rem_minmax(0,1fr)] @3xs/new-site:gap-2"
                  >
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="wrap-anywhere">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </Page>
    </Workspace>
  )
}

/** Review owns the certbot job and, after the HTTP save, its retry. Keep
 * that step mounted even when browser history asks for an earlier one. */
export function useSiteStep(locked: boolean, copyFrom: string | null) {
  const field = useRef<string | null>(null)
  const router = useRouter()
  const requested = siteStep(useSearchParams().get("step"))
  const step = locked ? "review" : requested
  useEffect(() => {
    if (requested !== step) router.replace(newSiteHref(step, copyFrom), { scroll: false })
  }, [requested, step, copyFrom, router])
  // Return from a failed check to its input, including a field in a closed fold.
  useEffect(() => {
    if (step !== "routing" || !field.current) return
    focusSiteField(field.current)
    field.current = null
  }, [step])
  const repair = (id: string) => {
    field.current = id
    router.push(newSiteHref("routing", copyFrom))
  }
  return { step, repair: locked ? undefined : repair }
}
