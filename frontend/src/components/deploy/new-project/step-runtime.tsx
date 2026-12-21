"use client"

import { Disclosure, Field, FormSection } from "@/components/form"
import { Input } from "@/components/ui/input"
import { checksForRuntime, type WizardErrors } from "@/components/deploy/deployment-defaults"
import {
  ContainerAccess,
  HealthChecks,
  RuntimeLimits,
  StorageMounts,
} from "@/components/deploy/new-project/configure-advanced"
import { PublicAddress } from "@/components/deploy/new-project/public-address"
import { checkTarget, composeNamedVolumes } from "@/components/deploy/new-project/plan-reading"
import { ShellWords } from "@/components/code"
import { plural } from "@/lib/format"
import type { ConfigureFlow, FlowUpdate } from "@/components/deploy/new-project/draft"
import { SECTION_IDS } from "@/components/deploy/new-project/plan-sections"
import { synchronizePrimaryDomain } from "@/components/deploy/new-project/domain-bindings"

/**
 * Where the port came from, when detection read it: the file and line that
 * fix it, or that the server takes the PORT the runtime injects.
 */
function portHint(candidate: ConfigureFlow["candidate"]) {
  if (candidate?.listen?.portFrom) return `Read from ${candidate.listen.portFrom}.`
  if (candidate?.listen?.readsPort) return "The runtime sets PORT to this value."
  if (!candidate?.port) return "Use the port inside the container."
}

/**
 * Step two: **how it runs, and where it answers.**
 *
 * The port and the public address are the whole of it in the open, because
 * they are the two the reader can be wrong about in a way nothing else
 * catches — a container on the wrong port is a release that never goes ready,
 * and a project with no hostname is one nobody can reach. The port was
 * previously the last field of a Git repository's build fold and a separate
 * field on the Project section for an image, which is two places for one
 * `runtime.internalPort`; it is one field here for every source.
 *
 * Everything under them is a fold, and each fold says what is in it while it
 * is shut. They were one `Advanced` disclosure holding seven sections — so
 * the answer to "where do I set a memory limit" was a press, a wall of
 * twenty-five fields, and a hunt. Four folds named for what they hold is the
 * same information at the cost of reading four words.
 */
