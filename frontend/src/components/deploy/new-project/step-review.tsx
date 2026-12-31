"use client"

import Link from "@/components/link"
import { Archive, Check, Heart, Key, Route, type Icon } from "@/components/icons"
import { cn } from "@/lib/utils"
import { FormNote, FormSection } from "@/components/form"
import { MessageMark } from "@/components/message-mark"
import { Group } from "@/components/panel"
import { ProductLogo, variableProduct } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import type { DeploymentPreflightFinding } from "@/lib/types"
import { FindingRow, findingRemedy } from "@/components/deploy/deployment-findings"
import { variableFixLabel } from "@/components/deploy/failure-cause"
import { StatusDot } from "@/components/status-dot"
import { CODE, ShellWords } from "@/components/code"
import { AutomaticDeployment } from "@/components/deploy/new-project/automatic-deployment"
import type { ConfigureFlow, DraftGitPolicy } from "@/components/deploy/new-project/draft"
import {
  checkBudget,
  checkTarget,
  composeNamedVolumes,
  secretShape,
} from "@/components/deploy/new-project/plan-reading"
import { findingLinkLabel } from "@/lib/finding-destinations"

/**
 * Lead with what needs a decision before Deploy. The plan beside the form
 * names the source and runtime. Review says what happens to traffic, local
 * data and secrets when one release replaces another.
 */
export function StepReview({
  flow,
  branch,
  gitPolicy,
  onGitPolicyChange,
  suppliedVariables = [],
  findings,
  checking,
  blockers,
  warnings,
  acknowledged,
  onAcknowledgedChange,
  onOpenRemedy,
  canOpenRemedy,
  onApplyFix,
  onInspectAgain,
}: {
  flow: ConfigureFlow
  branch?: string
  gitPolicy: DraftGitPolicy
  onGitPolicyChange: (policy: DraftGitPolicy) => void
  suppliedVariables?: string[]
  /** Everything preflight reported, passes included. */
  findings: DeploymentPreflightFinding[]
  /** Preflight is in flight: it runs on arrival, not under the button. */
  checking: boolean
  blockers: DeploymentPreflightFinding[]
  warnings: DeploymentPreflightFinding[]
  acknowledged: string[]
  onAcknowledgedChange: (codes: string[]) => void
  onOpenRemedy: (finding: DeploymentPreflightFinding) => void
  canOpenRemedy: (finding: DeploymentPreflightFinding) => boolean
  /**
   * Applies a finding's computed plan change to the plan this screen holds,
   * which the check then answers again; how it reads comes from
   * `variableFixLabel`.
   */
  onApplyFix?: (finding: DeploymentPreflightFinding) => void
  /**
   * Reads the source again at the branch's newer commit, keeping the chosen
   * candidate — `source_moved`'s remedy, since accepting the warning deploys
   * the commit this screen checked instead.
   */
  onInspectAgain?: () => void
}) {
  const isGitSource = flow.source.kind === "git" || flow.source.kind === "local"
  const configuration = flow.configuration
  const declared = configuration.variables
  const generated = declared.filter(
    (variable) => (variable.generate ?? 0) > 0 && !suppliedVariables.includes(variable.name),
  )
  // Plain values the plan carries itself — an address that follows the
  // domain, a documented default — read back so none of them is a surprise.
  const settled = declared.filter(
    (variable) =>
      variable.sensitivity === "plain" &&
      variable.value &&
      !suppliedVariables.includes(variable.name),
  )
  const mounts = configuration.runtime.mounts ?? []
  const stackVolumes = composeNamedVolumes(flow)
  const readiness = configuration.checks.filter((check) => check.phase === "readiness")
  const smoke = configuration.checks.filter((check) => check.phase === "smoke")
  const requiresReadiness = flow.profile === "web" || flow.profile === "static"
  const { strategy } = configuration.runtime

  return (
    <>
      <Verdict
        findings={findings}
        checking={checking}
        blockers={blockers}
        warnings={warnings}
        acknowledged={acknowledged}
        onAcknowledgedChange={onAcknowledgedChange}
        onOpenRemedy={onOpenRemedy}
        canOpenRemedy={canOpenRemedy}
        onApplyFix={onApplyFix}
        onInspectAgain={onInspectAgain}
      />

      <FormSection title="Release plan" level={2}>
        <ul className="min-w-0 space-y-1">
          {stackVolumes.length > 0 ? (
            stackVolumes.map((volume) => (
              <ReviewItem
                key={`${volume.service}:${volume.target}`}
                glyph={Archive}
                title={
                  <code className={cn("font-mono wrap-anywhere", CODE.path)}>{volume.target}</code>
                }
                detail={
                  <>
                    <code className="font-mono">{volume.service}</code> keeps the{" "}
                    <code className="font-mono">{volume.name}</code> volume between releases.
                  </>
                }
              />
            ))
          ) : mounts.length === 0 ? (
            <ReviewItem
              glyph={Archive}
              title={
                configuration.build.method === "compose"
                  ? "No named volumes"
                  : "No persistent storage"
              }
              detail="The next release discards files the app writes outside mounted paths."
            />
          ) : (
            mounts.map((mount) => {
              const dependency = configuration.dependencies.find(
                (entry) => entry.kind === "storage" && entry.resourceId === mount.source,
              )
              const config = (dependency?.config ?? {}) as { purpose?: string; backup?: boolean }
              return (
                <ReviewItem
                  key={`${mount.source}:${mount.target}`}
                  glyph={Archive}
                  title={
                    <code className={cn("font-mono wrap-anywhere", CODE.path)}>{mount.target}</code>
                  }
                  detail={[
                    config.purpose,
                    mount.ownership === "managed"
                      ? "managed volume"
                      : dependency?.resourceKind === "volume"
                        ? "existing named volume"
                        : "existing host path",
                    "kept between releases",
                    mount.readOnly && "read-only",
                    config.backup && "included in backups",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              )
            })
          )}
          {!readiness.some((check) => check.required) && (
            <ReviewItem
              glyph={Heart}
              title={readiness.length ? "No required readiness check" : "No readiness check"}
              detail={
                requiresReadiness ? (
                  <span className="text-warning">Add a required check in Runtime to deploy.</span>
                ) : flow.profile === "worker" ? (
                  "This worker runs in the background."
                ) : (
                  "The release can go live without passing a readiness check."
                )
              }
            />
          )}
          {[...readiness, ...smoke].map((check, index) => (
            <ReviewItem
              key={`${check.phase}:${check.name}:${index}`}
              glyph={Heart}
              title={check.name || (check.phase === "smoke" ? "Smoke test" : "Readiness check")}
              detail={
                <>
                  <ShellWords command={checkTarget(check)} />
                  {[
                    checkBudget(check),
                    check.phase === "smoke" && check.name && "smoke test",
                    !check.required && "optional",
                  ]
                    .filter(Boolean)
                    .map((part) => ` · ${part}`)
                    .join("")}
                </>
              }
            />
          ))}
          <ReviewItem
            glyph={Route}
            title={
              strategy === "blue_green"
                ? "Candidate first"
                : strategy === "canary"
                  ? "Canary"
                  : "Stop first"
            }
            detail={
              strategy === "blue_green"
                ? "The current release serves traffic until the new one passes its required checks."
                : strategy === "canary"
                  ? "Later releases take a share of traffic before promotion."
                  : "Updates stop the running container before starting its replacement. Expect downtime."
            }
          />
        </ul>
      </FormSection>

      {generated.length > 0 && (
        <FormSection title="Secrets made on this server" level={2}>
          <ul className="min-w-0 space-y-1">
            {generated.map((variable) => (
              <ReviewItem
                key={variable.name}
                product={variableProduct(variable.name)}
                glyph={Key}
                title={<code className={cn("font-mono", CODE.key)}>{variable.name}</code>}
                detail={secretShape(variable)}
              />
            ))}
          </ul>
          {/* Said once, here: a generated value is the one thing on the plan
              that cannot be recovered by reading the source it came from. */}
          <FormNote>
            This server generates and encrypts these secrets when you save the plan. They stay out
            of the source. Back them up with the data they protect.
          </FormNote>
        </FormSection>
      )}

      {settled.length > 0 && (
        <FormSection title="Values set in the plan" level={2}>
          <ul className="min-w-0 space-y-1">
            {settled.map((variable) => (
              <ReviewItem
                key={variable.name}
                product={variableProduct(variable.name)}
                glyph={Key}
                title={<code className={cn("font-mono", CODE.key)}>{variable.name}</code>}
                detail={
                  <>
                    <code className={cn("font-mono wrap-anywhere", CODE.string)}>
                      {variable.value}
                    </code>
                    {variable.domainTemplate ? " · follows the domain" : ""}
                  </>
                }
              />
            ))}
          </ul>
        </FormSection>
      )}

      {isGitSource && (
        <AutomaticDeployment
          branch={branch}
          local={flow.source.kind === "local"}
          policy={gitPolicy}
          onChange={onGitPolicyChange}
        />
      )}

      <PassedChecks findings={findings} checking={checking} />
    </>
  )
}

function Verdict({
  findings,
  checking,
  blockers,
  warnings,
  acknowledged,
  onAcknowledgedChange,
  onOpenRemedy,
  canOpenRemedy,
  onApplyFix,
  onInspectAgain,
}: {
  findings: DeploymentPreflightFinding[]
  checking: boolean
  blockers: DeploymentPreflightFinding[]
  warnings: DeploymentPreflightFinding[]
  acknowledged: string[]
  onAcknowledgedChange: (codes: string[]) => void
  onOpenRemedy: (finding: DeploymentPreflightFinding) => void
  canOpenRemedy: (finding: DeploymentPreflightFinding) => boolean
  onApplyFix?: (finding: DeploymentPreflightFinding) => void
  onInspectAgain?: () => void
}) {
  if (!checking && findings.length === 0) return null
  const passed = findings.filter((finding) => finding.severity === "pass").length
  // An unavailable check is evidence the operator needs, even when it doesn't
  // block deployment or require an acknowledgement.
  const unavailable = findings.filter((finding) => finding.severity === "unavailable")
  const outstanding = warnings.filter((finding) => !acknowledged.includes(finding.code)).length
  const tone = checking
    ? "unknown"
    : blockers.length
      ? "danger"
      : outstanding || unavailable.length
        ? "warning"
        : "running"
  const passedText = `${passed} server ${passed === 1 ? "check" : "checks"} passed`
  const headline = blockers.length
    ? `${blockers.length} ${blockers.length === 1 ? "issue blocks" : "issues block"} deployment`
    : outstanding
      ? `Acknowledge ${outstanding} ${outstanding === 1 ? "warning" : "warnings"}`
      : unavailable.length
        ? `${unavailable.length} ${unavailable.length === 1 ? "check" : "checks"} unavailable`
        : warnings.length
          ? `${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"} acknowledged`
          : passedText
  return (
    <section
      id="deployment-verdict"
      tabIndex={-1}
      aria-label="Preflight checks"
      className="min-w-0 scroll-mt-4 space-y-3 rounded-sm wrap-anywhere focus-ring"
    >
      <div role="status" aria-atomic="true" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="flex items-center gap-2 text-title font-semibold">
          <StatusDot tone={tone} />
          {checking ? <TextShimmer>Checking the plan…</TextShimmer> : headline}
        </h2>
        {!checking && passed > 0 && headline !== passedText && (
          <span className="numeric text-hint text-muted-foreground">{passedText}</span>
        )}
      </div>

      {[...blockers, ...unavailable].map((finding, index) => (
        <FindingRow
          key={`${finding.code}:${finding.fieldId ?? index}`}
          finding={finding}
          index={index}
          onOpenRemedy={onOpenRemedy}
          canOpenRemedy={canOpenRemedy(finding)}
          fixAction={
            finding.fix && onApplyFix
              ? { label: variableFixLabel(finding.fix), onApply: () => onApplyFix(finding) }
              : undefined
          }
        />
      ))}
      {warnings.length > 0 && (
        <div
          id="deployment-warning-acknowledgements"
          role="group"
          aria-label="Warnings"
          className="space-y-2"
        >
          {warnings.map((finding, index) => {
            const id = `deployment-warning-${index}`
            const remedy = findingRemedy(finding)
            return (
              <Group
                key={`${finding.code}:${finding.fieldId ?? index}`}
                className="space-y-1.5 text-hint leading-relaxed"
              >
                <p id={id} className="text-body font-medium">
                  <MessageMark tone="warning" />
                  {finding.title}
                </p>
                <div id={`${id}-details`} className="space-y-1 text-muted-foreground">
                  {finding.measured && <p className="font-id">{finding.measured}</p>}
                  {finding.means && finding.means !== finding.measured && <p>{finding.means}</p>}
                  {remedy && <p className="text-foreground">{remedy}</p>}
                </div>
                {/* Reading a remedy or applying a fix must never accept the risk. */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Label className="min-h-11 cursor-pointer text-body">
                    <Checkbox
                      aria-labelledby={`${id}-accept ${id}`}
                      aria-describedby={`${id}-details`}
                      checked={acknowledged.includes(finding.code)}
                      onCheckedChange={(checked) =>
                        onAcknowledgedChange(
                          checked
                            ? [...new Set([...acknowledged, finding.code])]
                            : acknowledged.filter((code) => code !== finding.code),
                        )
                      }
                    />
                    <span id={`${id}-accept`}>Acknowledge</span>
                  </Label>
                  {finding.deepLink && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={finding.deepLink}>{findingLinkLabel(finding.deepLink)}</Link>
                    </Button>
                  )}
                  {finding.fix && onApplyFix && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-auto min-h-8 max-w-full py-1.5 text-left wrap-anywhere whitespace-normal pointer-coarse:min-h-11"
                      onClick={() => onApplyFix(finding)}
                    >
                      {variableFixLabel(finding.fix)}
                    </Button>
                  )}
                  {finding.code === "source_moved" && onInspectAgain && (
                    <Button type="button" variant="outline" size="sm" onClick={onInspectAgain}>
                      Inspect again
                    </Button>
                  )}
                </div>
              </Group>
            )
          })}
        </div>
      )}
    </section>
  )
}

/**
 * One thing the release will do to this server, on the tile of what it is —
 * the product a variable's name says holds it, a volume, a check — with what
 * it is and what it means.
 */
function ReviewItem({
  product,
  glyph,
  title,
  detail,
}: {
  product?: string
  glyph: Icon
  title: React.ReactNode
  detail?: React.ReactNode
}) {
  return (
    <li className="flex min-w-0 items-start gap-3 py-1 wrap-anywhere">
      <ProductLogo id={product} size="sm" fallback={glyph} />
      <div className="min-w-0 flex-1 pt-px">
        <p className="min-w-0 text-body font-medium">{title}</p>
        {detail && (
          <p className="min-w-0 text-hint leading-relaxed text-muted-foreground">{detail}</p>
        )}
      </div>
    </li>
  )
}

/**
 * What preflight asked this server and got a straight answer to.
 *
 * Every pass used to be discarded — `blockingFindings` and `warningFindings`
 * are the only two filters the screen had — so a plan with nothing wrong with
 * it said nothing at all, and the reader could not tell a checked plan from an
 * unchecked one. They are a line each, no measurement and no remedy: a pass
 * has no remedy, and its measurement is on the rail or in the sections above —
 * except where the measurement is the answer, which is drawn as the command it
 * is.
 */
function PassedChecks({
  findings,
  checking,
}: {
  findings: DeploymentPreflightFinding[]
  checking: boolean
}) {
  // Said by the Address row and by the sections above respectively; a pass
  // whose whole content is already on screen is noise at the foot of it.
  const covered = new Set(["dns_verified", "domain_ownership", "detection_selected"])
  // A pass whose measurement is the answer, not a restatement of its title:
  // which lockfile was chosen and why, and the commands the build will run.
  const readings = new Set([
    "build_commands",
    "package_manager_resolved",
    "package_manager_version",
  ])
  const passed = findings.filter(
    (finding) => finding.severity === "pass" && !covered.has(finding.code),
  )
  if (checking || passed.length === 0) return null
  return (
    <FormSection title="Passed checks" level={2}>
      <ul className="grid min-w-0 gap-x-6 gap-y-1.5 wrap-anywhere sm:grid-cols-2">
        {passed.map((finding, index) => {
          const reading = readings.has(finding.code) && finding.measured
          return (
            <li
              key={`${finding.code}:${index}`}
              className={cn("flex min-w-0 items-start gap-2", reading && "sm:col-span-2")}
            >
              <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
              <span className="min-w-0">
                <span className="block text-body">{finding.title}</span>
                {reading && (
                  <ShellWords
                    command={finding.measured!}
                    className="block text-hint whitespace-pre-wrap"
                  />
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </FormSection>
  )
}