export function StepRuntime({
  flow,
  onFlowChange,
  errors,
  foldsOpen,
}: {
  flow: ConfigureFlow
  onFlowChange: (next: FlowUpdate) => void
  errors: WizardErrors
  /** `?mode=advanced` arrived asking for exactly these. */
  foldsOpen: boolean
}) {
  const configuration = flow.configuration
  const setConfiguration = (next: typeof configuration) =>
    onFlowChange({ ...flow, configuration: next })
  const runtime = configuration.runtime
  const worker = flow.profile === "worker"
  const compose = configuration.build.method === "compose"

  const readiness = configuration.checks.find((check) => check.phase === "readiness")
  const smoke = configuration.checks.find((check) => check.phase === "smoke")
  // What the check asks, as the request it is: `GET /alive` reads at a glance
  // where "Readiness · http" had to be opened to find the path.
  const checkFacts = (
    <>
      {readiness ? <ShellWords command={checkTarget(readiness)} /> : "No readiness check"}
      {smoke && " · smoke test"}
    </>
  )

  const limitError = errors.hostPort ?? errors.maxRequestBodyMb
  const limitFacts = [
    runtime.memoryMb ? `${runtime.memoryMb} MB` : undefined,
    runtime.cpus ? `${runtime.cpus} CPU` : undefined,
    runtime.pidsLimit ? plural(runtime.pidsLimit, "process", "processes") : undefined,
    runtime.maxRequestBodyMb ? `${runtime.maxRequestBodyMb} MB uploads` : undefined,
  ]
    .filter(Boolean)
    .join(" · ")

  const mounts = runtime.mounts ?? []
  const stackVolumes = composeNamedVolumes(flow)
  const storageFacts =
    stackVolumes.length > 0
      ? `${plural(stackVolumes.length, "volume")} in Compose`
      : mounts.length > 0
        ? plural(mounts.length, "mount")
        : compose
          ? "Check Compose for mounts"
          : "Nothing survives a rebuild"

  const extraAccess = [
    runtime.privileged && "Privileged",
    runtime.hostNetwork && "Host network",
    runtime.capabilities?.length &&
      plural(runtime.capabilities.length, "capability", "capabilities"),
    runtime.devices?.length && plural(runtime.devices.length, "device"),
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <>
      <FormSection
        id={SECTION_IDS.runtime}
        title={worker ? "Background worker" : "Port & public address"}
        level={2}
      >
        {worker ? (
          /* Data, not a caption (§5): a worker has no port and no address, so
             what this section says is what that means for the release. */
          <p className="text-body text-muted-foreground">
            No public address or listening port. The old worker stops before the new one starts.
          </p>
        ) : (
          <Field
            label="Port the app listens on"
            htmlFor="internal-port"
            className="wrap-anywhere sm:max-w-xs"
            error={errors.internalPort}
            hint={portHint(flow.candidate)}
            trailing={
              flow.candidate?.port ? (
                <span id="detected-port" className="text-hint text-muted-foreground">
                  Detected <span className="font-mono">{flow.candidate.port}</span>
                </span>
              ) : undefined
            }
          >
            <Input
              id="internal-port"
              aria-describedby={flow.candidate?.port ? "detected-port" : undefined}
              type="number"
              inputMode="numeric"
              min={0}
              max={65535}
              value={runtime.internalPort ?? 0}
              onChange={(event) => {
                const internalPort = Number(event.target.value) || 0
                setConfiguration({
                  ...configuration,
                  runtime: { ...runtime, internalPort },
                  checks: checksForRuntime(
                    configuration.checks,
                    flow.profile,
                    internalPort,
                    flow.candidate?.readiness,
                  ),
                })
              }}
              className="font-mono"
            />
          </Field>
        )}
        {!worker && (
          <PublicAddress
            id={SECTION_IDS.address}
            name={flow.name}
            domains={configuration.domains}
            suggestion={flow.hostname}
            onChange={(domains) =>
              setConfiguration(synchronizePrimaryDomain(configuration, domains))
            }
          />
        )}
      </FormSection>

      <div className="space-y-3">
        <Disclosure id={SECTION_IDS.checks} summary="Health check" facts={checkFacts}>
          <HealthChecks configuration={configuration} onChange={setConfiguration} />
        </Disclosure>

        <Disclosure
          id={SECTION_IDS.limits}
          summary={
            <>
              Resources & limits
              {limitError && (
                <span className="block text-hint font-normal whitespace-normal text-destructive group-open/disclosure:hidden">
                  {limitError}
                </span>
              )}
            </>
          }
          facts={
            limitError
              ? undefined
              : limitFacts || (compose ? "Defined in Compose" : "No memory or CPU limit")
          }
          open={foldsOpen}
        >
          <RuntimeLimits
            configuration={configuration}
            onChange={setConfiguration}
            errors={errors}
          />
        </Disclosure>

        <Disclosure
          id={SECTION_IDS.storage}
          summary="Storage"
          facts={storageFacts}
          open={foldsOpen}
        >
          <StorageMounts configuration={configuration} onChange={setConfiguration} />
        </Disclosure>

        {/* Ordinary facts yield to a phone's width. Elevated access must stay visible. */}
        <Disclosure
          summary={
            <>
              Container access
              {extraAccess && (
                <span className="block text-hint font-normal whitespace-normal text-warning group-open/disclosure:hidden">
                  {extraAccess}
                </span>
              )}
            </>
          }
          facts={!extraAccess && "Unprivileged, own network"}
          open={foldsOpen}
        >
          <ContainerAccess configuration={configuration} onChange={setConfiguration} />
        </Disclosure>
      </div>
    </>
  )
}
